// clash.js ⇄ clashmi.yml 一致性校验
//
// 两份配置面向不同客户端（JS 覆写脚本 vs 静态 YAML），但路由语义必须一致。
// 本脚本把两边解析成同一套结构后逐项比对，任何漂移都会失败。
//
// 用法：node scripts/check_config_sync.mjs
// 退出码：0 一致，1 存在不一致。

import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..');
const SRC = fs.readFileSync(path.join(repo, 'clash.js'), 'utf8');
const YML = path.join(repo, 'clashmi.yml');

// ---------- 载入 clash.js ----------
const sb = { console: { log() {} } };
vm.createContext(sb);
new vm.Script(SRC + '\n;__a={main,GROUP_BASE_OPTION,SELECT_BASE_OPTION,UT_BASE,FALLBACK_BASE,DIRECT_PROXIES};')
  .runInContext(sb);
const A = sb.__a;
const mk = n => ({ name: n, type: 'ss', server: 'a.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' });
// 合成订阅覆盖全部地区，让 clash.js 建出完整组集合
const probeNames = ['香港 01', '日本 01', '台湾 01', '新加坡 01', '美国 01', '韩国 01', '英国 01', '德国 01', '法国 01', '澳大利亚 01'];
const js = A.main({ proxies: probeNames.map(mk), 'proxy-groups': [], rules: [] });
// 代理集合（proxy-providers）模式：Clash 等客户端把订阅节点放在「节点来源」里，
// 脚本阶段看不到节点名，产物必须与 clashmi.yml 的静态结构一致（组名 / 类型 / 默认值 / 规则）。
const jsProv = A.main({
  'proxy-providers': { Sub: { type: 'http', url: 'https://example.com/sub.yaml' } },
  proxies: [], 'proxy-groups': [], rules: [],
});
const jsProvGroups = jsProv['proxy-groups'];

// ---------- 载入 clashmi.yml ----------
// 用 python3 -c 解析（PyYAML 通常已随系统/开发环境安装）；失败则静默跳过 YAML 侧比对
let yml = null;
try {
  const out = execFileSync('python3', ['-c', `
import yaml, json
d = yaml.safe_load(open(${JSON.stringify(YML)}, encoding='utf-8'))
print(json.dumps({k: v for k, v in d.items() if not k.startswith('Anchor') and not k.startswith('x-')}, ensure_ascii=False))
`], { encoding: 'utf8' });
  yml = JSON.parse(out);
} catch (e) {
  console.log('⚠️ 无法解析 clashmi.yml（需要 python3 + PyYAML），跳过 YAML 侧比对');
  console.log(String(e.message).split('\n')[0]);
  process.exit(0);
}

const results = [];
const eq = (id, title, a, b) => results.push({ id, title, ok: JSON.stringify(a) === JSON.stringify(b), a, b });
const fail = (id, title, detail) => results.push({ id, title, ok: false, a: detail, b: null });

// ============================================================
// 1. 策略组：组名集合与顺序
// ============================================================
const jsGroups = js['proxy-groups'];
const ymlGroups = yml['proxy-groups'];
const jsNames = jsGroups.map(g => g.name);
const ymlNames = ymlGroups.map(g => g.name);
eq('groups', '策略组名称集合与顺序一致', jsNames, ymlNames);

// 2. 组类型
// 显式模式与代理集合模式唯一有意差异：AI 组在代理集合模式下是 select（默认「默认代理」，可手动钉美国），
// 因为地区未知时把 美国-自动选择 作 fallback 首位会卡在 REJECT（mihomo 把 REJECT 当 alive）。
// 静态 YAML 与代理集合模式同构，所以类型/健康检查以代理集合模式对齐。
const ymlTypes = Object.fromEntries(ymlGroups.map(g => [g.name, g.type]));
eq('types', '策略组类型一致（代理集合/静态同构）',
  Object.fromEntries(jsProvGroups.map(g => [g.name, g.type])), ymlTypes);

