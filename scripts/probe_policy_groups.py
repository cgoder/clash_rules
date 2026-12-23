#!/usr/bin/env python3
"""优选节点：在当前网络下测出各策略组的最佳节点。

把实测口径固化为可复用脚本：
  1. 只读用户 Clash/FlClash 配置，抽取 proxies / proxy-groups；
  2. 在临时目录启动隔离 mihomo，为每个待测节点单独开一个 mixed 监听口
     （`listeners[].proxy` 直接钉死出站），不需要 selector / controller；
  3. 按轮采样：每轮覆盖全部节点，节点间并发、节点内串行；
  4. 统计成功率/延迟/抖动，按 z-score 加权排序；
  5. 输出 JSON / Markdown / 可选自包含 HTML；退出时清理临时配置和进程。

为什么按「唯一节点」采样而不是「组×节点」：同一节点在任何组里被选中，
物理路径都相同，组只是纯间接层。采样一次即可被所有包含它的组复用。

为什么用独立监听口：mihomo 的 selector 一次只能钉死一个节点，串行等待
是主要耗时。每个节点一个固定端口后，可以并发测；同时省掉每次采样前的
两次 controller 调用。

依赖：python3 + PyYAML + curl + mihomo（可执行文件）。
"""

from __future__ import annotations

import argparse
import copy
import html
import json
import math
import os
import re
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover - 环境缺失时直接给出明确错误
    print("缺少 PyYAML：请先安装 pyyaml", file=sys.stderr)
    raise SystemExit(1)

SCHEMA_VERSION = 3
BUILTINS = {"DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"}
PREFERRED_GROUPS = ["美国节点", "香港节点", "台湾节点", "新加坡节点", "日本节点", "韩国节点"]
DEFAULT_WEIGHTS = {"median": 0.25, "p90": 0.35, "jitter": 0.25, "loss": 0.15}
META_KEYS = ("type", "server", "port", "servername", "network")
DEFAULT_CONCURRENCY = 8
JITTER_WARN = 1200


class ProbeError(RuntimeError):
    """配置、启动或采样阶段的明确失败。"""


# ---------------------------------------------------------------------------
# 发现与解析
# ---------------------------------------------------------------------------
def discover_config_path(explicit=None, env=None, home=None, exists=None):
    """按 --config > 环境变量 > 客户端默认路径的顺序发现配置。"""
    exists = exists or (lambda p: Path(p).is_file())
    home = Path(home or Path.home()).expanduser()
    candidates = []
    if explicit:
        candidates.append(Path(explicit).expanduser())
    if env:
        candidates.append(Path(env).expanduser())
    candidates.extend([
        home / "Library/Application Support/com.follow.clash/config.yaml",
        home / ".config/mihomo/config.yaml",
        home / ".config/clash/config.yaml",
    ])
    for p in candidates:
        if exists(str(p)):
            return p
    raise ProbeError("找不到配置文件；请用 --config 指定，或设置 FLCLASH_CONFIG")


def discover_mihomo_path(explicit=None, env=None, repo_root=None, which=None, exists=None):
    """按 --mihomo > 环境变量 > 仓库 temp/tools > PATH 的顺序发现 mihomo。"""
    exists = exists or (lambda p: Path(p).is_file() and os.access(p, os.X_OK))
    which = which or shutil.which
    root = Path(repo_root or Path(__file__).resolve().parent.parent)
    candidates = []
    if explicit:
        candidates.append(Path(explicit).expanduser())
    if env:
        candidates.append(Path(env).expanduser())
    candidates.append(root / "temp/tools/mihomo-v1.19.33")
    candidates.extend(sorted((root / "temp/tools").glob("mihomo-v*"), reverse=True))
    for name in ("mihomo", "/opt/homebrew/bin/mihomo", "/usr/local/bin/mihomo"):
        found = which(name) if name == "mihomo" else name
        if found:
            candidates.append(Path(found))
    for p in candidates:
        if exists(str(p)):
            return p
    raise ProbeError("找不到 mihomo；请用 --mihomo 指定，或设置 MIHOMO")


def sanitize_source_config(raw: str) -> dict:
    """只保留非凭据视图：proxy 元数据、proxy 定义、策略组定义。"""
    data = yaml.safe_load(raw) or {}
    proxies = {}
    meta = {}
    for item in data.get("proxies") or []:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        name = str(item["name"])
        proxies[name] = item
        meta[name] = {k: item.get(k) for k in META_KEYS}
    groups = {}
    for item in data.get("proxy-groups") or []:
        if isinstance(item, dict) and item.get("name"):
            groups[str(item["name"])] = item
    return {"proxies": proxies, "proxy_meta": meta, "groups": groups}


