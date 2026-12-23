#!/usr/bin/env python3
"""probe_policy_groups.py 的纯函数回归测试。"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import probe_policy_groups as p


class DiscoveryTest(unittest.TestCase):
    def test_config_precedence(self):
        exists = {"/explicit/a.yaml": False, "/env/b.yaml": True,
                  "/home/Library/Application Support/com.follow.clash/config.yaml": True}
        got = p.discover_config_path("/explicit/a.yaml", "/env/b.yaml", "/home", exists.get)
        self.assertEqual(str(got), "/env/b.yaml")
        got = p.discover_config_path(None, None, "/home", exists.get)
        self.assertIn("com.follow.clash", str(got))

    def test_mihomo_precedence(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            tool = root / "temp/tools/mihomo-v1.19.33"
            tool.parent.mkdir(parents=True)
            tool.write_text("x")
            tool.chmod(0o755)
            exists = lambda x: Path(x).is_file() and os.access(x, os.X_OK)
            got = p.discover_mihomo_path(None, None, root, lambda n: "/usr/bin/mihomo", exists)
            self.assertEqual(got, tool)


class ParseTest(unittest.TestCase):
    def setUp(self):
        proxies = {
            "A": {"type": "vless", "server": "a.example", "port": 1, "uuid": "SECRET-UUID"},
            "B": {"type": "ss", "server": "b.example", "port": 2, "password": "SECRET-PW"},
            "C": {"type": "ss", "server": "c.example", "port": 3},
            "PROBE": {"type": "ss", "server": "probe.example", "port": 4},
        }
        self.view = {
            "proxies": proxies,
            "proxy_meta": {n: p.redact_proxy(v) for n, v in proxies.items()},
            "groups": {
                "香港节点": {"name": "香港节点", "type": "select", "proxies": ["香港节点-自动"]},
                "香港节点-自动": {"name": "香港节点-自动", "type": "url-test",
                              "proxies": ["A", "B", "A"]},
                "美国节点": {"name": "美国节点", "type": "select", "proxies": ["B", "C"]},
                "空组": {"name": "空组", "type": "url-test", "proxies": []},
                "筛选组": {"name": "筛选组", "type": "url-test", "include-all": True,
                        "filter": "A|C", "exclude-filter": "SECRET"},
            },
        }

    def test_resolve_group_members_expands_auto_and_dedups(self):
        got = p.resolve_group_members("香港节点", self.view["groups"], list(self.view["proxies"]))
        self.assertEqual(got, ["A", "B"])

    def test_resolve_group_members_include_all(self):
        got = p.resolve_group_members("筛选组", self.view["groups"], list(self.view["proxies"]))
        self.assertEqual(got, ["A", "C"])

    def test_include_all_order_follows_source_not_hash(self):
        """回归：曾把 set 传进来，导致每次运行成员顺序不同。"""
        order = list(self.view["proxies"])
        got = p.match_include_all(order, {"include-all": True})
        self.assertEqual(got, order)
        # 反复调用必须完全一致
        self.assertEqual(got, p.match_include_all(list(order), {"include-all": True}))
    def test_select_candidate_groups_skips_empty(self):
        selected, skipped, resolved = p.select_candidate_groups(
            self.view, ["香港节点", "空组", "不存在"]
        )
        self.assertEqual(selected, ["香港节点"])
        self.assertEqual([s["group"] for s in skipped], ["不存在", "空组"])
        self.assertEqual(resolved["香港节点"], ["A", "B"])

    def test_unique_nodes_dedupes_across_groups(self):
        _, _, resolved = p.select_candidate_groups(self.view, ["香港节点", "美国节点"])
        self.assertEqual(p.unique_nodes(["香港节点", "美国节点"], resolved), ["A", "B", "C"])

    def test_build_isolated_config_is_minimal(self):
        cfg = p.build_isolated_config(self.view, ["A", "B"], [31001, 31002])
        self.assertEqual(cfg["rules"], ["MATCH,DIRECT"])
        self.assertEqual(cfg["secret"], "")
        self.assertEqual(cfg["external-controller"], "")
        self.assertFalse(cfg["tun"]["enable"])
        self.assertNotIn("proxy-groups", cfg)
        self.assertEqual([x["server"] for x in cfg["proxies"]], ["a.example", "b.example"])
        self.assertNotIn("rule-providers", cfg)
        self.assertNotIn("proxy-providers", cfg)

    def test_each_node_gets_its_own_listener(self):
        cfg = p.build_isolated_config(self.view, ["A", "B"], [31001, 31002])
        listeners = cfg["listeners"]
        self.assertEqual([l["proxy"] for l in listeners], ["A", "B"])
        self.assertEqual([l["port"] for l in listeners], [31001, 31002])
        self.assertEqual({l["type"] for l in listeners}, {"mixed"})
        self.assertEqual({l["listen"] for l in listeners}, {"127.0.0.1"})
        # 没有 selector/controller 就不需要混合入口
        self.assertEqual(cfg["mixed-port"], 0)

    def test_isolated_config_rejects_port_mismatch(self):
        with self.assertRaises(p.ProbeError):
            p.build_isolated_config(self.view, ["A", "B"], [31001])

    def test_redaction_drops_credentials(self):
        proxy = {"type": "vless", "server": "a", "port": 1, "uuid": "SECRET-UUID",
                 "password": "SECRET-PW"}
        self.assertNotIn("SECRET", json.dumps(p.redact_proxy(proxy), ensure_ascii=False))


class PortTest(unittest.TestCase):
    def test_allocated_ports_are_distinct(self):
        ports = p.allocate_ports(8)
        self.assertEqual(len(set(ports)), 8)

    def test_allocation_skips_excluded_ports(self):
        first = p.allocate_ports(1)[0]
        got = p.allocate_ports(3, exclude={first})
        self.assertNotIn(first, got)
        self.assertEqual(len(set(got)), 3)

    def test_worker_count_is_bounded(self):
        self.assertEqual(p.worker_count(6, 9), 6)
        self.assertEqual(p.worker_count(6, 3), 3)
        self.assertEqual(p.worker_count(0, 3), 1)


class StatsTest(unittest.TestCase):
    def test_build_rounds_counts(self):
        rounds = p.build_rounds(1, 22)
        self.assertEqual(len(rounds), 23)
        self.assertEqual(rounds[0], ("warmup", 1))
        self.assertEqual(rounds[-1], ("sample", 22))
        self.assertEqual(sum(1 for phase, _ in rounds if phase == "sample") * 3, 66)

    def test_build_rounds_without_warmup(self):
        rounds = p.build_rounds(0, 3)
        self.assertEqual([r[0] for r in rounds], ["sample"] * 3)

    def test_sample_stats_exact(self):
        samples = [
            {"ms": 100, "ok": True}, {"ms": 200, "ok": True}, {"ms": 300, "ok": True},
            {"ms": None, "ok": False}, {"ms": None, "ok": False},
        ]
        got = p.sample_stats(samples)
        self.assertEqual(got["ok"], 3)
        self.assertEqual(got["total"], 5)
        self.assertEqual(got["loss"], 40.0)
        self.assertEqual(got["med"], 200)
        self.assertEqual(got["p90"], 300)
        self.assertEqual(got["jitter"], 82)

    def test_sample_stats_all_failed(self):
        got = p.sample_stats([{"ms": None, "ok": False}])
        for key in ("med", "p90", "max", "jitter"):
            self.assertIsNone(got[key])

    def test_sample_stats_empty_is_not_a_crash(self):
        got = p.sample_stats([])
        self.assertEqual(got["total"], 0)
        self.assertIsNone(got["loss"])
        self.assertIsNone(got["med"])

    def test_zscore_lower_is_better(self):
        rows = [
            {"name": "fast", "med": 100, "p90": 150, "jitter": 20, "loss": 0},
            {"name": "slow", "med": 900, "p90": 950, "jitter": 300, "loss": 10},
            {"name": "dead", "med": None, "p90": None, "jitter": None, "loss": 100},
        ]
        p.zscore_and_score(rows, p.DEFAULT_WEIGHTS)
        self.assertLess(rows[0]["score"], rows[1]["score"])
        self.assertIsNone(rows[2]["score"])
        self.assertEqual([r["name"] for r in p.rank_rows(rows)], ["fast", "slow", "dead"])

    def test_zscore_is_centered_on_zero_for_mixed_set(self):
        """回归：跨组标准化下约一半节点恒为负，不能当质量标签用。"""
        rows = [{"name": f"n{i}", "med": 100 * (i + 1), "p90": 100 * (i + 1),
                 "jitter": 10, "loss": 0} for i in range(6)]
        p.zscore_and_score(rows, p.DEFAULT_WEIGHTS)
        self.assertEqual(sum(1 for r in rows if r["score"] < 0), 3)

    def test_weights_must_sum_to_one(self):
        with self.assertRaises(p.ProbeError):
            p.zscore_and_score([], {"median": 1, "p90": 1, "jitter": 0, "loss": 0})


class VerdictTest(unittest.TestCase):
    def test_verdict_uses_rank_not_absolute_score(self):
        good = {"ok": 22, "total": 22, "loss": 0, "jitter": 100}
        self.assertEqual(p.verdict_for(good, 0), "优先")
        self.assertEqual(p.verdict_for(good, 1), "备选")
        self.assertEqual(p.verdict_for(good, 3), "可用")

    def test_verdict_flags_failures_first(self):
        self.assertEqual(p.verdict_for({"ok": 0, "total": 22, "loss": 100, "jitter": None}, 0), "失效")
        self.assertEqual(p.verdict_for({"ok": 20, "total": 22, "loss": 9.1, "jitter": 10}, 0), "有丢包")
        self.assertEqual(p.verdict_for({"ok": 22, "total": 22, "loss": 0, "jitter": 1500}, 0), "抖动高")

    def test_verdict_marks_unprobed_nodes(self):
        """中断时零样本的节点不能报「失效」，那是未测。"""
        self.assertEqual(p.verdict_for({"ok": 0, "total": 0, "loss": None}, 0), "未测")

    def test_attach_verdicts_ranks_within_group(self):
        rows = [
            {"group": "G", "name": "a", "ok": 22, "total": 22, "loss": 0, "jitter": 10, "score": 0.1},
            {"group": "G", "name": "b", "ok": 22, "total": 22, "loss": 0, "jitter": 10, "score": -0.2},
            {"group": "H", "name": "c", "ok": 22, "total": 22, "loss": 0, "jitter": 10, "score": 5.0},
        ]
        p.attach_verdicts(rows)
        self.assertEqual([r["rank_in_group"] for r in rows], [2, 1, 1])
        self.assertEqual([r["verdict"] for r in rows], ["备选", "优先", "优先"])


class GroupAttachTest(unittest.TestCase):
    def test_attach_groups_shares_one_sample_set(self):
        node_rows = [
            {"name": "A", "ok": 22, "total": 22, "loss": 0, "med": 100, "p90": 120,
             "jitter": 10, "score": -0.5},
        ]
        rows = p.attach_groups(["G1", "G2"], {"G1": ["A"], "G2": ["A"]}, node_rows)
        self.assertEqual([r["group"] for r in rows], ["G1", "G2"])
        self.assertEqual({r["score"] for r in rows}, {-0.5})
        # 每行是独立 dict，改一个不会污染另一个
        rows[0]["verdict"] = "优先"
        self.assertNotIn("verdict", rows[1])


class FormulaTest(unittest.TestCase):
    def test_formula_follows_custom_weights(self):
        weights = {"median": 0.5, "p90": 0.3, "jitter": 0.1, "loss": 0.1}
        text, expr = p.format_formula(weights)
        self.assertIn("0.5×中位", text)
        self.assertIn("0.3×P90", text)
        self.assertIn("0.5*z(median)", expr)
        self.assertNotIn("0.25×中位", text)

    def test_chart_scale_grows_with_data(self):
        self.assertEqual(p.chart_scale([1500])[0] >= 1650, True)
        self.assertGreater(p.chart_scale([9000])[0], 9000)


class CliTest(unittest.TestCase):
    def test_explicit_out_dir_is_used_verbatim(self):
        """回归：曾用 endswith('temp/probe') 判断，把 /x/mytemp/probe 误当默认目录。"""
        args = p.parse_args(["--out-dir", "/x/mytemp/probe"])
        self.assertEqual(args.out_dir, "/x/mytemp/probe")

    def test_default_out_dir_gets_timestamp(self):
        args = p.parse_args([])
        self.assertRegex(args.out_dir, r"temp/probe/\d{8}T\d{6}Z$")

    def test_group_and_all_groups_coexist(self):
        args = p.parse_args(["--group", "A", "--group", "B"])
        self.assertEqual(args.group, ["A", "B"])


class RenderTest(unittest.TestCase):
    def setUp(self):
        weights = dict(p.DEFAULT_WEIGHTS)
        self.report = {
            "schema_version": p.SCHEMA_VERSION, "interrupted": False,
            "generated_at": "t0", "finished_at": "t1",
            "config": {"source": "/cfg", "mihomo": "/bin", "mihomo_version": "v1"},
            "method": {"warmup": 1, "rounds": 22, "concurrency": 6,
                       "unique_nodes": 2, "weights": weights,
                       "formula_text": p.format_formula(weights)[0],
                       "formula": p.format_formula(weights)[1]},
            "groups": {"测试节点": {"node_count": 2, "ok": 2, "total": 2, "loss": 0,
                                "med": 100, "p90": 120, "jitter": 10,
                                "top": ["A", "B"], "dead": []}},
            "nodes": [
                {"group": "测试节点", "name": "A", "ok": 22, "total": 22, "loss": 0,
                 "med": 100, "p90": 120, "jitter": 10, "score": -1.0, "verdict": "优先",
                 "rank_in_group": 1, "country": "US", "city": "San Jose", "org": "AS1",
                 "entry_server": "a.example", "entry_port": "443"},
                {"group": "测试节点", "name": "B", "ok": 0, "total": 22, "loss": 100,
                 "med": None, "p90": None, "jitter": None, "score": None, "verdict": "失效",
                 "rank_in_group": 2, "country": None, "city": None, "org": None,
                 "entry_server": "b.example", "entry_port": "80"},
            ],
            "skipped": [{"group": "韩国节点", "reason": "无成员"}],
        }

    def test_markdown_has_recommendations_and_verdicts(self):
        text = p.render_markdown(self.report)
        self.assertIn("综合最佳", text)
        self.assertIn("零丢包优先", text)
        self.assertIn("优先", text)
        self.assertIn("失效", text)
        self.assertIn("采样 22 轮 × 2 节点", text)
        self.assertIn("并发 6", text)

    def test_markdown_does_not_embed_proxy_credentials(self):
        report = json.loads(json.dumps(self.report))
        report["nodes"][0]["uuid"] = "SECRET-UUID"
        self.assertNotIn("SECRET-UUID", p.render_markdown(report))

    def test_html_escapes_scope_breakout(self):
        report = json.loads(json.dumps(self.report))
        report["nodes"][0]["name"] = "</script><script>alert(1)</script>"
        text = p.render_html(report)
        self.assertNotIn("<script>alert(1)</script>", text)
        self.assertIn("\\u003c/script\\u003e", text)

    def test_html_runtime_escapes_data(self):
        """回归：payload 里的 < 会被 JSON.parse 还原，渲染时必须再转义。"""
        text = p.render_html(self.report)
        self.assertIn("const esc=", text)
        self.assertIn("esc(d.name)", text)
        self.assertIn("esc(d.group)", text)
        self.assertIn("esc(d.verdict)", text)

    def test_html_uses_payload_verdict_and_chart_scale(self):
        text = p.render_html(self.report)
        self.assertIn("VCLS[d.verdict]", text)
        self.assertIn("R.chart.max", text)
        self.assertNotIn("max=6000", text)

    def test_html_formula_matches_report_weights(self):
        report = json.loads(json.dumps(self.report))
        report["method"]["formula_text"] = p.format_formula(
            {"median": 0.5, "p90": 0.3, "jitter": 0.1, "loss": 0.1})[0]
        text = p.render_html(report)
        self.assertIn("0.5×中位", text)

    def test_json_report_has_no_secret_fields(self):
        payload = json.dumps(self.report, ensure_ascii=False)
        self.assertNotIn("uuid", payload)
        self.assertNotIn("password", payload)


if __name__ == "__main__":
    unittest.main(verbosity=2)