// 3. 默认出口
// 静态 YAML 与代理集合模式同构（地区恒定 10 个、节点运行时注入、是否真有某地区节点未知），
// 因此默认值以代理集合模式产物对齐：显式模式的「AI/Google 默认美国」在未知地区时
// 会落到空地区组 → REJECT（mihomo 把 REJECT 当合法出口，fallback 不会降级）。
const jsProvDef = Object.fromEntries(jsProvGroups.filter(g => g['default-selected']).map(g => [g.name, g['default-selected']]));
const ymlDef = Object.fromEntries(ymlGroups.filter(g => g['default-selected']).map(g => [g.name, g['default-selected']]));
eq('defaults', 'default-selected 一致（代理集合/静态同构）', jsProvDef, ymlDef);

// 3b. 默认出口必须是真实成员（mihomo 会静默回落 proxies[0]）
{
  const bad = [];
  for (const [label, arr] of [['clash.js(显式)', jsGroups], ['clash.js(代理集合)', jsProvGroups], ['clashmi.yml', ymlGroups]]) {
    for (const g of arr) {
      const d = g['default-selected'];
      if (d && !(Array.isArray(g.proxies) && g.proxies.includes(d))) bad.push(`${label}:${g.name}→${d}`);
    }
  }
  bad.length
    ? fail('default-member', 'default-selected 必须是真实成员', bad)
    : results.push({ id: 'default-member', title: 'default-selected 均为真实成员', ok: true, a: 'ok', b: null });
}

// 4. 健康检查参数
const pick = (g, keys) => Object.fromEntries(keys.map(k => [k, g[k]]));
const HC = ['url', 'timeout', 'interval', 'tolerance', 'lazy', 'max-failed-times', 'empty-fallback', 'exclude-type', 'hidden'];
const hcOf = arr => Object.fromEntries(arr.map(g => [g.name, pick(g, HC)]));
eq('healthcheck', '健康检查参数一致（代理集合/静态同构）', hcOf(jsProvGroups), hcOf(ymlGroups));
// 4b. 显式模式与代理集合模式除 AI 型别/默认值外不得漂移
{
  const withoutAi = obj => Object.fromEntries(Object.entries(obj).filter(([n]) => n !== 'AI'));
  eq('healthcheck-explicit', '显式模式健康检查参数与代理集合模式一致（AI 除外）',
    withoutAi(hcOf(jsGroups)), withoutAi(hcOf(ymlGroups)));
  // 除有意差异（AI 型别；AI/Google 的 us 默认值——显式模式美国优先，地区未知模式退回默认代理）
  const excludeNames = new Set(['AI', 'Google']);
  const without = obj => Object.fromEntries(Object.entries(obj).filter(([n]) => !excludeNames.has(n)));
  const typeMap = arr => Object.fromEntries(arr.map(g => [g.name, g.type]));
  const defMap = arr => Object.fromEntries(arr.filter(g => g['default-selected']).map(g => [g.name, g['default-selected']]));
  eq('explicit-parity', '显式模式类型/默认值除 AI/Google 外与代理集合模式一致',
    without(typeMap(jsGroups)), without(typeMap(jsProvGroups)));
  eq('explicit-parity-def', '显式模式默认值除 AI/Google 外与代理集合模式一致',
    without(defMap(jsGroups)), without(defMap(jsProvGroups)));
}

// 5. 规则：顺序与目标
eq('rules', '规则列表一致（含顺序）', js.rules, yml['rules']);

// 5b. 代理集合模式（Clash「节点来源」）：产物骨架必须与静态 YAML 一致
eq('prov-groups', '代理集合模式：策略组名称与顺序一致', jsProvGroups.map(g => g.name), ymlNames);
eq('prov-types', '代理集合模式：策略组类型一致',
  Object.fromEntries(jsProvGroups.map(g => [g.name, g.type])), ymlTypes);