def match_include_all(proxy_names, group):
    """复刻 include-all + filter/exclude-filter 的成员筛选。

    proxy_names 必须是有序序列：set 的迭代顺序随进程哈希种子变化，
    会导致每次运行得到不同的成员顺序。
    """
    if group.get("include-all") is not True:
        return []
    inc = group.get("filter")
    exc = group.get("exclude-filter")
    inc_re = re.compile(inc) if inc else None
    exc_re = re.compile(exc) if exc else None
    out = []
    for name in proxy_names:
        if name in BUILTINS:
            continue
        if inc_re and not inc_re.search(name):
            continue
        if exc_re and exc_re.search(name):
            continue
        out.append(name)
    return out


def resolve_group_members(group_name, groups, proxy_names, _seen=None, _proxy_set=None):
    """递归展开策略组，返回去重后的裸节点名，保持源顺序。"""
    if _proxy_set is None:
        _proxy_set = set(proxy_names)
    seen = set() if _seen is None else _seen
    if group_name in seen or group_name not in groups:
        return []
    seen = seen | {group_name}
    group = groups[group_name]
    out = []
    for member in group.get("proxies") or []:
        if not isinstance(member, str) or member in BUILTINS:
            continue
        if member in groups:
            out.extend(resolve_group_members(member, groups, proxy_names, seen, _proxy_set))
        elif member in _proxy_set:
            out.append(member)
    out.extend(match_include_all(proxy_names, group))
    dedup = []
    for name in out:
        if name not in dedup:
            dedup.append(name)
    return dedup


def select_candidate_groups(view, requested=None, all_groups=False, preferred=None):
    """返回 (selected, skipped, resolved)。空组显式跳过，不静默直连。"""
    groups = view["groups"]
    proxy_names = list(view["proxies"])  # 有序：include-all 需要稳定顺序
    preferred = preferred or PREFERRED_GROUPS
    resolved = {g: resolve_group_members(g, groups, proxy_names) for g in groups}

    if requested:
        selected = [g for g in requested if g in groups]
        skipped = [{"group": g, "reason": "组不存在"} for g in requested if g not in groups]
    elif all_groups:
        selected = [g for g in groups if g not in BUILTINS and not g.endswith("-自动") and resolved[g]]
        skipped = []
    else:
        selected = [g for g in preferred if g in groups and resolved[g]]
        skipped = [{"group": g, "reason": "无成员"} for g in preferred
                   if g in groups and not resolved[g]]

    for g in selected:
        if not resolved[g]:
            skipped.append({"group": g, "reason": "无成员"})
    selected = [g for g in dict.fromkeys(selected) if resolved[g]]
    return selected, skipped, resolved


def redact_proxy(proxy):
    """输出白名单元数据，永不携带 uuid/password/token/cipher。"""
    return {k: proxy.get(k) for k in META_KEYS}


def unique_nodes(selected, resolved):
    """跨组去重后的待测节点，保持首次出现的顺序。"""
    out = []
    for group in selected:
        for node in resolved[group]:
            if node not in out:
                out.append(node)
    return out


# ---------------------------------------------------------------------------
# 统计与评分
# ---------------------------------------------------------------------------
def sample_stats(samples):
    """按已验证口径统计：204 成功、P90 不插值、抖动为总体标准差。"""
    vals = [s["ms"] for s in samples if s.get("ok") and s.get("ms")]
    total = len(samples)
    ok = len(vals)
    result = {
        "ok": ok,
        "total": total,
        "loss": round(100 * (1 - ok / total), 1) if total else None,
    }
    if ok:
        ordered = sorted(vals)
        result.update({
            "min": ordered[0],
            "med": round(statistics.median(ordered)),
            "p90": ordered[min(ok - 1, int(0.9 * ok))],
            "max": ordered[-1],
            "jitter": round(statistics.pstdev(ordered)) if ok > 1 else 0,
        })
    else:
        result.update({"min": None, "med": None, "p90": None, "max": None, "jitter": None})
    return result


def zscore_and_score(rows, weights):
    """跨全部有样本节点做 z-score；分数越低越好。

    只在「唯一节点」维度标准化：同一节点属于多个组时不重复计入均值，
    否则热门节点会不成比例地拉动基准。
    """
    total_weight = sum(weights.values())
    if abs(total_weight - 1.0) > 1e-6:
        raise ProbeError(f"权重之和必须为 1，当前为 {total_weight}")
    usable = [r for r in rows if r.get("med") is not None]
    zvalues = {}
    for key in weights:
        row_key = "med" if key == "median" else key
        vals = [float(r[row_key]) for r in usable]
        if not vals:
            zvalues[key] = []
            continue
        mean = statistics.fmean(vals)
        sd = statistics.pstdev(vals) if len(vals) > 1 else 0.0
        sd = sd or 1.0
        zvalues[key] = [(v - mean) / sd for v in vals]
    for i, row in enumerate(usable):
        row["score"] = round(sum(weights[k] * zvalues[k][i] for k in weights), 3)
    for row in rows:
        if row.get("med") is None:
            row["score"] = None
    return rows


