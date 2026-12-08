// flclash.js —— FlClash 覆写脚本
//
// 来源：基于 Gemini 生成的 gemini-code-1792722585390.js 修订而成。
// 修订目标：空组不再静默直连、节点引用保持自洽、AI 候选池受约束、名称分类有边界。
// 评价过程与证据见 temp/notes/gemini-flclash-review.md（临时工件，不入库）。
//
// 与 clash.js 无派生关系：这是独立的第三方脚本修订版，组名与规则自成一系。
// 改动本文件后需重新跑 mihomo -t 校验，并复查空节点、仅美国节点两种样本。
// Clash 只做代理；独立 EasyTier 靠进程直连 + my_direct relay 域名避代理（FlClash 需开启进程匹配）。
function main(config) {
  var GROUP_ORDER = ["节点选择", "AI专线", "研发加速", "流媒体服务", "AI自动选择", "亚太智能优选", "故障自动转移", "手动选择"];
  var FIXED_GROUP_NAMES = ["节点选择", "AI专线", "研发加速", "流媒体服务", "AI自动选择", "亚太智能优选", "故障自动转移", "手动选择", "香港节点", "台湾节点", "新加坡节点", "日本节点", "韩国节点", "美国节点", "香港节点-自动", "台湾节点-自动", "新加坡节点-自动", "日本节点-自动", "韩国节点-自动", "美国节点-自动"];
  var BUILTIN = ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"];

  // 倍率标记只删 >=2 的整数倍率与带小数的倍率，保留 1x 这类正常标价。
  var NOISE = "剩余|流量|到期|官网|重置|套餐|订阅|域名|地址|失联|距离|下次|通知|公告|客服|群组|频道|备用|网址|禁止|测速|说明|使用|教程|过滤|expire|traffic|website|reset|群|倍率" +
    "|(?:[2-9](?:\\.\\d+)?|[1-9][0-9]+(?:\\.\\d+)?|1\\.\\d+)x(?![0-9A-Za-z])";

  // ASCII 国家码要求前后不是字母，避免 AUS/RUS 被当成 US，SG 被当成 G。
  function code(alt) {
    return "(?:^|[^A-Za-z])(?:" + alt + ")(?:[^A-Za-z]|$)";
  }
  var PAT = {
    hk: "香港|港|" + code("HK|HKG|HGC|WTT|HKT|CMI|Hong ?Kong"),
    tw: "台湾|臺灣|台北|新北|彰化|台|" + code("TW|TWN|Taiwan|Hinet"),
    sg: "新加坡|狮城|" + code("SG|SGP|Singapore"),
    jp: "日本|东京|大阪|埼玉|日|" + code("JP|JPN|Japan|Tokyo|Osaka"),
    kr: "韩国|首尔|韩|" + code("KR|KOR|Korea|Seoul"),
    us: "美国|美西|美东|洛杉矶|圣何塞|西雅图|芝加哥|硅谷|波特兰|达拉斯|" + code("US|USA|United ?States|America|Los ?Angeles|San ?Jose|Seattle"),
    banned: "香港|港|澳门|澳門|Macau|俄|Russia|回国|中国|大陆|" + code("HK|MO|RU|CN|China")
  };
  var RE = {};
  for (var key in PAT) RE[key] = new RegExp(PAT[key], "i");
  var RE_NOISE = new RegExp(NOISE, "i");
  function hit(name, key) { return RE[key].test(name); }
  function mihomo(key) { return "(?i)" + PAT[key]; }
  function mihomoAll(keys) { return "(?i)(?:" + keys.map(function (k) { return PAT[k]; }).join(")|(?:") + ")"; }

  // 1. 统一噪音口径：清理、分组、手动选择使用同一个过滤表。
  var raw = Array.isArray(config["proxies"]) ? config["proxies"] : [];
  var kept = [];
  var seen = {};
  for (var i = 0; i < raw.length; i++) {
    var p = raw[i];
    if (!p || typeof p.name !== "string" || !p.name) continue;
    if (RE_NOISE.test(p.name)) continue;
    if (seen[p.name]) continue;
    seen[p.name] = true;
    kept.push(p);
  }

  // 2. 先替换策略组名，再让节点名与策略组名、内置出站、彼此都不冲突。
  var hasProviders = !!(config["proxy-providers"] && Object.keys(config["proxy-providers"]).length);
  var reserved = {};
  var i2;
  for (i2 = 0; i2 < GROUP_ORDER.length; i2++) reserved[GROUP_ORDER[i2]] = true;
  // 地区组与测速组是固定生成的组名，也必须与节点名互斥。
  for (i2 = 0; i2 < FIXED_GROUP_NAMES.length; i2++) reserved[FIXED_GROUP_NAMES[i2]] = true;
  for (i2 = 0; i2 < BUILTIN.length; i2++) reserved[BUILTIN[i2]] = true;
  var renamed = {};
  function uniqueName(base) {
    var candidate = base;
    var n = 2;
    while (reserved[candidate] || seen[candidate]) candidate = base + " (" + (n++) + ")";
    return candidate;
  }
  for (i2 = 0; i2 < kept.length; i2++) {
    var node = kept[i2];
    if (!reserved[node.name]) continue;
    var fresh = uniqueName(node.name + " ·节点");
    renamed[node.name] = fresh;
    delete seen[node.name];
    seen[fresh] = true;
    node.name = fresh;
  }

  // 3. dialer-proxy 跟随改名。悬空引用的清理放到策略组生成之后，才能以真实存在的组名为准。
  var names = [];
  for (i2 = 0; i2 < kept.length; i2++) names.push(kept[i2].name);
  for (i2 = 0; i2 < kept.length; i2++) {
    var dialer = kept[i2]["dialer-proxy"];
    if (typeof dialer === "string" && dialer && renamed[dialer]) kept[i2]["dialer-proxy"] = renamed[dialer];
  }
  if (raw.length > 0) config["proxies"] = kept;

  // 4. 地区分类：重叠标签保留在各地区组，但 AI 候选池排除任何命中禁区的节点。
  var regions = [
    { key: "hk", name: "香港节点", apac: true },
    { key: "tw", name: "台湾节点", apac: true },
    { key: "sg", name: "新加坡节点", apac: true },
    { key: "jp", name: "日本节点", apac: true },
    { key: "kr", name: "韩国节点", apac: true },
    { key: "us", name: "美国节点", apac: false }
  ];
  function inRegion(name, key) { return RE[key].test(name); }
  function pick(keys) {
    var out = [];
    for (var n = 0; n < names.length; n++) {
      for (var k = 0; k < keys.length; k++) {
        if (inRegion(names[n], keys[k])) { out.push(names[n]); break; }
      }
    }
    return out;
  }
  var apacKeys = ["hk", "tw", "sg", "jp", "kr"];
  PAT.apac = apacKeys.map(function (k) { return "(?:" + PAT[k] + ")"; }).join("|");
  RE.apac = new RegExp(PAT.apac, "i");
  var regionMembers = {};
  for (i2 = 0; i2 < regions.length; i2++) regionMembers[regions[i2].key] = pick([regions[i2].key]);
  var apacMembers = pick(apacKeys);
  var aiMembers = [];
  for (i2 = 0; i2 < names.length; i2++) {
    var nm = names[i2];
    if (hit(nm, "banned")) continue;
    var labels = 0;
    if (inRegion(nm, "tw")) labels++;
    if (inRegion(nm, "sg")) labels++;
    if (inRegion(nm, "jp")) labels++;
    if (inRegion(nm, "kr")) labels++;
    if (inRegion(nm, "us")) labels++;
    if (labels === 0) continue;
    // 多地区标签（如“台湾中转 美国”）无法从名称判定真实出口，不放进 AI 候选池。
    if (labels > 1) continue;
    aiMembers.push(nm);
  }

  // 5. 地区组固定生成 6 个（空地区靠 empty-fallback 兜底，不再跳过）：机场可能
  //    更换，含韩国节点的订阅随时会出现，组名固定后切换订阅不需要改脚本，面板里
  //    也不会出现「组突然多一个 / 少一个」。其余组只在有真实成员时创建；provider
  //    节点名在脚本阶段不可见，只能保留过滤组。
  var groups = [];
  function addGroup(g) { groups.push(g); }
  function withEmptyFallback(g) { if (!g["empty-fallback"]) g["empty-fallback"] = "REJECT"; return g; }
  // timeout 与 unified-delay 是两把尺子：unified-delay 让面板显示的是「已建连连接上
  // 第 2 次请求」的耗时（≈1 RTT），而 timeout 约束的是冷启动全过程（拨号 + TLS
  // 握手 + 首字节 + 第 2 次请求）。2026-12-08 实测 56 个节点：面板 240~900ms 对应
  // 真实冷启动 1300~7200ms（中位 7.2 倍，最大 29.8 倍）。5000ms 下 4/56 节点时通时
  // 不通，8000ms 下 37/37 全部稳定通过。与 clash.js 的 GROUP_BASE_OPTION.timeout
  // 取值保持一致，理由相同（见 clash.js:284-287）。
  var URL_TEST = { type: "url-test", url: "https://www.gstatic.com/generate_204", interval: 300, timeout: 8000, lazy: true, tolerance: 30, "expected-status": 204 };

  // 地区组拆两层：外层 select 承载「手动钉死」，内层 url-test 承载「区内自动挑最快」。
  // 外层 proxies[0] 指向内层，所以不钉的时候行为与原来的单层 url-test 完全一致；
  // 一旦在面板里选了某个裸节点，Selector.selectedProxy() 无条件返回它，探测结果
  // 再也改不动——这就是「真钉死」。
  //
  // 为什么必须拆：mihomo 的 URLTest.fast() 在 selected 分支的第一句就是
  //   if !proxy.AliveForTestUrl(u.testUrl) { continue }   // urltest.go:108
  // 探测失败会静默跳过手动钉住的节点；URLTestOption 只有 tolerance 一个字段
  // （urltest.go:18-20），没有任何开关能关掉这道 alive 门控。Selector.selectedProxy()
  // （selector.go:103-115）是唯一不看 alive 的选中逻辑，所以「钉死」只能落在 select 组上。
  //
  // 探测点数量不变：只有内层 url-test 带 interval，外层 select 不注册健康检查
  // （parser.go 只给非 select 组补 interval，provider.go:65 的 healthCheck.auto()
  // 在 interval==0 时为 false），面板延迟数据仍由内层提供。
  var regionGroups = [];
  var regionAutoGroups = [];
  // regionPopulated 决定该地区是否进入入口组的成员表，与是否生成无关：
  // 空地区组恒定回 empty-fallback（REJECT），把它列进 节点选择 / AI专线 等于
  // 提供一个「点了就断网」的选项。等该地区真有节点时自动加入。
  var regionPopulated = {};
  for (i2 = 0; i2 < regions.length; i2++) {
    var r = regions[i2];
    var members = regionMembers[r.key];
    regionPopulated[r.key] = members.length > 0 || hasProviders;

    var autoGroup = { name: r.name + "-自动", type: "url-test", hidden: true, url: URL_TEST.url, interval: URL_TEST.interval, timeout: URL_TEST.timeout, lazy: URL_TEST.lazy, tolerance: r.key === "us" ? 50 : 20, "expected-status": 204 };
    // hidden: true 让内层 -自动 组不出现在 FlClash 顶层组列表（proxies.dart:12
    // 只显示 hidden == false 的组）。它仍是外层 select 的成员，仍可在地区组里
    // 选回自动；mihomo 的 GET /proxies 也照常返回它，只是带 hidden 标记。
    // 嵌套状态解析用的是 groupsProvider（全量），不受显示过滤影响。
    // 空地区必须用 include-all + 地区 filter，不能给空数组：parser.go:117 会拒绝
    // proxies 与 use 都为空的组（`use` or `proxies` missing），mihomo -t 直接失败。
    // include-all 匹配不到任何节点时，parser.go:112-114 把成员替换为 empty-fallback
    // （REJECT），运行期安全；该地区日后真有节点也能自动接住。
    if (hasProviders || members.length === 0) {
      autoGroup["include-all"] = true;
      autoGroup.filter = mihomo(r.key);
      autoGroup["exclude-filter"] = "(?i)" + NOISE;
    } else {
      autoGroup.proxies = members;
    }
    regionAutoGroups.push(withEmptyFallback(autoGroup));

    var pinGroup = { name: r.name, type: "select" };
    if (hasProviders || members.length === 0) {
      pinGroup.proxies = [autoGroup.name];
      pinGroup["include-all"] = true;
      pinGroup.filter = mihomo(r.key);
      pinGroup["exclude-filter"] = "(?i)" + NOISE;
    } else {
      pinGroup.proxies = [autoGroup.name].concat(members);
    }
    regionGroups.push(withEmptyFallback(pinGroup));
  }
  function regionGroupNames(keys) {
    var out = [];
    for (var n = 0; n < regions.length; n++) {
      if (keys && keys.indexOf(regions[n].key) < 0) continue;
      if (regionPopulated[regions[n].key]) out.push(regions[n].name);
    }
    return out;
  }

  var apacGroup = withEmptyFallback({
    name: "亚太智能优选", type: "url-test", url: URL_TEST.url, interval: URL_TEST.interval, timeout: URL_TEST.timeout, lazy: URL_TEST.lazy, tolerance: 30, "expected-status": 204
  });
  if (hasProviders) {
    apacGroup["include-all"] = true;
    apacGroup.filter = mihomo("apac");
    apacGroup["exclude-filter"] = "(?i)" + NOISE;
  } else {
    apacGroup.proxies = apacMembers;
  }

  var fallbackGroup = withEmptyFallback({
    name: "故障自动转移", type: "fallback", url: URL_TEST.url, interval: 180, timeout: URL_TEST.timeout, lazy: URL_TEST.lazy, "expected-status": 204
  });
  if (hasProviders) {
    fallbackGroup["include-all"] = true;
    fallbackGroup.filter = mihomo("apac");
    fallbackGroup["exclude-filter"] = "(?i)" + NOISE;
  } else {
    fallbackGroup.proxies = apacMembers;
  }

  var aiAuto = withEmptyFallback({
    name: "AI自动选择", type: "url-test", url: URL_TEST.url, interval: 600, timeout: URL_TEST.timeout, lazy: URL_TEST.lazy, tolerance: 100, "expected-status": 204
  });
  if (hasProviders) {
    aiAuto["include-all"] = true;
    aiAuto.filter = mihomoAll(["tw", "sg", "jp", "us", "kr"]);
    aiAuto["exclude-filter"] = "(?i)" + NOISE + "|" + PAT.banned;
  } else {
    aiAuto.proxies = aiMembers;
  }

  var aiSelect = { name: "AI专线", type: "select", "empty-fallback": "REJECT" };
  var aiChoices = [];
  if (aiMembers.length > 0 || hasProviders) aiChoices.push("AI自动选择");
  // 地区组是复用的分组结构，不为 AI 再派生一套。AI专线 只是把它们当作手动
  // 锁地区的入口（组内再固定单节点由外层 select 完成），所以这里直接引用地区组名。
  // 2026-12-08 加入 hk：antigravity 已支持港澳地区。注意只加入 AI专线 的手动
  // 选项，不改 AI自动选择 的候选池——那个池的 exclude-filter 仍排除港澳，
  // 保持「跨区自动池 = 明确放行的地区」这条边界，需要时再单独放开。
  aiChoices = aiChoices.concat(regionGroupNames(["hk", "us", "jp", "tw", "sg", "kr"]));
  // 地区组现在是 select，选它就是锁地区 + 区内自动；在组内再选某个裸节点
  // 就是真钉死（外层 select 不看 alive）。所以不再追加裸节点名，避免面板上
  // 同一节点出现两次。
  // 「手动选择」是跨地区的一跳入口：没有它，AI 场景在自动挑错节点时没有任何
  // 逃生口（研发加速 / 流媒体服务 都能绕到 节点选择，只有 AI专线 没有）。
  // 只在真有节点时追加：空配置下 手动选择 会回退到 DIRECT，无脑加进去会让
  // AI专线 在无节点时静默直连，正是 empty-fallback REJECT 要防的事。
  if (names.length > 0 || hasProviders) aiChoices.push("手动选择");
  aiSelect.proxies = aiChoices.length ? aiChoices : ["REJECT"];

  var manual = { name: "手动选择", type: "select", "empty-fallback": "REJECT" };
  if (hasProviders) {
    manual["include-all"] = true;
    manual["exclude-filter"] = "(?i)" + NOISE;
  } else {
    manual.proxies = names.length ? names : ["DIRECT"];
  }

  // 6. 入口组的成员只引用真实存在的组，默认落在第一个真实可用的选项上。
  var fastOptions = [];
  if (apacMembers.length > 0 || hasProviders) fastOptions.push("亚太智能优选");
  if (apacMembers.length > 0 || hasProviders) fastOptions.push("故障自动转移");
  var allRegionNames = regionGroupNames(null);
  var proxyOptions = fastOptions.concat(allRegionNames);
  var devChoices = proxyOptions.concat(["节点选择", "DIRECT"]);
  var mediaChoices = [];
  var mediaPreference = ["香港节点", "台湾节点", "新加坡节点", "日本节点", "美国节点"];
  if (fastOptions.length) mediaChoices.push("亚太智能优选");
  for (i2 = 0; i2 < mediaPreference.length; i2++) {
    if (allRegionNames.indexOf(mediaPreference[i2]) >= 0) mediaChoices.push(mediaPreference[i2]);
  }
  mediaChoices.push("节点选择");

  var selectChoices = proxyOptions.slice();
  if (allRegionNames.length || fastOptions.length) selectChoices.push("手动选择");
  selectChoices.push("DIRECT");
  var uniq = [];
  var used = {};
  for (i2 = 0; i2 < selectChoices.length; i2++) {
    if (!used[selectChoices[i2]]) { used[selectChoices[i2]] = true; uniq.push(selectChoices[i2]); }
  }
  var mainSelect = withEmptyFallback({ name: "节点选择", type: "select", proxies: uniq });
  var devSelect = withEmptyFallback({ name: "研发加速", type: "select", proxies: devChoices });
  var mediaSelect = withEmptyFallback({ name: "流媒体服务", type: "select", proxies: mediaChoices });

  addGroup(mainSelect);
  addGroup(aiSelect);
  addGroup(devSelect);
  addGroup(mediaSelect);
  if (aiMembers.length > 0 || hasProviders) addGroup(aiAuto);
  if (apacMembers.length > 0 || hasProviders) addGroup(apacGroup);
  if (apacMembers.length > 0 || hasProviders) addGroup(fallbackGroup);
  for (i2 = 0; i2 < regionGroups.length; i2++) {
    addGroup(regionGroups[i2]);
    addGroup(regionAutoGroups[i2]);
  }
  addGroup(manual);
  config["proxy-groups"] = groups;

  // 7. 以真实生成的组名为准，清空指向不存在对象的 dialer-proxy。
  var finalGroupNames = {};
  for (i2 = 0; i2 < groups.length; i2++) finalGroupNames[groups[i2].name] = true;
  for (i2 = 0; i2 < BUILTIN.length; i2++) finalGroupNames[BUILTIN[i2]] = true;
  var nameSet = {};
  for (i2 = 0; i2 < kept.length; i2++) nameSet[kept[i2].name] = true;
  for (i2 = 0; i2 < kept.length; i2++) {
    var outbound = kept[i2]["dialer-proxy"];
    if (typeof outbound !== "string" || !outbound) continue;
    if (nameSet[outbound] || finalGroupNames[outbound]) continue;
    delete kept[i2]["dialer-proxy"];
  }

  // 8. 规则集与路由顺序保持原设计。
  var ghProxy = "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/";
  var myRulesBase = "https://v4.gh-proxy.org/https://raw.githubusercontent.com/cgoder/clash_rules/main/rules/";
  function createMrsRule(urlPath, behaviorType) {
    return {
      type: "http",
      behavior: behaviorType,
      format: "mrs",
      url: ghProxy + urlPath,
      path: "./ruleset/" + urlPath.split("/").join("_"),
      interval: 86400,
      proxy: "DIRECT"
    };
  }
  function createPersonalRule(fileName) {
    return {
      type: "http",
      behavior: "classical",
      format: "text",
      url: myRulesBase + fileName,
      path: "./ruleset/" + fileName,
      interval: 3600,
      proxy: "DIRECT"
    };
  }
  config["rule-providers"] = {
    "private-domain": createMrsRule("geosite/private.mrs", "domain"),
    "private-ip": createMrsRule("geoip/private.mrs", "ipcidr"),
    "my_proxy": createPersonalRule("my_proxy.list"),
    "my_direct": createPersonalRule("my_direct.list"),
    "ads-domain": createMrsRule("geosite/category-ads-all.mrs", "domain"),
    "openai": createMrsRule("geosite/openai.mrs", "domain"),
    "anthropic": createMrsRule("geosite/anthropic.mrs", "domain"),
    "google-gemini": createMrsRule("geosite/google-gemini.mrs", "domain"),
    "ai-not-cn": createMrsRule("geosite/category-ai-!cn.mrs", "domain"),
    "github": createMrsRule("geosite/github.mrs", "domain"),
    "docker": createMrsRule("geosite/docker.mrs", "domain"),
    "youtube": createMrsRule("geosite/youtube.mrs", "domain"),
    "google": createMrsRule("geosite/google.mrs", "domain"),
    "netflix": createMrsRule("geosite/netflix.mrs", "domain"),
    "telegram-domain": createMrsRule("geosite/telegram.mrs", "domain"),
    "telegram-ip": createMrsRule("geoip/telegram.mrs", "ipcidr"),
    "apple-cn": createMrsRule("geosite/apple@cn.mrs", "domain"),
    "microsoft-cn": createMrsRule("geosite/microsoft@cn.mrs", "domain"),
    "geolocation-not-cn": createMrsRule("geosite/geolocation-!cn.mrs", "domain"),
    "cn-domain": createMrsRule("geosite/cn.mrs", "domain"),
    "cn-ip": createMrsRule("geoip/cn.mrs", "ipcidr")
  };

  config["rules"] = [
    "PROCESS-NAME,easytier-core,DIRECT",
    "PROCESS-NAME,easytier-core.exe,DIRECT",
    "PROCESS-NAME,easytier-gui,DIRECT",
    "DOMAIN-SUFFIX,leoao-inc.com,DIRECT",
    "DOMAIN-SUFFIX,myqnapcloud.com,DIRECT",
    "DOMAIN-SUFFIX,myqnapcloud.cn,DIRECT",
    "RULE-SET,private-domain,DIRECT",
    "RULE-SET,private-ip,DIRECT,no-resolve",
    // SideStore / LiveContainer 续签认证端点必须显式走代理。
    // 不写这三条时它们依赖 geolocation-not-cn 间接命中代理，但
    // apple-cn 排在该规则集之前：上游一旦把域名并入 apple-cn，就会被判
    // 国内直连而续签失败（报 “could not determine this device's UDID”）。
    // 实测当前 geolocation-not-cn 命中，属运气而非保证，故改为显式规则。
    "DOMAIN,gsa.apple.com,节点选择",
    "DOMAIN,developerservices2.apple.com,节点选择",
    "DOMAIN,gspe1-ssl.ls.apple.com,节点选择",
    "RULE-SET,my_proxy,节点选择",
    "RULE-SET,my_direct,DIRECT",
    "AND,((NETWORK,UDP),(DST-PORT,443),(RULE-SET,youtube)),REJECT",
    "AND,((NETWORK,UDP),(DST-PORT,443),(RULE-SET,google)),REJECT",
    "RULE-SET,ads-domain,REJECT",
    "RULE-SET,openai,AI专线",
    "RULE-SET,anthropic,AI专线",
    "RULE-SET,google-gemini,AI专线",
    "RULE-SET,ai-not-cn,AI专线",
    "DOMAIN-SUFFIX,claude.ai,AI专线",
    "DOMAIN-SUFFIX,cursor.sh,AI专线",
    "DOMAIN-SUFFIX,cursor.com,AI专线",
    "DOMAIN-SUFFIX,openrouter.ai,AI专线",
    "DOMAIN-SUFFIX,perplexity.ai,AI专线",
    "DOMAIN-SUFFIX,x.ai,AI专线",
    "DOMAIN-SUFFIX,grok.com,AI专线",
    "DOMAIN-SUFFIX,poe.com,AI专线",
    "DOMAIN-SUFFIX,copilot.microsoft.com,AI专线",
    "DOMAIN-SUFFIX,githubcopilot.com,AI专线",
    "RULE-SET,github,研发加速",
    "RULE-SET,docker,研发加速",
    "DOMAIN-SUFFIX,pypi.org,研发加速",
    "DOMAIN-SUFFIX,pythonhosted.org,研发加速",
    "DOMAIN-SUFFIX,npmjs.org,研发加速",
    "DOMAIN-SUFFIX,bun.sh,研发加速",
    "DOMAIN-SUFFIX,huggingface.co,研发加速",
    "DOMAIN-SUFFIX,hf.co,研发加速",
    "RULE-SET,youtube,流媒体服务",
    "RULE-SET,netflix,流媒体服务",
    "RULE-SET,telegram-domain,节点选择",
    "RULE-SET,telegram-ip,节点选择,no-resolve",
    "RULE-SET,google,AI专线",
    "RULE-SET,apple-cn,DIRECT",
    // apple@cn 不含 apps.apple.com（原 apple-cn 包含），显式保留直连避免 App Store 链接回退代理。
    "DOMAIN,apps.apple.com,DIRECT",
    "RULE-SET,microsoft-cn,DIRECT",
    "RULE-SET,geolocation-not-cn,节点选择",
    "RULE-SET,cn-domain,DIRECT",
    "RULE-SET,cn-ip,DIRECT,no-resolve",
    "MATCH,节点选择"
  ];

  config["ipv6"] = false;
  config["unified-delay"] = true;
  config["tcp-concurrent"] = true;
  config["find-process-mode"] = "strict";
  // FlClash 在脚本跑完之后会无条件执行 rawConfig['profile']['store-selected'] = false
  // （lib/common/task.dart:334），所以这里给 profile 赋 store-selected: true 在 FlClash
  // 里永远不生效。选择的持久化实际由 FlClash 自己的 selectedMap + patchSelectGroup
  // 完成，内核 cache.db 里没有钉子——换客户端或清 FlClash 数据后手动选择会丢。
  // 保留这个分支只为让脚本在非 FlClash 环境（原生 mihomo）下也能落盘。
  if (!config["profile"]) config["profile"] = { "store-selected": true, "store-fake-ip": true };
  // global-client-fingerprint 已被内核移除，改为按协议在节点上设置 client-fingerprint。

  config["tun"] = {
    enable: true,
    stack: "mixed",
    "auto-route": true,
    "auto-detect-interface": true,
    // SideStore / LiveContainer 免电脑续签：把 10.7.0.1 当回环地址，
    // 让 App 连本机 10.7.0.1 的 lockdown 通道在设备内部自环，替代 LocalDevVPN。
    // 该键只声明地址，真正的反射由 sing-tun 各栈自行处理（system / mixed /
    // gvisor / mipstack 均有判定），所以 stack 不必改成 gvisor。
    "loopback-address": ["10.7.0.1"],
    // 严格路由会强制劫持本地/内网流量，易导致自环失败。
    "strict-route": false,
    "dns-hijack": ["any:53", "tcp://any:53"],
    // 10.0.0.0/8 与 10.7.0.0/24 必须排除在列表外：loopback 用的是 10.7.0.1，
    // 一旦整段被排除，续签会失效。100.64.0.0/10 仍保留（运营商级 NAT）。
    "route-exclude-address": [
      "192.168.0.0/16", "172.16.0.0/12", "100.64.0.0/10",
      "169.254.0.0/16", "fc00::/7", "fe80::/10"
    ]
  };

  config["sniffer"] = {
    enable: true,
    "force-dns-mapping": true,
    "parse-pure-ip": true,
    "override-destination": true,
    sniff: {
      HTTP: { ports: [80, "8080-8880"], "override-destination": true },
      TLS: { ports: [443, 8443] },
      QUIC: { ports: [443, 8443] }
    },
    "skip-domain": ["+.push.apple.com", "Mijia Cloud", "+.lan", "+.leoao-inc.com"]
  };

  var nsPolicy = {};
  nsPolicy["rule-set:private-domain"] = "system";
  nsPolicy["+.leoao-inc.com"] = "system";
  nsPolicy["+.lan"] = "system";

  config["dns"] = {
    enable: true,
    ipv6: false,
    "prefer-h3": false,
    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "default-nameserver": ["223.5.5.5", "119.29.29.29"],
    "proxy-server-nameserver": ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"],
    "direct-nameserver": ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"],
    "direct-nameserver-follow-policy": true,
    nameserver: ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"],
    "fake-ip-filter": [
      "+.lan", "+.local", "+.msftconnecttest.com", "+.msftncsi.com",
      "localhost.ptlogin2.qq.com", "localhost.sec.qq.com",
      "+.stun.*.*", "+.stun.*.*.*",
      "+.pool.ntp.org", "time.*.com", "ntp.*.com",
      "+.xboxlive.com", "+.battlenet.com.cn",
      "rule-set:private-domain", "+.leoao-inc.com",
      "+.myqnapcloud.com", "+.myqnapcloud.cn"
    ],
    "nameserver-policy": nsPolicy
  };

  return config;
}
// SAFE_EOF_PADDING_DO_NOT_REMOVE_THIS_LINE_FOR_FFI_BUFFER_SAFETY