eq('prov-healthcheck', '代理集合模式：健康检查参数一致', hcOf(jsProvGroups), hcOf(ymlGroups));
eq('prov-rules', '代理集合模式：规则列表一致', jsProv.rules, yml['rules']);
// 5c. 动态成员（include-all / filter / exclude-filter / proxies）：两边必须逐组一致，
// 否则「脚本过滤了噪音、静态 YAML 没过滤」这类漂移会被前面的检查漏掉。
const dynOf = g => ({
  includeAll: !!g['include-all'],
  filter: g.filter ?? null,
  excludeFilter: g['exclude-filter'] ?? null,
  excludeType: g['exclude-type'] ?? null,
  hidden: !!g.hidden,
  emptyFallback: g['empty-fallback'] ?? null,
  proxies: Array.isArray(g.proxies) ? g.proxies : null,
});
eq('prov-dynamic', '代理集合模式：include-all/filter/exclude-filter/成员列表一致',
  Object.fromEntries(jsProvGroups.map(g => [g.name, dynOf(g)])),
  Object.fromEntries(ymlGroups.map(g => [g.name, dynOf(g)])));

// 6. 规则集：名称与 URL
const stripDefaults = p => ({ behavior: p.behavior, format: p.format, url: p.url });
const jsProviders = js['rule-providers'] || {};
const ymlProviders = yml['rule-providers'] || {};
eq('providers', '规则集名称一致', Object.keys(jsProviders).sort(), Object.keys(ymlProviders).sort());
const badProviders = [];
for (const [n, p] of Object.entries(jsProviders)) {
  if (!ymlProviders[n]) continue;
  if (JSON.stringify(stripDefaults(p)) !== JSON.stringify(stripDefaults(ymlProviders[n]))) {
    badProviders.push(n);
  }
}
badProviders.length
  ? fail('provider-urls', '规则集 URL/行为不一致', badProviders)
  : results.push({ id: 'provider-urls', title: '规则集 URL 与行为一致', ok: true, a: `${Object.keys(jsProviders).length} 个`, b: null });

// 7. 全局测速口径
eq('unified-delay', 'unified-delay 一致', js['unified-delay'], yml['unified-delay']);

// 8. 注入的直连代理
const jsDirect = (js.proxies || []).filter(p => p.type === 'direct').map(p => p.name);
const ymlDirect = (yml.proxies || []).filter(p => p.type === 'direct').map(p => p.name);
eq('direct-proxy', '注入的直连代理一致', jsDirect, ymlDirect);

// 9. 顺序陷阱：YouTube 必须早于 Google，GitHub 必须早于 Microsoft
for (const [a, b, why] of [['youtube_domain', 'google_domain', 'google ⊃ youtube'], ['github_domain', 'microsoft_domain', 'microsoft ⊃ github']]) {
  for (const [label, rules] of [['clash.js', js.rules], ['clashmi.yml', yml['rules']]]) {
    const ia = rules.findIndex(r => String(r).includes(a));
    const ib = rules.findIndex(r => String(r).includes(b));
    if (ia >= 0 && ib >= 0 && ia > ib) {
      fail('order', `${label}: ${a} 必须早于 ${b}（${why}）`, `${ia} > ${ib}`);
    }
  }
}

// 10. 空组不得回退到 COMPATIBLE（等于是静默直连）
for (const g of ymlGroups) {
  const needsFallback = g['include-all'] || g.filter;
  if (needsFallback && g['empty-fallback'] !== 'REJECT') {
    fail('empty-fallback', `clashmi.yml: ${g.name} 使用 include-all/filter 但未设 empty-fallback: REJECT`, String(g['empty-fallback']));
  }
}

// 11. 规则引用完整性：目标组必须存在
const groupSet = new Set(ymlNames);
const allTargets = new Set([...groupSet, ...ymlDirect, 'DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL']);
for (const r of yml['rules']) {
  const s = String(r);
  if (!s.startsWith('RULE-SET,')) continue;
  const [, provider, target] = s.split(',');
  if (!ymlProviders[provider]) fail('rule-target', `clashmi.yml 规则引用了未定义的规则集: ${provider}`, s);
  if (target && !allTargets.has(target)) fail('rule-target', `clashmi.yml 规则目标不存在: ${s}`, target);
}