def rank_rows(rows):
    """null 分数排最后。"""
    return sorted(rows, key=lambda r: (r.get("score") is None,
                                       r.get("score") if r.get("score") is not None else 0))


def verdict_for(row, rank):
    """组内判定标签。rank 是组内 0 基排名。

    不用绝对分数阈值：z-score 是跨节点标准化的，约一半节点恒为负，
    绝对值不代表质量。
    """
    if not row.get("total"):
        return "未测"
    if row.get("ok") == 0:
        return "失效"
    if (row.get("loss") or 0) > 0:
        return "有丢包"
    if (row.get("jitter") or 0) >= JITTER_WARN:
        return "抖动高"
    if rank == 0:
        return "优先"
    if rank <= 2:
        return "备选"
    return "可用"


def attach_groups(selected, resolved, node_rows):
    """把唯一节点行展开成「组×节点」行；组字段是唯一的差异。"""
    by_name = {r["name"]: r for r in node_rows}
    rows = []
    for group in selected:
        for node in resolved[group]:
            base = by_name.get(node)
            if base is not None:
                rows.append({**base, "group": group})
    return rows


def attach_verdicts(rows):
    """按组内排名写入 rank_in_group / verdict。"""
    grouped = {}
    for row in rows:
        grouped.setdefault(row["group"], []).append(row)
    for group_rows in grouped.values():
        for index, row in enumerate(rank_rows(group_rows)):
            row["rank_in_group"] = index + 1
            row["verdict"] = verdict_for(row, index)
    return rows


def build_rounds(warmup, rounds):
    """返回 [(phase, round_no)]。每轮覆盖全部节点，节点内串行、节点间并发。"""
    plan = [("warmup", i + 1) for i in range(max(0, warmup))]
    plan.extend(("sample", i + 1) for i in range(max(0, rounds)))
    return plan


def format_formula(weights):
    """由实际权重生成公式文本，避免自定义权重时报告自相矛盾。"""
    parts = [f"{weights[k]:g}×{label}" for k, label in
             (("median", "中位"), ("p90", "P90"), ("jitter", "抖动"), ("loss", "丢包"))]
    zparts = [f"{weights[k]:g}*z({k})" for k in ("median", "p90", "jitter", "loss")]
    return " + ".join(parts), " + ".join(zparts) + "; lower is better"


def chart_scale(values):
    """给 HTML 柱状图算一个不被数据撑破的刻度。"""
    peak = max([v for v in values if v] or [1000])
    step = 1000 if peak <= 6000 else 2000
    return int(math.ceil(peak * 1.1 / step) * step), step


# ---------------------------------------------------------------------------
# 隔离配置
# ---------------------------------------------------------------------------
def build_isolated_config(view, nodes, ports):
    """生成最小临时配置：每个节点一个 mixed 监听口，直接钉死出站。"""
    if not nodes:
        raise ProbeError("没有可测节点")
    if len(ports) != len(nodes):
        raise ProbeError("端口数与节点数不一致")
    return {
        "mixed-port": 0,
        "port": 0,
        "socks-port": 0,
        "redir-port": 0,
        "tproxy-port": 0,
        "allow-lan": False,
        "mode": "rule",
        "log-level": "warning",
        "ipv6": False,
        "unified-delay": True,
        "tcp-concurrent": True,
        # 不启用 external-controller：出站由 listeners[].proxy 固定，无需运行时切换。
        "external-controller": "",
        "secret": "",
        "dns": {"enable": False},
        "profile": {"store-selected": False},
        "tun": {"enable": False},
        "proxies": [copy.deepcopy(view["proxies"][name]) for name in nodes],
        "listeners": [
            {"name": f"probe-{i}", "type": "mixed", "listen": "127.0.0.1",
             "port": port, "proxy": node}
            for i, (node, port) in enumerate(zip(nodes, ports))
        ],
        "rules": ["MATCH,DIRECT"],
    }


# ---------------------------------------------------------------------------
# 运行时
# ---------------------------------------------------------------------------
def allocate_ports(count, exclude=()):
    """同时占用多个 socket 再统一释放，保证返回的端口互不相同。"""
    socks = []
    try:
        while len(socks) < count:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.bind(("127.0.0.1", 0))
            if sock.getsockname()[1] in exclude:
                sock.close()
                continue
            socks.append(sock)
        return [s.getsockname()[1] for s in socks]
    finally:
        for sock in socks:
            sock.close()


def wait_for_ports(ports, timeout=25.0):
    """等所有监听口可连接；缺一个就报错，不静默少测节点。"""
    pending = list(ports)
    deadline = time.monotonic() + timeout
    while pending and time.monotonic() < deadline:
        for port in list(pending):
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                    pending.remove(port)
            except OSError:
                pass
        if pending:
            time.sleep(0.15)
    if pending:
        raise ProbeError(f"mihomo 监听口未就绪：{pending[:5]}")


def proxy_url(port):
    return f"http://127.0.0.1:{port}"


def curl_sample(url, test_url, timeout, connect_timeout):
    cmd = [
        "curl", "-sS", "-o", os.devnull, "-w", "%{http_code}",
        "--connect-timeout", str(connect_timeout), "--max-time", str(timeout),
        "-x", url, test_url,
    ]
    started = time.monotonic()
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 4)
    except subprocess.TimeoutExpired:
        return {"ms": None, "ok": False, "code": "TIMEOUT", "err": "curl timeout"}
    ms = round((time.monotonic() - started) * 1000)
    code = proc.stdout.strip() if proc.returncode == 0 else "ERR"
    err = "" if code == "204" else (proc.stderr.strip()[:160] or code)
    return {"ms": ms, "ok": code == "204", "code": code, "err": err}


def curl_geo(url, geo_url, timeout):
    cmd = ["curl", "-sS", "-x", url, "--connect-timeout", "5",
           "--max-time", str(timeout), geo_url]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 4)
        data = json.loads(proc.stdout)
    except Exception as exc:
        return {"ok": False, "err": str(exc)[:160]}
    return {
        "ok": True,
        "ip": data.get("ip"),
        "country": data.get("country"),
        "region": data.get("region"),
        "city": data.get("city"),
        "org": data.get("org"),
    }


def safe_geo(url, opts):
    if opts.no_geo:
        return {"ok": False, "err": "disabled"}
    try:
        return curl_geo(url, opts.geo_url, opts.timeout)
    except Exception as exc:  # 出口查询失败不能拖垮整轮
        return {"ok": False, "err": str(exc)[:160]}


def mihomo_version(binary):
    try:
        proc = subprocess.run([str(binary), "-v"], capture_output=True, text=True, timeout=10)
        return (proc.stdout or proc.stderr).strip().splitlines()[0]
    except Exception:
        return "unknown"


def log_line(message, quiet=False):
    if not quiet:
        print(message, file=sys.stderr, flush=True)


def worker_count(concurrency, node_count):
    return max(1, min(concurrency or 1, node_count or 1))


def probe_nodes(nodes, node_ports, opts, samples_by_node, geo_by_node,
                quiet=False, checkpoint=None):
    """按轮采样：每轮把全部节点并发跑一遍，结果按轮追加，保证时间序。"""
    rounds = build_rounds(opts.warmup, opts.rounds)
    total = len(rounds) * len(nodes)
    workers = worker_count(opts.concurrency, len(nodes))
    log_line(f"{len(nodes)} 节点 · 并发 {workers} · {len(rounds)} 轮 · {total} 次采样", quiet)
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for phase, round_no in rounds:
            futures = {
                pool.submit(curl_sample, proxy_url(node_ports[node]), opts.test_url,
                            opts.timeout, opts.connect_timeout): node
                for node in nodes
            }
            for future in as_completed(futures):
                node = futures[future]
                try:
                    sample = future.result()
                except Exception as exc:  # 单点异常不拖垮整轮
                    sample = {"ms": None, "ok": False, "code": "ERR", "err": str(exc)[:160]}
                if phase == "sample":
                    samples_by_node[node].append(sample)
                done += 1
            log_line(f"{phase} {round_no} · {done}/{total}", quiet)
            if checkpoint:
                checkpoint()

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(safe_geo, proxy_url(node_ports[node]), opts): node
                   for node in nodes}
        for future in as_completed(futures):
            geo_by_node[futures[future]] = future.result()
    if checkpoint:
        checkpoint()