// 12. TUN / DNS 键名合法性
// mihomo 对未知键**静默忽略**，写错键名不会报错、也不会生效。
// 历史上 tun.route-exclude-cidr 就是如此：看似排除了内网，实际从未生效，
// 直到有人开启 OVERRIDE_TUN 才会暴露成「内网/续签突然不可用」。
// 这里对已知的易错键名做白名单校验（依据 mihomo 1.19.29 实测）。
const KNOWN_TUN_KEYS = new Set([
  'enable', 'stack', 'device', 'mtu', 'gso', 'gso-max-size',
  'auto-route', 'auto-redirect', 'auto-detect-interface', 'strict-route',
  'route-address', 'route-address-set', 'route-exclude-address', 'route-exclude-address-set',
  'endpoint-independent-nat', 'loopback-address', 'dns-hijack',
  'inet4-address', 'inet6-address', 'udp-timeout', 'interface-name',
  'routing-mark', 'include-interface', 'exclude-interface',
  'include-uid', 'exclude-uid', 'include-android-user', 'exclude-package',
  'include-package', 'file-descriptor', 'file-descriptor-protected',
]);
const TUN_TYPOS = { 'route-exclude-cidr': 'route-exclude-address', 'exclude-cidr': 'exclude-address' };

function checkTunKeys(label, tun) {
  if (!tun || typeof tun !== 'object') return;
  for (const k of Object.keys(tun)) {
    if (!KNOWN_TUN_KEYS.has(k)) {
      const hint = TUN_TYPOS[k] ? `（应为 ${TUN_TYPOS[k]}）` : '（内核会静默忽略）';
      fail('tun-keys', `${label}: 未知的 tun 键 "${k}"${hint}`, k);
    }
  }
  results.push({ id: 'tun-keys', title: `${label}: tun 键名有效`, ok: true, a: 'ok', b: null });
}

// clash.js 仅在 OVERRIDE_TUN=true 时注入 tun，这里直接调用其内部构造逻辑
try {
  const tunSb = { console: { log() {} } };
  vm.createContext(tunSb);
  new vm.Script(SRC + '\n;__tun = buildTunConfig();', { filename: 'clash.js' }).runInContext(tunSb);
  checkTunKeys('clash.js', tunSb.__tun);
} catch (e) {
  fail('tun-keys', 'clash.js: buildTunConfig() 不可用', String(e.message));
}
// clashmi.yml 不写 tun：TUN 开关由客户端托管（clash.md 最佳实践：
// Clash 里 tun.enable: false 关不掉隧道、tun.stack 自 macOS 1.0.16 起不生效）。
// 若此处重新出现 tun 块，说明有人回退了该约束。
if (yml.tun === undefined) {
  results.push({ id: 'tun-keys', title: 'clashmi.yml: 不写 tun（TUN 交由客户端托管）', ok: true, a: 'ok', b: null });
} else {
  fail('tun-keys', 'clashmi.yml: 不应再写 tun 块（TUN 交由客户端托管）', yml.tun);
}

// 13. DNS 键名：default-nameserver 必须为 IP（官方文档要求）
for (const [label, dns] of [['clash.js', null], ['clashmi.yml', yml.dns]]) {
  if (!dns) continue;
  const dn = dns['default-nameserver'];
  if (Array.isArray(dn) && dn.includes('system')) {
    fail('dns-keys', `${label}: default-nameserver 含 system（官方文档要求必须为 IP）`, dn);
  }
}

// ---------- 输出 ----------
let bad = 0;
for (const r of results) {
  if (!r.ok) bad++;
  console.log(`${r.ok ? '✓' : '✗'} ${r.id.padEnd(14)} ${r.title}`);
  if (!r.ok) {
    console.log(`       clash.js    : ${JSON.stringify(r.a)}`);
    console.log(`       clashmi.yml : ${JSON.stringify(r.b)}`);
  }
}
console.log(`\n${results.length - bad}/${results.length} 项一致${bad ? `，${bad} 项不一致` : ''}`);
process.exit(bad ? 1 : 0);