def run_probe(args):
    config_path = discover_config_path(args.config, os.environ.get("FLCLASH_CONFIG"))
    mihomo_bin = discover_mihomo_path(args.mihomo, os.environ.get("MIHOMO"))
    view = sanitize_source_config(config_path.read_text(encoding="utf-8"))
    selected, skipped, resolved = select_candidate_groups(
        view, args.group, args.all_groups, PREFERRED_GROUPS
    )

    if args.list_groups:
        for group in view["groups"]:
            if group not in BUILTINS and not group.endswith("-自动"):
                print(f"{group}\t{len(resolved[group])}")
        return 0
    if not selected:
        raise ProbeError("没有可测策略组；用 --list-groups 查看候选")

    weights = {
        "median": args.weight_median,
        "p90": args.weight_p90,
        "jitter": args.weight_jitter,
        "loss": args.weight_loss,
    }
    nodes = unique_nodes(selected, resolved)
    ports = allocate_ports(len(nodes))
    node_ports = dict(zip(nodes, ports))

    out_dir = Path(args.out_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    started = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    samples_by_node = {node: [] for node in nodes}
    geo_by_node = {}
    version = mihomo_version(mihomo_bin)
    interrupted = False

    def checkpoint():
        payload = {
            "generated_at": started,
            "nodes": [{"name": n, "samples": s, "geo": geo_by_node.get(n)}
                      for n, s in samples_by_node.items()],
        }
        (out_dir / "partial.json").write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8"
        )

    with tempfile.TemporaryDirectory(prefix="clash-probe-") as tmp_name:
        tmp = Path(tmp_name)
        cfg_path = tmp / "config.yaml"
        cfg = build_isolated_config(view, nodes, ports)
        cfg_path.write_text(yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False), encoding="utf-8")
        cfg_path.chmod(0o600)
        log_path = tmp / "mihomo.log"
        log_line(f"mihomo: {mihomo_bin} ({version})", args.quiet)
        log_line(f"组: {', '.join(selected)}；唯一节点 {len(nodes)} 个", args.quiet)
        log_line(f"监听口: {ports[0]}–{ports[-1]}（{len(ports)} 个）", args.quiet)

        test_result = subprocess.run(
            [str(mihomo_bin), "-t", "-d", str(tmp), "-f", str(cfg_path)],
            capture_output=True, text=True, timeout=30,
        )
        if test_result.returncode != 0:
            raise ProbeError(f"mihomo -t 失败：{test_result.stderr.strip()[:400]}")

        with log_path.open("wb") as log_file:
            proc = subprocess.Popen(
                [str(mihomo_bin), "-d", str(tmp), "-f", str(cfg_path)],
                stdout=log_file, stderr=subprocess.STDOUT,
            )
            try:
                wait_for_ports(ports)
                try:
                    probe_nodes(nodes, node_ports, args, samples_by_node, geo_by_node,
                                args.quiet, checkpoint)
                except KeyboardInterrupt:
                    interrupted = True
                    log_line("已中断：用已完成的样本生成报告", args.quiet)
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)

    checkpoint()
    node_rows = []
    for node in nodes:
        geo = geo_by_node.get(node) or {}
        meta = view["proxy_meta"].get(node, {})
        node_rows.append({
            "name": node,
            **sample_stats(samples_by_node[node]),
            "country": geo.get("country"), "city": geo.get("city"), "org": geo.get("org"),
            **{f"entry_{k}": meta.get(k) for k in META_KEYS},
        })
    zscore_and_score(node_rows, weights)
    rows = attach_verdicts(attach_groups(selected, resolved, node_rows))

    groups_report = {}
    for group in selected:
        group_rows = [r for r in rows if r["group"] == group]
        gstat = sample_stats([s for node in resolved[group] for s in samples_by_node[node]])
        ranked = rank_rows(group_rows)
        gstat.update({
            "node_count": len(group_rows),
            "top": [r["name"] for r in ranked[:3] if r.get("score") is not None],
            "dead": [r["name"] for r in group_rows if r["total"] and r["ok"] == 0],
        })
        groups_report[group] = gstat

    formula_text, formula_expr = format_formula(weights)
    report = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": started,
        "finished_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "interrupted": interrupted,
        "config": {"source": str(config_path), "mihomo": str(mihomo_bin), "mihomo_version": version},
        "method": {
            "test_url": args.test_url, "geo_url": args.geo_url if not args.no_geo else None,
            "warmup": args.warmup, "rounds": args.rounds,
            "concurrency": worker_count(args.concurrency, len(nodes)),
            "connect_timeout": args.connect_timeout, "timeout": args.timeout,
            "unique_nodes": len(nodes),
            "weights": weights,
            "formula": formula_expr,
            "formula_text": formula_text,
        },
        "groups": groups_report,
        "nodes": rank_rows(rows),
        "skipped": skipped,
    }

    formats = [f.strip() for f in args.formats.split(",") if f.strip()]
    if "json" in formats:
        (out_dir / "report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    if "md" in formats:
        (out_dir / "report.md").write_text(render_markdown(report), encoding="utf-8")
    if "html" in formats:
        (out_dir / "report.html").write_text(render_html(report), encoding="utf-8")
    (out_dir / "partial.json").unlink(missing_ok=True)
    if args.stdout_json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    if not args.quiet:
        print(f"报告已写入 {out_dir}（formats: {','.join(formats)}）", file=sys.stderr)
        for group in selected:
            print(f"  {group}: {groups_report[group]['top']}", file=sys.stderr)
    return 3 if interrupted else 0


# ---------------------------------------------------------------------------
# 渲染
# ---------------------------------------------------------------------------
def md_cell(value):
    return "—" if value is None else str(value).replace("|", "\\|").replace("\n", " ")


def render_markdown(report):
    method = report["method"]
    lines = [
        "# 优选节点报告",
        "",
        f"- 生成时间：{report['generated_at']} → {report['finished_at']}",
        f"- 配置：{report['config']['source']}",
        f"- mihomo：{report['config']['mihomo_version']}",
        f"- 采样：预热 {method['warmup']} 轮 + 采样 {method['rounds']} 轮 × "
        f"{method['unique_nodes']} 节点，并发 {method['concurrency']}",
        f"- 评分：{method['formula_text']}，越低越好",
        "",
        "## 组级对比",
        "",
        "| 组 | 节点 | 成功率 | 中位 | P90 | 抖动 | Top 3 |",
        "|---|---:|---:|---:|---:|---:|---|",
    ]
    for group, g in report["groups"].items():
        rate = "—" if not g["total"] else f"{g['ok']}/{g['total']} ({100*g['ok']/g['total']:.1f}%)"
        lines.append(f"| {md_cell(group)} | {g['node_count']} | {rate} | {md_cell(g['med'])} | "
                     f"{md_cell(g['p90'])} | {md_cell(g['jitter'])} | {md_cell(' → '.join(g['top']))} |")
    lines.extend(["", "## 各组建议", ""])
    nodes = report["nodes"]
    for group, g in report["groups"].items():
        group_rows = [r for r in nodes if r["group"] == group and r["score"] is not None]
        reliable = sorted([r for r in group_rows if not r.get("loss")],
                          key=lambda r: (r["p90"], r["score"]))
        lines.append(f"### {group}")
        lines.append(f"- 综合最佳：{md_cell(group_rows[0]['name']) if group_rows else '—'}")
        lines.append(f"- 零丢包优先：{md_cell(reliable[0]['name']) if reliable else '—'}")
        lines.append(f"- 失效节点：{md_cell('、'.join(g['dead'])) if g['dead'] else '无'}")
        lines.append("")
    lines.extend([
        "## 节点明细", "",
        "| 节点 | 组 | 判定 | 成功 | 中位 | P90 | 抖动 | 综合分 | 出口 | 入口 |",
        "|---|---|---|---:|---:|---:|---:|---:|---|---|",
    ])
    for r in nodes:
        exit_info = "/".join(str(x) for x in (r["country"], r["city"]) if x) or "—"
        entry = f"{r.get('entry_server') or '—'}:{r.get('entry_port') or ''}"
        lines.append(f"| {md_cell(r['name'])} | {md_cell(r['group'])} | {r.get('verdict', '—')} | "
                     f"{r['ok']}/{r['total']} | {md_cell(r['med'])} | {md_cell(r['p90'])} | "
                     f"{md_cell(r['jitter'])} | {md_cell(r['score'])} | {md_cell(exit_info)} | "
                     f"{md_cell(entry)} |")
    if report["skipped"]:
        lines.extend(["", "## 跳过", ""])
        for s in report["skipped"]:
            lines.append(f"- {s['group']}：{s['reason']}")
    if report.get("interrupted"):
        lines.extend(["", "> 本次运行被中断，缺失样本的节点未参与排名。"])
    return "\n".join(lines) + "\n"


def render_html(report):
    data_keys = ("group", "name", "ok", "total", "loss", "med", "p90", "jitter", "score",
                 "verdict", "rank_in_group", "country", "city", "org",
                 "entry_server", "entry_port")
    data = [{k: r.get(k) for k in data_keys} for r in report["nodes"]]
    groups = report["groups"]
    chart_max, chart_step = chart_scale([g.get("p90") for g in groups.values()])
    payload = json.dumps({"data": data, "groups": groups,
                          "chart": {"max": chart_max, "step": chart_step}},
                         ensure_ascii=False, separators=(",", ":"))
    payload = payload.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    meta = report["method"]
    header = html.escape(
        f"{report['generated_at']} · 预热 {meta['warmup']} 轮 + 采样 {meta['rounds']} 轮 × "
        f"{meta['unique_nodes']} 节点 · 并发 {meta['concurrency']} · 分数越低越好"
    )
    formula = html.escape(f"评分：{meta['formula_text']}")
    template = r"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>优选节点报告</title>
<style>:root{--p:#fbf9f5;--i:#1f1e1d;--m:#6f6a62;--l:#e5ded3;--g:#344e41;--gb:#f0f7f1;--t:#c85a32;--tb:#fdf3f0;--b:#3d4e96;--bb:#f4f5fc}
*{box-sizing:border-box}body{margin:0;background:var(--p);color:var(--i);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.w{max-width:1100px;margin:0 auto;padding:40px 22px 64px}h1{font:700 34px Georgia,serif;margin:0 0 6px}.s{color:var(--m);margin:0 0 24px}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.c{border:1px solid var(--l);background:#fff;border-radius:8px;padding:14px}
.c b{font:700 17px Georgia,serif}.c .m{color:var(--m);font-size:12px}.c div{display:flex;justify-content:space-between;border-top:1px solid var(--l);padding-top:6px;margin-top:6px;font-size:13px}
.bar{border-left:5px solid var(--g);background:var(--gb);padding:16px 20px;margin:20px 0;border-radius:4px}
.toolbar{display:flex;gap:9px;flex-wrap:wrap;margin:14px 0}input,select,button{font:inherit;border:1px solid var(--l);background:#fff;border-radius:6px;padding:7px 10px;color:var(--i)}button{cursor:pointer}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--l);border-radius:8px;overflow:hidden}th,td{padding:8px 10px;text-align:right;border-bottom:1px solid var(--l);white-space:nowrap;font-size:13px}th:first-child,th:nth-child(2),td:first-child,td:nth-child(2){text-align:left}th{background:#f5f3ee;color:var(--m);cursor:pointer}
.tag{padding:2px 8px;border-radius:999px;font-size:12px}.ok{background:var(--gb);color:var(--g)}.warn{background:var(--tb);color:var(--t)}.info{background:var(--bb);color:var(--b)}
svg{width:100%;height:auto;border:1px solid var(--l);border-radius:8px;background:#fff}.foot{margin-top:32px;padding-top:14px;border-top:1px solid var(--l);color:var(--m);font-size:12px}
@media(max-width:850px){.cards{grid-template-columns:1fr}.w{padding:24px 14px}}</style></head><body><div class="w">
<h1>优选节点报告</h1><p class="s">__HEADER__</p>
<div class="bar">结论：先看各组 Top 3，再用「零丢包优先」做可靠性备选。失效节点不要放进自动池。</div>
<h2>组级对比</h2><div class="cards" id="cards"></div>
<h2>中位 / P90</h2><svg id="chart" viewBox="0 0 900 300"></svg>
<h2>节点明细</h2><div class="toolbar"><input id="q" placeholder="搜索节点或入口…"><select id="gf"><option value="">全部组</option>__GOPTIONS__</select><button data-sort="score">综合分</button><button data-sort="p90">P90</button><button data-sort="jitter">抖动</button><button data-sort="ok">成功率</button></div>
<table><thead><tr><th data-sort="name">节点</th><th data-sort="group">组</th><th data-sort="verdict">判定</th><th data-sort="ok">成功</th><th data-sort="med">中位</th><th data-sort="p90">P90</th><th data-sort="jitter">抖动</th><th data-sort="score">综合分</th><th>出口</th><th>入口</th></tr></thead><tbody></tbody></table>
<div class="foot">schema_version __SCHEMA__ · 本报告只含脱敏元数据，不含凭据。__FORMULA__</div></div>
<script>const R=__PAYLOAD__;let k='score',asc=true;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const VCLS={'优先':'ok','备选':'ok','可用':'info','未测':'info','有丢包':'warn','抖动高':'warn','失效':'warn'};
function renderCards(){document.getElementById('cards').innerHTML=Object.entries(R.groups).map(([n,g])=>`<div class="c"><b>${esc(n)}</b><div class="m">${g.node_count} 节点 · Top ${esc((g.top||[]).join(' → '))||'—'}</div><div><span>成功率</span><span>${g.total?(100*g.ok/g.total).toFixed(1)+'%':'—'}</span></div><div><span>中位 / P90</span><span>${g.med??'—'} / ${g.p90??'—'} ms</span></div><div><span>抖动</span><span>${g.jitter??'—'} ms</span></div></div>`).join('')}
function render(){const q=document.getElementById('q').value.trim(),f=document.getElementById('gf').value;const rows=R.data.filter(d=>(!q||d.name.includes(q)||(d.entry_server||'').includes(q))&&(!f||d.group===f)).sort((a,b)=>{const x=a[k],y=b[k];if(x===null||x===undefined)return 1;if(y===null||y===undefined)return -1;if(typeof x==='string')return asc?x.localeCompare(y,'zh'):y.localeCompare(x,'zh');return asc?x-y:y-x});
document.querySelector('tbody').innerHTML=rows.map(d=>{const exit=[d.country,d.city].filter(Boolean).join('/')||'—',entry=d.entry_server?`${d.entry_server}:${d.entry_port||''}`:'—';return `<tr><td><b>${esc(d.name)}</b></td><td>${esc(d.group)}</td><td><span class="tag ${VCLS[d.verdict]||'info'}">${esc(d.verdict)||'—'}</span></td><td>${d.ok}/${d.total}</td><td>${d.med??'—'}</td><td>${d.p90??'—'}</td><td>${d.jitter??'—'}</td><td>${d.score??'—'}</td><td>${esc(exit)}</td><td title="${esc(entry)}">${esc(entry)}</td></tr>`}).join('')}
document.getElementById('q').addEventListener('input',render);document.getElementById('gf').addEventListener('change',render);document.querySelectorAll('[data-sort]').forEach(b=>b.addEventListener('click',()=>{const n=b.dataset.sort;asc=(k===n)?!asc:(n==='name');k=n;render()}));
(function(){const s=document.getElementById('chart'),W=900,H=300,L=55,Rr=18,T=18,B=44,max=R.chart.max,step=R.chart.step,ih=H-T-B,gs=Object.keys(R.groups);let o=`<line x1="${L}" y1="${H-B}" x2="${W-Rr}" y2="${H-B}" stroke="#d8d2c8"/>`;for(let v=0;v<=max;v+=step){const y=H-B-v/max*ih;o+=`<line x1="${L}" y1="${y}" x2="${W-Rr}" y2="${y}" stroke="#eee9e0"/><text x="${L-7}" y="${y+4}" text-anchor="end" font-size="11" fill="#6f6a62">${v}</text>`}gs.forEach((n,i)=>{const g=R.groups[n],bw=(W-L-Rr)/gs.length,x=L+i*bw+bw*.18,w=bw*.28,y1=H-B-Math.min(g.med||0,max)/max*ih,y2=H-B-Math.min(g.p90||0,max)/max*ih;o+=`<rect x="${x}" y="${y1}" width="${w}" height="${H-B-y1}" fill="#3d4e96" opacity=".85"/><rect x="${x+w}" y="${y2}" width="${w}" height="${H-B-y2}" fill="#c85a32" opacity=".75"/><text x="${L+i*bw+bw/2}" y="${H-B+17}" text-anchor="middle" font-size="11">${esc(n.replace('节点',''))}</text>`});s.innerHTML=o})();
renderCards();render();</script></body></html>"""
    options = "".join(f"<option>{html.escape(g)}</option>" for g in groups)
    return (template.replace("__HEADER__", header)
                    .replace("__GOPTIONS__", options)
                    .replace("__PAYLOAD__", payload)
                    .replace("__SCHEMA__", str(report["schema_version"]))
                    .replace("__FORMULA__", formula))


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv=None):
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="在当前网络下测出各策略组的最佳节点")
    parser.add_argument("--config", help="Clash/FlClash YAML；默认自动发现")
    parser.add_argument("--mihomo", help="mihomo 可执行文件；默认自动发现")
    parser.add_argument("--group", action="append", help="目标策略组；可重复")
    parser.add_argument("--all-groups", action="store_true", help="扫描所有含裸节点的策略组")
    parser.add_argument("--list-groups", action="store_true", help="只列出候选组和成员数")
    parser.add_argument("--test-url", default="https://www.gstatic.com/generate_204")
    parser.add_argument("--geo-url", default="https://ipinfo.io/json")
    parser.add_argument("--no-geo", action="store_true", help="跳过出口 IP/运营商查询")
    parser.add_argument("--warmup", type=int, default=1, help="预热轮数，不计分")
    parser.add_argument("--rounds", type=int, default=None,
                        help="采样轮数，每轮覆盖全部节点；默认 serial+interleaved=22")
    parser.add_argument("--serial-samples", type=int, default=10,
                        help="兼容旧参数：与 interleaved-rounds 一起折算成轮数")
    parser.add_argument("--interleaved-rounds", type=int, default=12,
                        help="兼容旧参数：与 serial-samples 一起折算成轮数")
    parser.add_argument("--concurrency", type=int, default=DEFAULT_CONCURRENCY,
                        help=f"同时测几个节点；默认 {DEFAULT_CONCURRENCY}")
    parser.add_argument("--timeout", type=float, default=10.0)
    parser.add_argument("--connect-timeout", type=float, default=5.0)
    parser.add_argument("--weight-median", type=float, default=DEFAULT_WEIGHTS["median"])
    parser.add_argument("--weight-p90", type=float, default=DEFAULT_WEIGHTS["p90"])
    parser.add_argument("--weight-jitter", type=float, default=DEFAULT_WEIGHTS["jitter"])
    parser.add_argument("--weight-loss", type=float, default=DEFAULT_WEIGHTS["loss"])
    parser.add_argument("--formats", default="json,md", help="逗号分隔：json,md,html")
    parser.add_argument("--out-dir", default=None,
                        help="输出目录；默认 temp/probe/<UTC 时间戳>")
    parser.add_argument("--stdout-json", action="store_true")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args(argv)
    if args.rounds is None:
        args.rounds = args.serial_samples + args.interleaved_rounds
    if args.warmup < 0 or args.rounds < 1 or args.serial_samples < 1:
        parser.error("warmup>=0，rounds>=1，serial-samples>=1")
    if args.concurrency < 1:
        parser.error("concurrency 必须 >= 1")
    if args.timeout <= 0 or args.connect_timeout <= 0:
        parser.error("timeout 与 connect-timeout 必须 > 0")
    bad_formats = set(args.formats.split(",")) - {"json", "md", "html", ""}
    if bad_formats:
        parser.error(f"未知 formats: {sorted(bad_formats)}")
    if args.out_dir is None:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        args.out_dir = str(repo_root / "temp/probe" / stamp)
    return args


def main(argv=None):
    args = parse_args(argv)
    try:
        return run_probe(args)
    except ProbeError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("已中断", file=sys.stderr)
        return 130
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"运行失败：{exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
