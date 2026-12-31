// 适配 BettBox 自定义配置参数
// ⚠️ 必须位于文件前 2000 字符内：BettBox 仅检查 head.substring(0,2000) 是否含
//    'Compatible_With_Bettbox'（lib/models/common.dart isCompatibleWithBettbox），
//    否则策略组面板不显示 ruleOptionsEnable 开关菜单
const Compatible_With_Bettbox = { ruleOptionsEnable: true };

// ============================================================
// 🚀 clash.js — 工业级 Mihomo/Clash 路由与策略预处理脚本
// 
// 核心哲学（结合 https://clash.md/zh/guide/config/best-practice）：
// 1. 明确平台管理边界：
//    - TUN 模式完全由客户端控制：避免在 iOS/macOS Network Extension 或非提权
//      桌面端写死 enable: true 导致平台冲突、权限弹窗或界面开关失效。
//    - DNS 完全由客户端控制：保留客户端 UI 界面自设的 DNS 解析器与 Fake-IP 模式，
//      不强行洗掉用户的本地网络设定。
// 2. 聚焦脚本最擅长的核心价值：
//    - 节点智能治理：自动归一化国旗 Emoji、重命名同名节点彻底杜绝 Loop 策略组自环死锁、
//      过滤剩余流量/到期等硬垃圾、保留有效地区营销节点。
//    - 动态地区感知按需建组：自适应识别 10 大地区（港/日/台/新/美/韩/英/德/法/澳），
//      无节点不残留空组；纯本地区 url-test 测速，防跨国“低延迟叛逃”。
//    - 7 大核心业务场景组：AI、Google、YouTube、OneDrive、GitHub、Microsoft、Apple。
//    - 严格规避上游规则包含陷阱：YouTube 必须在 Google 之前、GitHub 必须在 Microsoft 之前。
//    - Apple 推送域名显式归入 Apple 组，不再单列专线组（收益有限，见 buildRules 注释）。
//    - clashmi 经典增强规则集：my_proxy（含 SideStore 续签保护）、my_direct 及大厂加速。
//    - 全链路国内加速：所有规则集（MRS）与图标统一通过 v4.gh-proxy.org 镜像加速。
//
// 2026-10 修订（全盘复核，逐项经 mihomo 1.19.29 实测确认）：
// 1. UT_BASE.tolerance 50 → 150：跨境延迟天然抖动 30~80ms，50ms 会让组内出口高频乒乓，
//    每次切换拆掉现有 TCP/TLS 会话并使出口 IP 跳变（触发风控、长连接断流）。
// 2. GROUP_BASE_OPTION.url http → https：明文 80 端口 204 易被透明缓存/DPI 干扰；
//    mihomo 在 unified-delay 二次请求失败时也会就 http 测速地址告警。
// 3. empty-fallback DIRECT → REJECT：境外场景组回退直连 = 流量裸奔撞 GFW
//    （该字段仅在成员被 filter/include-all 过滤为空时生效，见 groupbase.go）。
// 4. select 组改用 SELECT_BASE_OPTION（不再带 interval）：select 组一旦声明 interval，
//    内核会为它注册 CompatibleProvider + HealthCheck 定时器，每个成员被重复拨号。
//    实测（3 组 × 2 节点 × 3s）：带 interval = 24 次/8s，不带 = 仅 url-test 组的 6 次。
// 5. Apple Push 专线组已移除：fallback 版因 DIRECT 恒 alive 而等价于永久直连；改为 select 后
//    默认仍是 DIRECT，等于多了一个隐藏状态却无实际保障。现由 Apple 组统一承担。
// 6. GLOBAL 增加 default-selected=默认代理：select 缺省取成员列表首个，
//    原顺序首位是 hidden 的「国内直连」，切到全局模式会变成全局直连裸奔。
// 7. 新增 OPTIONS.OVERRIDE_PROXY_DNS：只补齐 dns.proxy-server-nameserver，
//    解决「节点域名解析失败 → Dial 超时」的大面积假超时，其余 DNS 仍尊重客户端。
// 8. 节点名与 mihomo 内置保留名（DIRECT/REJECT/PASS/COMPATIBLE/GLOBAL）冲突时自动改名，
//    否则内核直接报 proxy XXX is the duplicate name，整份配置加载失败。
// 9. 客户端未声明时补 unified-delay: true（实测 https 测速 2231ms → 308ms）：
//    https 测速的 TLS 握手会计入延迟（URLTest 的 start 在 DialContext 之前），
//    这正是「https 灵敏度差」的根因；unified-delay 用同连接第二条请求计时剥离握手，
//    兼得 https 的防劫持与 http 的低开销。
//
// 2026-12 修订：针对 Clash（Apple 版，clash.md 文档 Clash Core）适配：
// 依据 https://clash.md/zh/guide/config/best-practice 与配置参考字段表（iOS/macOS/tvOS 三列）：
// 1. TUN / DNS 开关由客户端管理（best-practice「不用写的：TUN 和控制器」）：
//    tun.enable / tun.stack / dns.enable 在 Clash 里属「受管理 / 有限制」——
//    tun.enable: false 关不掉隧道，tun.stack 自 1.0.16 起不生效，dns.enable: false 不会关闭 DNS。
//    因此 OPTIONS.OVERRIDE_TUN / OVERRIDE_DNS 保持 false，不写这些开关。
// 2. DNS 补丁不再依赖 dns.enable === true：
//    Clash 连接期间 DNS 恒开，配置里没有 dns.enable 不代表 DNS 关闭。
//    旧守卫会让 Clash app 下「节点域名解析器兜底」整体失效，并打出误导性告警。
// 3. 支持代理集合（proxy-providers / 节点来源）：
//    Clash「添加订阅链接」默认把节点放进代理集合，脚本阶段看不到节点名，
//    旧实现直接 throw「未找到任何可用代理节点」导致整份覆写失败。
//    现改用 include-all + filter 让内核分组（与 clashmi.yml / flclash.js 同一套做法）。
// 4. Clash 默认值对齐（仅在配置未声明时补齐，不覆盖已有值）：
//    ipv6: false（与 dns.ipv6 默认 false 一致，避免半残 IPv6）、tcp-concurrent: true（并发拨号）、
//    log-level: warning（日常降噪）、profile.store-selected / store-fake-ip（Clash 未填写默认 true）。
// 5. unified-delay 在 Clash 上缺省即为 true（文档：未填写时默认 true，写 false 会保留），
//    ENSURE_UNIFIED_DELAY 只是把它显式化，兼容其他客户端。
// ============================================================

// 运行时控制开关
const OPTIONS = {
  OVERRIDE_GROUPS: true,
  OVERRIDE_RULES: true,
  // 核心原则：默认由客户端界面控制底层网络，绝不在跨平台上越俎代庖
  // - false: 尊重客户端界面设置，保留客户端原生 tun / dns / sniffer（跨平台最佳实践）
  // - true: 强制使用脚本内置的高级底层参数（适合无 UI 的纯 CLI/网关环境）
  OVERRIDE_TUN: false,
  OVERRIDE_DNS: false,
  // 仅注入「节点服务器域名解析」相关字段（proxy-server-nameserver / default-nameserver），
  // 其余 dns 配置仍完全尊重客户端。网络波动导致的大面积"服务器超时"里，
  // 最常见的一条就是节点域名解析失败 → Dial 超时，而它与测速 URL 无关。
  OVERRIDE_PROXY_DNS: true,
  // 客户端未显式声明 unified-delay 时补 true：测速改为「同连接第二条请求计时」，
  // 把 TCP/TLS 握手从延迟里剥离。实测 https://www.gstatic.com/generate_204
  // 2231ms → 308ms（与 http:// 的 286ms 持平），且保留 HTTPS 的防劫持能力。
  // 客户端已声明该键时不动（尊重用户在 UI 里的选择）。
  ENSURE_UNIFIED_DELAY: true,
  // 顶层基线补齐开关（都只在配置未声明对应键时生效，设 false 则不补）：
  // - tcp-concurrent: true：多解析地址并发拨号（clash.md best-practice 模板推荐）
  // - ipv6: 默认补 false；若生效的 dns.ipv6 === true 则跟随补 true，
  //   避免「AAAA 能解析但 IPv6 拨号被禁」的半残态（IPv6-only 节点会拨不通）
  // - log-level: warning（日常降噪；排查时可改 info 或把该选项置 false）
  ENSURE_TCP_CONCURRENT: true,
  ENSURE_IPV6: true,
  ENSURE_LOG_LEVEL: "warning",
  OVERRIDE_SNIFFER: false,
  LOG_VERBOSE: true,
  // profile.store-selected（配置未声明时生效）：
  // Clash 文档：未填写时默认 true；best-practice 最小模板也写 store-selected: true。
  // 这里显式补齐以与其他客户端一致，避免「重启后手动选的节点丢失」。
  // 改成 false 可关闭持久化（代价：每次重载配置都回到各组默认出口）。
  STORE_SELECTED: true,
};

// 用户可调业务开关（BettBox 面板勾选联动）
const ruleOptionsEnable = {
  // === 地区与拓扑 ===
  手动选择: true,           // "手动选择"聚合组（引用各活跃地区组）
  生成地区自动选择组: true, // 各地区生成 url-test 子组（"XX-自动选择"）
  隐藏地区手动选择组: false, // true 时地区手动 select 组隐藏，仅留自动选择
  分流组添加所有节点: false, // true 时场景组直接引用全量节点而非策略组
  // === 节点过滤与安全 ===
  过滤非地区节点: true,      // 剔除无地区标识且命中营销噪音词的节点
  屏蔽国外QUIC: false,      // 拦截国外 QUIC 流量（UDP 443 非国内 REJECT）
  AdBlock: false,           // 广告拦截规则集
  // === 专线保障 ===
  // === 7 大指定核心场景组（组 + 规则 + 规则集联动） ===
  AI: true,                 // ChatGPT / Claude / Gemini，默认优先美国
  Google: true,             // 谷歌生态，默认优先美国
  YouTube: true,            // YouTube 独立组，默认走默认代理（防 Google 规则误截）
  OneDrive: true,           // 微软网盘，国外走组（默认代理），国内段直连
  GitHub: true,             // GitHub 独立组，默认走默认代理（防 Microsoft 规则误截直连）
  Microsoft: true,          // 微软服务，默认国内直连
  Apple: true,              // 苹果生态，默认国内直连
};

// 图标资源库（通过 gh-proxy 镜像加速，国内高可靠直连）
const ICON_BASE = "https://v4.gh-proxy.org/https://raw.githubusercontent.com/cgoder/clash_rules/main/icons";
const ICON_QURE_BASE = "https://v4.gh-proxy.org/https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/Color";

const ICON = {
  Proxy: `${ICON_BASE}/Rocket.png`,
  Manual: `${ICON_BASE}/Rocket.png`,
  China: `${ICON_BASE}/China.png`,
  Other: `${ICON_BASE}/OT.png`,
  MATCH: `${ICON_BASE}/MATCH.png`,
  // 地区图标
  HK: `${ICON_BASE}/HK.png`,
  JP: `${ICON_BASE}/JP.png`,
  TW: `${ICON_BASE}/TW.png`,
  SG: `${ICON_BASE}/SG.png`,
  US: `${ICON_BASE}/US.png`,
  KR: `${ICON_QURE_BASE}/Korea.png`,
  UK: `${ICON_QURE_BASE}/United_Kingdom.png`,
  DE: `${ICON_QURE_BASE}/Germany.png`,
  FR: `${ICON_QURE_BASE}/France.png`,
  AU: `${ICON_QURE_BASE}/Australia.png`,
  // 7 大指定场景组图标
  AI: `${ICON_BASE}/ChatGPT.png`,
  Google: `${ICON_BASE}/Google.png`,
  YouTube: `${ICON_BASE}/YouTube.png`,
  OneDrive: `${ICON_BASE}/OneDrive.png`,
  GitHub: `${ICON_BASE}/GitHub.png`,
  Microsoft: `${ICON_BASE}/Microsoft.png`,
  Apple: `${ICON_BASE}/Apple.png`,
};

// 硬噪音节点：机场提示/剩余流量/到期节点，无论有无地区必丢（Anchor_PR filter 标准）
const INVALID_PROXY_RE = /剩余流量|距离下次重置|套餐到期|去除.*线路|跳转域名|请勿连接/;

// 软噪音关键词：仅在“无任何地区标识”时才过滤（带地区标识的有效节点永不丢）
const EXCLUDE_KEYWORD_RE = /群|返利|循环|官网|客服|网站|网址|获取|订阅|流量|到期|机场|下次|版本|官址|备用|过期|已用|联系|邮箱|工单|贩卖|通知|倒卖|防止|国内|地址|频道|电报|无法|说明|使用|提示|访问|支持|教程|关注|更新|作者|加入|超时|收藏|优惠|福利|邀请|好友|失联|选择|剩余|公益|发布|DIZTNA|通路|登录|禁止|定时|渠道|牢记|永久|余额|阁下|本站|刷新|导航|建议|重置|以下|⚠️|@|t\.me\/\+|\bexpire\b|\bhttps?:\/\/|\.com|\btraffic\b/iu;

// 10 大地区识别正则（环视写法，兼容前后数字、汉字或字母紧贴）
// ⚠️ 国家码不要用 `X?` 这种「可选尾字母」写法：
//    - `KOR?` 实际表示「K + O + 可选 R」，永远匹配不到韩国的 IATA/ISO 码 `KR`；
//    - `FRA?` 会同时吃掉法兰克福机场码 `FRA`，让德国节点被误判为法国。
//    因此一律显式列出 `KR|KOR`、`FR`（法国不含 FRA）、`DE|DEU|GER`。
// 另补齐订阅里高频出现的机场三字码，避免 `LAX01`/`NRT01`/`ICN01` 这类节点掉进「其他节点」。
const REGION_DEFINITIONS = [
  { name: "香港", code: "HK", flag: "🇭🇰", icon: ICON.HK, re: /(香港|🇭🇰|(?<![A-Za-z])(?:HK|HKG)(?![A-Za-z])|hong\s*kong)/i },
  { name: "日本", code: "JP", flag: "🇯🇵", icon: ICON.JP, re: /(日本|东京|大阪|京都|🇯🇵|(?<![A-Za-z])(?:JP|JPN|NRT|HND|KIX|NGO)(?![A-Za-z])|japan)/i },
  { name: "台湾", code: "TW", flag: "🇹🇼", icon: ICON.TW, re: /(台湾|台灣|台北|高雄|🇹🇼|(?<![A-Za-z])(?:TW|TWN|TPE|KHH)(?![A-Za-z])|taiwan)/i },
  { name: "新加坡", code: "SG", flag: "🇸🇬", icon: ICON.SG, re: /(新加坡|狮城|🇸🇬|(?<![A-Za-z])(?:SG|SGP|SIN)(?![A-Za-z])|singapore)/i },
  { name: "美国", code: "US", flag: "🇺🇸", icon: ICON.US, re: /(美国|美國|纽约|洛杉矶|旧金山|芝加哥|西雅图|硅谷|波士顿|华盛顿|🇺🇸|(?<![A-Za-z])(?:US|USA|LAX|SJC|SFO|SEA|JFK|ORD|IAD|ATL|DFW)(?![A-Za-z])|america|united\s*states)/i },
  { name: "韩国", code: "KR", flag: "🇰🇷", icon: ICON.KR, re: /(韩国|韓國|首尔|仁川|🇰🇷|(?<![A-Za-z])(?:KR|KOR|ICN|GMP)(?![A-Za-z])|korea|seoul)/i },
  { name: "英国", code: "UK", flag: "🇬🇧", icon: ICON.UK, re: /(英国|英國|伦敦|曼彻斯特|🇬🇧|(?<![A-Za-z])(?:UK|GB|GBR|LHR|LGW|MAN)(?![A-Za-z])|britain|united\s*kingdom)/i },
  { name: "德国", code: "DE", flag: "🇩🇪", icon: ICON.DE, re: /(德国|德國|法兰克福|柏林|慕尼黑|🇩🇪|(?<![A-Za-z])(?:DE|DEU|GER|FRA|MUC|BER)(?![A-Za-z])|germany|deutschland)/i },
  // 法国不含 FRA：订阅里的 FRA-01 基本都是法兰克福，留在德国正则里
  { name: "法国", code: "FR", flag: "🇫🇷", icon: ICON.FR, re: /(法国|法國|巴黎|🇫🇷|(?<![A-Za-z])FR(?![A-Za-z])|france)/i },
  { name: "澳大利亚", code: "AU", flag: "🇦🇺", icon: ICON.AU, re: /(澳大利亚|澳大利亞|澳洲|悉尼|墨尔本|🇦🇺|(?<![A-Za-z])(?:AU|AUS|SYD|MEL|BNE)(?![A-Za-z])|australia)/i },
];

// Emoji 国旗匹配正则
const FLAG_RE = /[\u{1F1E6}-\u{1F1FF}]{2}/u;

// 地区分类缓存：提升大批量节点正则匹配性能
const regionMatchCache = new Map();
// 全部命中（一个节点可能同时命中多个地区：`🇺🇸 香港 01`、`FRA 法兰克福`）
function classifyNodeAll(name) {
  const cached = regionMatchCache.get(name);
  if (cached) return cached;
  const matched = [];
  for (const reg of REGION_DEFINITIONS) {
    if (reg.re.test(name)) matched.push(reg.name);
  }
  regionMatchCache.set(name, matched);
  return matched;
}

// 单一归属判定：一个节点只能进一个地区组。
// 此前 `classifyNode` 返回全部命中，多命中节点会被同时塞进多个地区组
// （`🇺🇸 香港 01` → 香港组 + 美国组，`FRA 法兰克福` → 德国组 + 法国组），
// 每个组各自拨号测速，且用户在同一节点上看到两个互相矛盾的地区入口。
// 优先级：名称首位的国旗 > 无歧义的国家码（ISO/IATA）> 定义顺序。
// 与「是否带地区标识」解耦：识别不出的国家（土耳其/巴西）仍算有标识，
// 只是不会进入 10 大地区组，而是落到「其他节点」。
function classifyNode(name) {
  const all = classifyNodeAll(name);
  if (all.length === 0) return [];

  // 1) 国旗优先：取名称里第一个国旗，它能命中哪个地区就以哪个为准
  const flags = [...String(name).matchAll(new RegExp(FLAG_RE.source, "gu"))].map(m => m[0]);
  for (const flag of flags) {
    const hit = REGION_DEFINITIONS.find(r => r.flag === flag && all.includes(r.name));
    if (hit) return [hit.name];
  }

  // 2) 国家码优先（ASCII 字母码几乎不会误判，中文里的城市别名容易重叠）
  const asciiHit = name.match(/(?<![A-Za-z])[A-Za-z]{2,3}(?![A-Za-z])/g) || [];
  for (const token of asciiHit) {
    for (const reg of REGION_DEFINITIONS) {
      if (!all.includes(reg.name)) continue;
      if (!reg.re.test(token)) continue;
      // 该 token 只能被这一个地区命中时，视为无歧义的强信号
      const owners = REGION_DEFINITIONS.filter(r => r.re.test(token)).map(r => r.name);
      if (owners.length === 1) return [reg.name];
    }
  }

  // 3) 兜底：按定义顺序取第一个命中（中文城市名遵循 REGION_DEFINITIONS 的先后）
  return [all[0]];
}

// 「是否带地区标识」：国旗 / 国家码 / 中文地名都算，不再局限于 10 大地区。
// 这决定了 土耳其/巴西/印度 这类节点不会被营销词误杀（它们进不了 10 大地区组，
// 但应进「其他节点」组）。
// ⚠️ 不能只判断国旗和 ASCII 码：订阅里大量节点是纯中文名（`香港 01`、`土耳其 伊斯坦布尔`），
// 漏判会让「过滤非地区节点」把它们当成营销节点丢掉。
const CN_REGION_HINTS = [
  "香港", "台湾", "台灣", "澳门", "澳門", "日本", "东京", "大阪", "韩国", "韓國", "首尔",
  "新加坡", "狮城", "美国", "美國", "加拿大", "英国", "英國", "伦敦", "法国", "法國", "巴黎",
  "德国", "德國", "法兰克福", "荷兰", "荷蘭", "俄罗斯", "俄羅斯", "意大利", "西班牙", "瑞士",
  "瑞典", "挪威", "芬兰", "芬蘭", "波兰", "波蘭", "土耳其", "巴西", "阿根廷", "墨西哥", "智利",
  "印度", "印尼", "印度尼西亚", "越南", "泰国", "泰國", "马来西亚", "馬來西亞", "菲律宾",
  "菲律賓", "澳大利亚", "澳洲", "新西兰", "紐西蘭", "迪拜", "阿联酋", "以色列", "南非", "埃及",
  "乌克兰", "烏克蘭", "爱尔兰", "奥地利", "比利时", "丹麦", "捷克", "匈牙利", "罗马尼亚",
];
function hasAnyRegionMarker(name) {
  const s = String(name);
  if (FLAG_RE.test(s)) return true;
  // 独立成词的 2~3 位 ASCII 国家码/机场码：TR、BR、IN、`TR01`、`HK-01`
  // ⚠️ 不能匹配「数字+字母」的量词写法：`剩余流量 100GB` 里的 GB 是单位不是英国
  if (/(?<![A-Za-z0-9])[A-Z]{2,3}(?![A-Za-z])/.test(s) && !/\d[A-Z]{2,3}(?![A-Za-z])/.test(s)) return true;
  if (/(?<![A-Za-z0-9])[A-Z]{2,3}(?=[-\d])/.test(s)) return true;
  return CN_REGION_HINTS.some(hint => s.includes(hint));
}

// 节点名称归一化：补齐地区国旗、清洗连续多余空格
function normalizeProxyName(proxy) {
  const name = proxy.name;
  const existingFlag = name.match(FLAG_RE)?.[0];
  const cleanName = (existingFlag ? name.replace(existingFlag, "") : name).replace(/\s+/g, " ").trim();
  const matchedRegions = classifyNode(name);
  const targetFlag = existingFlag || REGION_DEFINITIONS.find(r => matchedRegions.includes(r.name))?.flag;
  // cleanName 可能为空（节点名只有国旗，如 `🇭🇰`）：此时不要拼出 `"🇭🇰 "` 这种带尾空格的畸形名
  const normalized = !cleanName ? (targetFlag || "") : (targetFlag ? `${targetFlag} ${cleanName}` : cleanName);
  return normalized === name ? proxy : { ...proxy, name: normalized };
}

// 直连节点仅使用 IPv4 网络栈
// ⚠️ 定义位置必须在 RESERVED_GROUP_NAMES 之前：该名字会被并入保留名集合，
// 否则订阅里出现同名节点时内核直接报 duplicate name（1.19.29 实测）。
const DIRECT_PROXIES = [
  { name: "DIRECT | 仅IPv4", type: "direct", "ip-version": "ipv4" },
];

// 保留策略组名称清单（防 Loop detected 自环）
const RESERVED_GROUP_NAMES = new Set([
  "GLOBAL", "默认代理", "手动选择", "国内直连", "漏网之鱼", "兜底自动选择", "其他节点",
  ...REGION_DEFINITIONS.map(r => r.name),
  ...REGION_DEFINITIONS.map(r => `${r.name}-自动选择`),
  "AI", "Google", "YouTube", "OneDrive", "GitHub", "Microsoft", "Apple",
  "DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE",
  // 脚本注入的直连代理名同样要保留，否则与订阅节点撞名 → duplicate name 加载失败
  ...DIRECT_PROXIES.map(p => p.name),
]);

// mihomo 内置保留名：这些名字在内核里已存在，节点同名会直接 `proxy XXX is the duplicate name`
// 导致整份配置加载失败（已用 mihomo 1.19.29 实测 DIRECT / REJECT 两种都会报错）
const BUILTIN_RESERVED_NAMES = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"]);

// 节点重命名防自环：节点名称不得与策略组同名，否则 Mihomo 将节点当作组引用引发自环崩溃
// 幂等：已经带 `节点` 后缀的名字不再重复追加（避免二次执行变成 `...节点节点`）
const RENAME_SUFFIX = "节点";
function renameIfCollidesWithGroup(name) {
  if (!RESERVED_GROUP_NAMES.has(name) && !BUILTIN_RESERVED_NAMES.has(name)) return name;
  if (name.endsWith(RENAME_SUFFIX)) return name;
  return `${name}${RENAME_SUFFIX}`;
}

// 策略组通用基础配置
// - url 用 HTTPS：80 端口明文 204 易被运营商透明缓存/DPI 干扰造成误判；
//   且 mihomo 的 unified-delay 二次请求在 http 下不可靠 —— 部分机场劫持测速地址、
//   不兼容 HEAD 二次请求，内核对 http 测速地址有专门告警
//   （adapter/adapter_entry.go：仅 unified-delay 开启时打印）。
// - lazy: true：仅在「距上次 touch 超过 interval」时跳过一轮，几乎不牺牲新鲜度，
//   却能避免长时间无人使用时仍常驻拨号（mihomo component/provider/healthcheck.go process 分支）。
// - empty-fallback: REJECT：该字段仅在成员列表被 filter/include-all 过滤成空时生效
//   （adapter/outboundgroup/groupbase.go GetProxies → len(proxies)==0）。
//   填 DIRECT 会让「本应走代理的境外流量」在组内无节点时静默直连撞 GFW，因此一律 REJECT。
const GROUP_BASE_OPTION = {
  interval: 300,
  // 实测（2026-10-22）：美国 A–E 入口 TLS 握手本身需 900–1500ms，抖动尖峰 2152ms，
  // 且校园网对国际 443 存在选择性 SYN 丢弃（icmp 通 / tcp 不通）。
  // 5000ms 下「半数节点握手已超时、其余节点待测」会把整轮拖成 all proxies timeout。
  timeout: 8000,
  url: "https://www.gstatic.com/generate_204",
  // 不设 expected-status（内核缺省 "*" = 任意状态码都算通）。
  // 若设为 "204" 可以识别「机场劫持测速地址」，但也会把返回 200 的劫持型机场全部判死，
  // 与「减少误判超时」的目标冲突，故保持默认。
  lazy: true,
  "max-failed-times": 3,
  "empty-fallback": "REJECT",
};

// select 组专用基础参数：select 组不参与自动测速，但一旦带 url/interval，
// mihomo 会为它注册 CompatibleProvider + HealthCheck 定时器
// （adapter/outboundgroup/parser.go：type != select/relay 才补 interval 缺省值，
//  但 url 非空时无条件 NewHealthCheck；interval 为 0 时该 provider 不会周期性 check），
// 每个成员都会被独立拨号探测一遍 —— 修订前 35 个组、每轮约 164 次探测就是这么来的。
// 实测对照（3 组 × 2 节点 × 3s）：带 interval = 24 次 / 8s；仅 url 无 interval = 6 次（只来自 url-test 组）。
// 因此 select 组只保留「面板手动测速」用的 url，不声明 interval。
const SELECT_BASE_OPTION = {
  url: GROUP_BASE_OPTION.url,
  timeout: GROUP_BASE_OPTION.timeout,
  // 与静态 YAML（clashmi.yml）保持同一套兜底语义：
  // select 组虽然不自动测速，但一旦成员被 include-all/filter 过滤为空，
  // 仍会走 empty-fallback，必须与地区 url-test 组同口径，避免静默直连。
  "empty-fallback": GROUP_BASE_OPTION["empty-fallback"],
};

// 地区 url-test 基础参数：纯本地区节点测速，宁断不叛逃
// tolerance 150：公网跨境延迟的天然抖动常达 30~80ms，50ms 会让组内出口高频乒乓，
// 每次切换都会拆掉现有 TCP/TLS 会话并让出口 IP 跳变（触发风控）。150ms 覆盖正常抖动。
const UT_BASE = {
  type: "url-test",
  tolerance: 150,
  ...GROUP_BASE_OPTION,
  hidden: true,
  "exclude-type": "DIRECT",
};

// 全局兜底故障转移组
const FALLBACK_GROUP_NAME = "兜底自动选择";
const FALLBACK_BASE = {
  type: "fallback",
  ...GROUP_BASE_OPTION,
  hidden: true,
  // 与 clashmi.yml 的 include-all 对齐：排除 direct 类型代理，
  // 否则 DIRECT | 仅IPv4 会参与拨号且可能被选中（direct 恒 alive）
  "exclude-type": "DIRECT",
};

// MetaCubeX MRS 规则集辅助生成器
const M = (file, behavior = "domain") => ({
  type: "http",
  interval: 86400,
  behavior,
  format: "mrs",
  url: `https://v4.gh-proxy.org/https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/${file}.mrs`,
});
const MI = (file) => ({
  type: "http",
  interval: 86400,
  behavior: "ipcidr",
  format: "mrs",
  url: `https://v4.gh-proxy.org/https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/${file}.mrs`,
});
const MIG = (file) => ({
  type: "http",
  interval: 86400,
  behavior: "ipcidr",
  format: "mrs",
  url: `https://v4.gh-proxy.org/https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo-lite/geoip/${file}.mrs`,
});

// 7 大核心场景服务定义（数据驱动，组 + 规则 + 规则集内聚）
// ⚠️ 规则顺序至关重要：
// 1. YouTube 必须在 Google 之前：geosite/google 包含 include:youtube，倒置会导致 YouTube 强制走美国
// 2. GitHub 必须在 Microsoft 之前：geosite/microsoft 包含 include:github，倒置会导致 GitHub 误走国内直连
const SERVICE_CONFIGS = [
  {
    sw: "AI",
    // AI 组是本配置里唯一要求「严谨」的业务，特殊处理：
    // 1. type: fallback —— 只在当前出口不可用时才切换，不追延迟最低。
    //    url-test 会为「更快 60ms」把长对话切走，而 Gemini 的流式响应
    //    （SSE）断连即整段失败，且对出口 IP 跳变敏感，故稳定优先于延迟。
    // 2. 默认成员直指「美国-自动选择」，避免 select 跳一层后再落到默认首个成员。
    // 3. 规则用 MetaCubeX 官方 AI 聚合分类 category-ai-chat-!cn（204 条域名），
    //    覆盖 OpenAI/Claude/Gemini 之外还有 Copilot、Cursor、Perplexity、
    //    Groq、Mistral、HuggingFace、Grok 等，避免它们漏到默认代理走港区 IP。
    group: { name: "AI", icon: ICON.AI, def: "us", type: "fallback" },
    rules: [
      "RULE-SET,ai_domain,AI",
    ],
    providers: {
      ai_domain: M("category-ai-chat-!cn"),
    },
  },
  {
    sw: "YouTube",
    group: { name: "YouTube", icon: ICON.YouTube, def: "default" },
    rules: [
      "RULE-SET,youtube_domain,YouTube",
    ],
    providers: {
      youtube_domain: M("youtube"),
    },
  },
  {
    sw: "Google",
    group: { name: "Google", icon: ICON.Google, def: "us" },
    rules: [
      "RULE-SET,google_domain,Google",
      "RULE-SET,google_ip,Google,no-resolve",
    ],
    providers: {
      google_domain: M("google"),
      google_ip: MI("google"),
    },
  },
  {
    sw: "OneDrive",
    group: { name: "OneDrive", icon: ICON.OneDrive, def: "default" },
    rules: [
      "RULE-SET,onedrive_domain,OneDrive",
    ],
    providers: {
      onedrive_domain: M("onedrive"),
    },
  },
  {
    sw: "GitHub",
    group: { name: "GitHub", icon: ICON.GitHub, def: "default" },
    rules: [
      "RULE-SET,github_domain,GitHub",
    ],
    providers: {
      github_domain: M("github"),
    },
  },
  {
    sw: "Microsoft",
    group: { name: "Microsoft", icon: ICON.Microsoft, def: "国内直连" },
    rules: [
      "RULE-SET,microsoft_domain,Microsoft",
    ],
    providers: {
      microsoft_domain: M("microsoft"),
    },
  },
  {
    sw: "Apple",
    group: { name: "Apple", icon: ICON.Apple, def: "国内直连" },
    rules: [
      "RULE-SET,apple_domain,Apple",
      "RULE-SET,apple_ip,Apple,no-resolve",
    ],
    providers: {
      apple_domain: M("apple"),
      apple_ip: MIG("apple"),
    },
  },
];

// clashmi 核心规则集底座（国内高可用镜像）
const BASE_RULE_PROVIDERS = {
  // 局域网与私网
  private_domain: M("private"),
  private_ip: MI("private"),
  ntp_domain: M("category-ntp"),
  // 自定义本地/远程规则（clashmi 核心特色：my_proxy 含 SideStore 离线续签端点）
  my_proxy: {
    type: "http",
    interval: 86400,
    behavior: "classical",
    format: "text",
    url: "https://v4.gh-proxy.org/https://raw.githubusercontent.com/cgoder/clash_rules/main/rules/my_proxy.list",
  },
  my_direct: {
    type: "http",
    interval: 86400,
    behavior: "classical",
    format: "text",
    url: "https://v4.gh-proxy.org/https://raw.githubusercontent.com/cgoder/clash_rules/main/rules/my_direct.list",
  },
  // 国内直连加速（游戏/网盘/显卡驱动/大厂分流）
  games_cn: M("category-games@cn"),
  epicgames: M("epicgames"),
  nvidia_cn: M("nvidia@cn"),
  apple_cn: M("apple@cn"),
  microsoft_cn: M("microsoft@cn"),
  ResourceSite: {
    type: "http",
    interval: 86400,
    behavior: "classical",
    format: "text",
    url: "https://v4.gh-proxy.org/https://raw.githubusercontent.com/eulac-dev/Proxy/refs/heads/main/Shadowrocket/Rules/ResourceSite.list",
  },
  PanVod: {
    type: "http",
    interval: 86400,
    behavior: "classical",
    format: "text",
    url: "https://v4.gh-proxy.org/https://raw.githubusercontent.com/eulac-dev/Proxy/refs/heads/main/Shadowrocket/Rules/PanVod.list",
  },
  add_direct_domain: {
    type: "http",
    interval: 86400,
    behavior: "domain",
    format: "mrs",
    url: "https://v4.gh-proxy.org/https://raw.githubusercontent.com/Seven1echo/Yaml/refs/heads/main/rules/Seven1_Direct_Domain.mrs",
  },
  cn_domain: M("cn"),
  cn_ip: MI("cn"),
  geolocation_not_cn: M("geolocation-!cn"),
  gfw: M("gfw"),
  fakeip_filter: {
    type: "http",
    interval: 86400,
    behavior: "domain",
    format: "mrs",
    url: "https://v4.gh-proxy.org/https://raw.githubusercontent.com/wwqgtxx/clash-rules/release/fakeip-filter.mrs",
  },
  adblock: {
    type: "http",
    interval: 86400,
    behavior: "domain",
    format: "mrs",
    url: "https://v4.gh-proxy.org/https://raw.githubusercontent.com/217heidai/adblockfilters/main/rules/adblockmihomolite.mrs",
  },
};

// ===== 代理集合（proxy-providers）模式的 filter 正则 =====
// Clash 等客户端把订阅节点放在「节点来源 / 代理集合」里，节点名在脚本阶段不可见，
// 只能把筛选交给内核：include-all + filter / exclude-filter。
// 正则口径与 scripts/gen_clashmi.mjs 生成的静态 YAML filter 保持一致：
//   首位非他国国旗的负向先行断言近似 classifyNode 的「国旗优先」，再叠加本地区全部别名。
// 实测 mihomo 1.19.29 的组 filter 引擎支持前后瞻（lookahead / lookbehind），
// 因此无歧义国家码的 (?<![A-Za-z]) 写法可沿用。
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function buildRegionFilter(reg) {
  const foreign = REGION_DEFINITIONS.filter(r => r.code !== reg.code).map(r => escapeRe(r.flag)).join("|");
  return `^(?i)(?!(?:${foreign}))(?=.*${reg.re.source}).*$`;
}
// 其他节点：没有任何 10 大地区标识的节点（DIRECT 类型由组的 exclude-type: DIRECT 另行排除）
const OTHER_NODE_FILTER = `^(?i)(?!.*(?:${REGION_DEFINITIONS.map(d => d.re.source).join("|")})).*$`;
// 硬噪音（剩余流量 / 套餐到期 等）必须在内核侧也挡掉，
// 否则它们会按名称里的地区词混进地区组。软噪音不在此层排除：
// 带国旗/地区标识的有效节点（如「🇹🇷 土耳其 官网」）不能被营销词误杀（P0-3）。
const PROVIDER_EXCLUDE_HARD_NOISE = INVALID_PROXY_RE.source;

// 构建策略组
function buildProxyGroups(allProxyNames, log = () => {}, options = {}) {
  const providerMode = !!options.providerMode;
  const genAuto = ruleOptionsEnable["生成地区自动选择组"];
  const hideManual = ruleOptionsEnable["隐藏地区手动选择组"];
  const addAllNodes = ruleOptionsEnable["分流组添加所有节点"];

  // 1. 节点地区分类聚合（代理集合模式下节点名不可见，此步为空）
  const byRegion = new Map();
  const otherNodes = [];
  const existingAutoNames = [];

  for (const n of allProxyNames) {
    const regions = classifyNode(n);
    for (const r of regions) {
      if (!byRegion.has(r)) byRegion.set(r, []);
      byRegion.get(r).push(n);
    }
    if (regions.length === 0) otherNodes.push(n);
  }

  // 2. 构建地区组
  const groups = [];
  const activeRegionNames = [];
  for (const reg of REGION_DEFINITIONS) {
    if (providerMode) {
      // 代理集合模式：10 个地区组恒定生成（与 clashmi.yml 一致），由内核按 filter 归组。
      // 空地区由 empty-fallback: REJECT 兜住，不会静默直连；真配到节点后自动接住。
      const autoName = `${reg.name}-自动选择`;
      const filter = buildRegionFilter(reg);
      const selectProxies = [];
      if (genAuto) {
        groups.push({
          name: autoName,
          ...UT_BASE,
          "include-all": true,
          filter,
          "exclude-filter": PROVIDER_EXCLUDE_HARD_NOISE,
          icon: reg.icon,
        });
        selectProxies.push(autoName);
        existingAutoNames.push(autoName);
      }
      selectProxies.push(FALLBACK_GROUP_NAME);
      groups.push({
        name: reg.name,
        type: "select",
        ...SELECT_BASE_OPTION,
        proxies: selectProxies,
        "include-all": true,
        filter,
        "exclude-filter": PROVIDER_EXCLUDE_HARD_NOISE,
        icon: reg.icon,
        "exclude-type": "DIRECT",
        ...(hideManual ? { hidden: true } : {}),
      });
      activeRegionNames.push(reg.name);
      continue;
    }
    const nodes = byRegion.get(reg.name) || [];
    if (nodes.length === 0) continue;
    const autoName = `${reg.name}-自动选择`;
    const selectProxies = [];
    if (genAuto) {
      groups.push({
        name: autoName,
        ...UT_BASE,
        proxies: [...nodes],
        icon: reg.icon,
      });
      selectProxies.push(autoName);
      existingAutoNames.push(autoName);
    }
    selectProxies.push(...nodes, FALLBACK_GROUP_NAME);
    groups.push({
      name: reg.name,
      type: "select",
      ...SELECT_BASE_OPTION,
      proxies: selectProxies,
      icon: reg.icon,
      "exclude-type": "DIRECT",
      ...(hideManual ? { hidden: true } : {}),
    });
    activeRegionNames.push(reg.name);
  }

  // 3. 其他节点组（捕获 10 大区之外的有效小众节点）
  // 恒定生成（即使为空）：clashmi.yml 是静态 YAML，无法预判订阅里是否有非地区节点，
  // 若此处按需生成、那边恒定生成，两份配置的组名集合就会漂移。
  // 空组由 SELECT_BASE_OPTION 的 empty-fallback: REJECT 兜住，不会静默直连。
  groups.push({
    name: "其他节点",
    type: "select",
    ...SELECT_BASE_OPTION,
    ...(providerMode
      ? { "include-all": true, filter: OTHER_NODE_FILTER, "exclude-filter": PROVIDER_EXCLUDE_HARD_NOISE }
      : { proxies: otherNodes }),
    icon: ICON.Other,
    "exclude-type": "DIRECT",
  });
  activeRegionNames.push("其他节点");

  // 4. 核心系统聚合组
  // ⚠️ 代理集合模式（providerMode）：10 个地区组恒存在，但「哪个地区真有节点」内核才知道。
  //    select 组未指定 default-selected 时取 proxies[0]，若排首位的是空地区组：
  //    XX-自动选择（include-all+filter 未命中）→ empty-fallback: REJECT，实测 mihomo 1.19.29
  //    会把 REJECT 当合法出口，导致默认链路 漏网之鱼 → 默认代理 → 空地区 → REJECT 全黑。
  //    所以 provider 模式把「兜底自动选择」排第一（它扫全部节点，不会因缺某个地区而空）。
  //    显式模式（地区组按需生成）保持不变：activeRegionNames 里每个地区都有节点。
  const defaultOrder = providerMode ? [FALLBACK_GROUP_NAME, ...activeRegionNames] : [...activeRegionNames, FALLBACK_GROUP_NAME];
  const manualProxies = ruleOptionsEnable["手动选择"] ? [...activeRegionNames] : [];
  groups.unshift({
    name: "默认代理",
    type: "select",
    ...SELECT_BASE_OPTION,
    proxies: defaultOrder,
    icon: ICON.Proxy,
  });
  groups.unshift({
    name: "手动选择",
    type: "select",
    ...SELECT_BASE_OPTION,
    // 与「默认代理」对齐：地区组全部失效时仍要有出口。
    // 此前只有地区组，地区组集体失败时该组无可用成员。
    proxies: manualProxies.length
      ? (providerMode ? [FALLBACK_GROUP_NAME, ...manualProxies] : [...manualProxies, FALLBACK_GROUP_NAME])
      : ["国内直连"],
    icon: ICON.Manual,
  });
  groups.unshift({
    name: "国内直连",
    type: "select",
    ...SELECT_BASE_OPTION,
    proxies: DIRECT_PROXIES.map(p => p.name),
    icon: ICON.China,
    hidden: true,
  });

  // 6. 7 大指定场景组（数据驱动挂载）
  // P0-1：`分流组添加所有节点` 时成员是「裸节点名」，而 default-selected 是组名，
  // 两者一旦不匹配，mihomo 会静默回落到 proxies[0]（selector.go selectedProxy），
  // Microsoft/Apple 会从「国内直连」变成走第一个境外节点，AI 也不再优先美国。
  // 因此组引用与节点始终并存：组引用负责语义默认值，裸节点负责用户直选。
  const usName = activeRegionNames.includes("美国") ? "美国" : null;
  // usDefault：场景组的「美国优先」默认值。
  // 代理集合模式下 美国 组恒存在但可能为空（无美国节点时 美国-自动选择 = [REJECT]，
  // 而 fallback 组又把 REJECT 视为 alive，因此把 美国-自动选择 放首位会永久卡在 REJECT）。
  // 所以 provider 模式的 us 默认值退回 null → 场景组默认走「默认代理」（其首位是兜底自动选择）。
  const usDefault = providerMode ? null : usName;
  if (providerMode) {
    log("ℹ️ 代理集合模式：默认出口改指「默认代理/兜底自动选择」，AI 及场景组默认跟「默认代理」，避免指向空地区组后落到 REJECT。如需固定美国，在「AI」/「Google」等场景组或「默认代理」里手动选「美国」。");
  }
  // 场景组成员按「该业务默认是否直连」分两类：
  //   代理型（AI / Google / YouTube / OneDrive / GitHub）：只给代理类出口。
  //     此前一律附带「国内直连」，等于给境外业务开了一个一键裸连按钮，
  //     误选即让 OpenAI / Google 流量直连撞墙。直连需求由 Microsoft / Apple 组承担。
  //   直连型（Microsoft / Apple）：保留「国内直连」作为默认，同时给出代理回退。
  const proxySvcList = ["默认代理", "手动选择", ...(usName ? [usName] : []), FALLBACK_GROUP_NAME];
  const directSvcList = ["国内直连", "默认代理", "手动选择", ...(usName ? [usName] : []), FALLBACK_GROUP_NAME];

  const services = [];
  const serviceRules = [];
  const serviceProviders = {};

  // 美国区内自动测速组名：AI 这类要求"稳定"的组直接指向它，
  // 省掉「AI → 美国(select) → 美国-自动选择」中间那层可能被误点改掉的 select。
  const usAutoName = usName ? `${usName}-自动选择` : null;

  for (const svc of SERVICE_CONFIGS) {
    if (!ruleOptionsEnable[svc.sw]) continue;
    const g = svc.group;
    const isFallback = g.type === "fallback";
    let def = g.def === "us" ? usDefault : (g.def === "default" ? "默认代理" : g.def);
    // usName 缺失（订阅里没有美国节点）时，AI/Google 回落到默认代理而不是随便取首个成员
    if (g.def === "us" && !def) {
      def = "默认代理";
      // provider 模式已在上方统一提示，不逐组刷警告
      if (!providerMode) log(`⚠️ 订阅中没有美国节点：「${g.name}」组已降级到「默认代理」。AI 类服务对出口地区敏感，请检查订阅。`);
    }
    // 默认走「国内直连」的组才有直连成员
    const baseProxies = g.def === "国内直连" ? directSvcList : proxySvcList;
    // fallback 组的成员顺序即故障转移顺序：把最可靠的放最前。
    // provider 模式：美国是否存在未知，不能把 美国-自动选择 放首位（空地区 → REJECT，
    // 而 mihomo 把 REJECT 视为 alive，fallback 会卡在 REJECT 不降级 —— 1.19.29 实测）。
    // 改用 select 型 AI：静态默认「默认代理」（首位是兜底自动选择，永不空），
    // 成员保留「美国」（select 组），用户可手动钉死美国（默认代理选美国时 AI 也随之）。
    let proxies = isFallback
      ? (providerMode
        ? [...baseProxies]
        : [usAutoName || usName || FALLBACK_GROUP_NAME, usName, FALLBACK_GROUP_NAME].filter(Boolean))
      : [...baseProxies];
    proxies = [...new Set(proxies)];
    // 代理集合模式下节点名不可见：用 include-all 等价实现「所有节点可选」，
    // 并用 exclude-type: DIRECT 避开注入的直连代理（否则 DIRECT 恒 alive 会被选走），
    // exclude-filter 同步挡掉硬噪音节点（与地区组/兜底组同一口径）。
    const providerAll = addAllNodes && providerMode
      ? { "include-all": true, "exclude-type": "DIRECT", "exclude-filter": PROVIDER_EXCLUDE_HARD_NOISE }
      : null;
    if (addAllNodes && !providerMode) proxies = [...new Set([...proxies, ...allProxyNames])];
    // 兜底断言：default-selected 必须是真实成员
    if (def && !proxies.includes(def)) def = proxies[0];
    const asFallback = isFallback && !providerMode;
    services.push({
      name: g.name,
      ...(asFallback
        // fallback：沿用统一基线，但默认出口由成员顺序决定，不用 default-selected
        ? { ...FALLBACK_BASE, hidden: false, "empty-fallback": "REJECT" }
        : { type: "select", ...SELECT_BASE_OPTION, ...(def ? { "default-selected": def } : {}) }),
      ...(providerAll || {}),
      proxies,
      icon: g.icon,
    });
    serviceRules.push(...svc.rules);
    Object.assign(serviceProviders, svc.providers);
  }

  // 7. 整合全量策略组：GLOBAL + 核心三大组 + 地区组 + APNs组 + 7大场景组 + 漏网之鱼 + 兜底自动选择
  const allGroups = [
    ...groups,
    ...services,
    {
      name: "漏网之鱼",
      type: "select",
      ...SELECT_BASE_OPTION,
      proxies: ["默认代理", "手动选择", "国内直连", FALLBACK_GROUP_NAME],
      icon: ICON.MATCH,
      "default-selected": "默认代理",
    },
    {
      name: FALLBACK_GROUP_NAME,
      ...FALLBACK_BASE,
      // 代理集合模式：节点名不可见，include-all 交给内核；FALLBACK_BASE 已带 exclude-type: DIRECT。
      // 硬噪音节点（剩余流量/套餐到期）必须同时排除，否则可能被选作真实出口。
      ...(providerMode
        ? { "include-all": true, "exclude-filter": PROVIDER_EXCLUDE_HARD_NOISE }
        : { proxies: allProxyNames }),
    },
  ];

  // 顶层全局聚合入口（置顶首位）
  // ⚠️ select 组未指定 default-selected 时，mihomo 取成员列表第一个
  // （adapter/outboundgroup/selector.go selectedProxy → proxies[0]）。
  // 原实现把 hidden 的「国内直连」排在首位，客户端切到全局模式后会变成全局直连裸奔。
  allGroups.unshift({
    name: "GLOBAL",
    type: "select",
    ...SELECT_BASE_OPTION,
    proxies: ["默认代理", ...allGroups.map(g => g.name).filter(n => n !== "默认代理")],
    icon: ICON.Proxy,
    "default-selected": "默认代理",
  });

  return { groups: allGroups, serviceRules, serviceProviders };
}

// 构建规则体系（严格遵循官方最佳实践自上而下分流逻辑）
function buildRules(serviceRules) {
  // 1. 本地局域网与私有服务直连
  const rulesPrivate = [
    "RULE-SET,private_ip,国内直连,no-resolve",
    "RULE-SET,private_domain,国内直连",
    "RULE-SET,ntp_domain,国内直连",
  ];

  // 2. APNs（Apple 推送）不再单列专线组
  // 历史上曾用 fallback / select + 默认 DIRECT 为 APNs 建独立组，但盘点后发现收益有限：
  //   - APNs 走 DIRECT 时，绝大多数国内网络下本就通畅；
  //   - 需要走代理时，直接切 Apple 组即可覆盖（apple_domain 已包含推送域名）；
  //   - 单独一组反而多了一个隐藏状态：用户以为"专线在保障"，实际默认仍是直连。
  // 这里只显式兜住推送域名，确保它们一定进入 Apple 组而不是掉进 MATCH。
  const rulesApplePush = [
    "DOMAIN-SUFFIX,push.apple.com,Apple",
    "DOMAIN-SUFFIX,push-apple.com.akadns.net,Apple",
  ];

  // 3. Apple 登录/续签认证端点必须显式代理，不能只依赖远程 my_proxy 规则集
  //    （规则集下载失败、缓存未更新或客户端不支持 classical provider 时，不能回落到直连）
  const rulesAppleAuth = [
    "DOMAIN,gsa.apple.com,默认代理",
    "DOMAIN,developerservices2.apple.com,默认代理",
    "DOMAIN,gspe1-ssl.ls.apple.com,默认代理",
  ];

  // 4. 自定义规则优先（包含 SideStore 离线自续签端点，必须在 apple_cn 直连之前匹配）
  const rulesMy = [
    "RULE-SET,my_proxy,默认代理",
    "RULE-SET,my_direct,国内直连",
  ];

  // 4b. Cloudflare 关键子域
  // 上游 MetaCubeX 没有 cloudflare 分类，而 CF 的国内解析常落到不可达前缀
  // （实测国内环境 challenges/cdnjs/www/workers.dev/pages.dev 全部直连失败），
  // 必须显式走代理。这里只列关键子域而非整段 cloudflare：
  //   - challenges.cloudflare.com：Turnstile 人机验证，挂了表现为「网页点不动」
  //   - workers.dev / pages.dev：开发者自建服务
  //   - cdnjs / static.cloudflareinsights：前端资源与统计
  // 不拦 api./www.cloudflare.com 等管理后台之外的泛域名，避免误伤国内 CDN 加速资源。
  const rulesCloudflare = [
    "DOMAIN-SUFFIX,challenges.cloudflare.com,默认代理",
    "DOMAIN-SUFFIX,workers.dev,默认代理",
    "DOMAIN-SUFFIX,pages.dev,默认代理",
    "DOMAIN-SUFFIX,cdnjs.cloudflare.com,默认代理",
    "DOMAIN-SUFFIX,static.cloudflareinsights.com,默认代理",
    "DOMAIN-SUFFIX,cloudflarestream.com,默认代理",
  ];

  // 5. 国内直连加速快路径
  const rulesCnFast = [
    "RULE-SET,games_cn,国内直连",
    "RULE-SET,epicgames,国内直连",
    "RULE-SET,nvidia_cn,国内直连",
    "RULE-SET,apple_cn,国内直连",
    "RULE-SET,microsoft_cn,国内直连",
    "DOMAIN,fsend.cn,国内直连",
    "DOMAIN,international-gfe.download.nvidia.com,国内直连",
    "DOMAIN-SUFFIX,hdslb.com,国内直连",
  ];

  // 5. 国内直连收尾
  const rulesCnTail = [
    "RULE-SET,ResourceSite,国内直连",
    "RULE-SET,PanVod,国内直连",
    "RULE-SET,add_direct_domain,国内直连",
    "RULE-SET,cn_domain,国内直连",
    "RULE-SET,cn_ip,国内直连,no-resolve",
  ];

  // 6. 协议过滤规则
  const rulesQuic = [
    "AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((RULE-SET,cn_ip,no-resolve)))),REJECT",
  ];

  return [
    ...(ruleOptionsEnable.AdBlock ? ["RULE-SET,adblock,REJECT"] : []),
    ...rulesPrivate,
    ...rulesAppleAuth,
    ...rulesApplePush,
    ...rulesMy,
    ...rulesCloudflare,
    ...rulesCnFast,
    ...serviceRules, // 7 大场景组规则
    ...rulesCnTail,
    ...(ruleOptionsEnable["屏蔽国外QUIC"] ? rulesQuic : []),
    "RULE-SET,gfw,默认代理",
    "MATCH,漏网之鱼",
  ];
}

// 节点解析器补丁（OPTIONS.OVERRIDE_PROXY_DNS）
// 背景：mihomo 用 proxy-server-nameserver 解析「节点服务器域名」，解析失败 → 该节点 Dial 超时，
// 表现为"服务器不可用"，与测速 URL 是否可达无关。多数订阅源不带这个字段。
// 社区与内核维护者共识（mihomo #2543）：至少要保证一条「可直连且能应答」的解析器始终可用，
// 因此这里同时给 DoH 与明文 UDP，并保留 system 作为最后兜底。
// ⚠️ Clash 客户端里 DNS 属于「受管理 / 有限制」字段：连接期间 DNS 恒开，
//    写 dns.enable: false 不会关闭（clash.md 配置参考）。因此不再用 enable === true 做守卫：
//    旧守卫会让没有写 dns.enable 的 Clash 配置整段补丁失效。
//    对其他客户端而言，dns 未启用时这两个字段本身就是惰性的，不会产生副作用。
function buildProxyServerDnsPatch(clientDns) {
  const base = { ...(clientDns || {}) };

  // 订阅/客户端已自带解析器时，不再整块替换，而是【追加兜底】。
  // 背景（2026-10-22 实测）：FlClash 订阅自带
  //   https://poseidoh.com/jp6ru042k7/dns-query   → 191.101.132.175  TCP 0/6 直连不通
  //   https://lingerdoh.com/b4n68sr46ae1/dns-query → 14.137.229.148  TCP 6/6 通
  // 节点域名 TTL=1，缓存每秒过期、每秒重新解析。
  // 一旦上面的死 DoH 被 mihomo 选中，节点域名解析失败 → Dial 超时 → 整组假超时。
  // 原来这里直接 return null 放弃修补，等于把死解析器留在配置里，
  // 这正是「美国组全部超时」的诱因之一。
  const FALLBACK_RESOLVERS = [
    "https://223.5.5.5/dns-query#DIRECT",
    "https://doh.pub/dns-query#DIRECT",
    "223.5.5.5",
    "119.29.29.29",
    "system",
  ];
  const own = (Array.isArray(base["proxy-server-nameserver"]) ? base["proxy-server-nameserver"] : [])
    .filter(r => typeof r === "string" && r.trim() !== "");
  // 保留订阅原有顺序（用户显式配置优先），仅补上不存在的兜底项。
  const merged = [...own];
  for (const r of FALLBACK_RESOLVERS) {
    if (!merged.some(e => e === r || e.startsWith(r.split("#")[0]))) merged.push(r);
  }

  return {
    ...base,
    "proxy-server-nameserver": merged,
    // 官方文档：default-nameserver「必须为 IP, 可为加密 DNS」。订阅没给时才补。
    "default-nameserver": Array.isArray(base["default-nameserver"]) && base["default-nameserver"].length
      ? base["default-nameserver"]
      : ["223.5.5.5", "119.29.29.29", "119.28.28.28"],
  };
}

// 备用高级 DNS 与 Hosts（仅在 OPTIONS.OVERRIDE_DNS = true 时启用）
function buildDnsAndHosts() {
  const chinaDNS = ["223.5.5.5", "119.29.29.29"];
  const chinaDoh = ["https://223.5.5.5/dns-query#DIRECT"];
  const domesticDoh = ["https://doh.pub/dns-query", "https://dns.alidns.com/dns-query"];
  const foreignDohViaProxy = ["https://cloudflare-dns.com/dns-query#默认代理", "https://dns.google/dns-query#默认代理"];

  return {
    dns: {
      enable: true,
      ipv6: false,
      listen: "127.0.0.1:7874",
      "use-hosts": true,
      "use-system-hosts": true,
      "cache-algorithm": "arc",
      "enhanced-mode": "fake-ip",
      "fake-ip-range": "198.18.0.1/16",
      "fake-ip-filter": [
        "rule-set:private_domain",
        "rule-set:fakeip_filter",
        "rule-set:cn_domain",
        "+.lan",
        "+.local",
        "+.orb.local",
        "localhost",
        "*.home.arpa",
        "time.*.com",
        "ntp.*.com",
        "+.ntp.org",
        "+.pool.ntp.org",
        "captive.apple.com",
        "connectivitycheck.gstatic.com",
        "+.msftconnecttest.com",
        "+.msftncsi.com",
        "stun.*.*",
        "+.stun.playstation.net",
        "+.xboxlive.com",
        "+.speedtest.net",
      ],
      // 官方文档：default-nameserver「必须为 IP, 可为加密 DNS」。
      // system 只是客户端实现的扩展行为，不作为契约依赖；
      // 纯 IP 的阿里/腾讯 DNS 足以解析 nameserver 里的域名。
      "default-nameserver": chinaDNS,
      "proxy-server-nameserver": [
        ...chinaDoh,
        "https://doh.pub/dns-query#DIRECT",
        "223.5.5.5",
        "119.29.29.29",
      ],
      nameserver: domesticDoh,
      "direct-nameserver": ["system", ...chinaDNS],
      "nameserver-policy": {
        "geosite:cn": chinaDNS[0],
        "rule-set:my_direct": chinaDNS[0],
        "rule-set:geolocation_not_cn": foreignDohViaProxy[0],
        "rule-set:my_proxy": foreignDohViaProxy[0],
        "+.orb.local": "system",
      },
    },
    hosts: {
      "cloudflare-dns.com": ["1.1.1.1", "1.0.0.1"],
      "dns.google": ["8.8.8.8", "8.8.4.4"],
      "services.googleapis.cn": ["services.googleapis.com"],
      "+.mcdn.bilivideo.com": ["0.0.0.0"],
      "+.mcdn.bilivideo.cn": ["0.0.0.0"],
      "+.edge.mountaintoys.cn": ["0.0.0.0"],
      "+.h2.smtcdns.net": ["0.0.0.0"],
    },
  };
}

// 备用高级 TUN 配置（仅在 OPTIONS.OVERRIDE_TUN = true 时启用）
// ⚠️ Clash（Apple 版）把 TUN 列为「受管理 / 有限制」：best-practice 明确「不用写 TUN 和控制器」，
//    tun.enable: false 关不掉隧道，tun.stack 自 1.0.16 起不生效（三端只剩一种协议栈），
//    auto-redirect 在 Apple 平台不适用，endpoint-independent-nat / gso 不支持。
//    因此默认 OVERRIDE_TUN = false；本函数只在无 UI 的 CLI/网关场景手动开启，
//    在 Clash 上多余的键会被客户端忽略，不会报错。
function buildTunConfig() {
  return {
    enable: true,
    stack: "gvisor",
    mtu: 1300,
    "auto-route": true,
    "strict-route": false,
    "auto-redirect": true,
    "auto-detect-interface": true,
    "endpoint-independent-nat": true,
    // ⚠️ 键名必须是 route-exclude-address。
    // 历史上这里写成 route-exclude-cidr，而 mihomo 对该未知键静默忽略
    // （实测 1.19.29：非法 CIDR 写进 route-exclude-cidr 也能加载成功，
    //  同样内容写进 route-exclude-address 则会报 ParsePrefix 错误），
    // 即这些排除网段从未生效过。
    "route-exclude-address": [
      "192.168.0.0/16",
      "172.16.0.0/12",
      "100.64.0.0/10",
      "169.254.0.0/16",
      "fc00::/7",
      "fe80::/10",
    ],
    "dns-hijack": ["any:53", "tcp://any:53"],
  };
}

// 备用高级嗅探配置（仅在 OPTIONS.OVERRIDE_SNIFFER = true 时启用）
function buildSnifferConfig() {
  return {
    enable: true,
    "override-destination": true,
    "parse-pure-ip": true,
    "force-dns-mapping": true,
    sniff: {
      QUIC: { ports: [443, 8443] },
      TLS: { ports: [443, 8443] },
      HTTP: { ports: [80, "8080-8880"], "override-destination": true },
    },
    "force-domain": [
      "+.netflix.com",
      "+.nflxvideo.net",
      "+.googlevideo.com",
      "+.youtube.com",
      "+.telegram.org",
      "+.t.me",
      "+.twitter.com",
      "+.twimg.com",
      "+.tiktok.com",
      "+.amazonaws.com",
    ],
    "skip-domain": [
      "+.apple.com",
      "Mijia Cloud",
      "dlg.io.mi.com",
      "+.oray.com",
      "+.sunlogin.net",
    ],
  };
}

// 节点过滤与归一化管道
// allowEmpty: 代理集合（proxy-providers）模式下允许 proxies 为空（节点名在内核侧才可见）
function filterAndNormalizeProxies(proxies, options = {}) {
  const allowEmpty = !!options.allowEmpty;
  regionMatchCache.clear();
  const validProxies = [];
  const seenNames = new Set();
  // P0-2：记录「旧名 → 新名」，改名后要同步回写 dialer-proxy 引用，
  // 否则订阅里 A 节点用 B 节点中转时，B 一旦被归一化/改名，内核直接
  // `proxy [A] dialer-proxy [旧名] not found` 整份配置加载失败（1.19.29 实测）。
  const renameMap = new Map();
  // P0-4：脚本自身会注入 DIRECT_PROXIES，同名订阅节点必须让路，
  // 否则内核报 `proxy DIRECT | 仅IPv4 is the duplicate name`。
  for (const p of DIRECT_PROXIES) seenNames.add(p.name);

  for (const p of (proxies || [])) {
    if (!p || typeof p !== "object" || !p.name) continue;
    const normalized = normalizeProxyName(p);
    const name = renameIfCollidesWithGroup(normalized.name);

    // 硬噪音清洗（剩余流量/到期等，带地区也必丢）
    if (INVALID_PROXY_RE.test(name)) continue;

    // 软噪音过滤：仅「完全没有任何地区标识」时才按营销词过滤。
    // P0-3：原来用 classifyNode().length > 0 判断，而它只认 10 大地区，
    // 导致 `🇹🇷 土耳其 官网`、`🇧🇷 巴西 优惠` 这类带国旗的有效节点被当成垃圾丢光，
    // 「其他节点」组也因此永远建不出来。改为只认国旗/国家码的地区标识。
    if (ruleOptionsEnable["过滤非地区节点"] && !hasAnyRegionMarker(name) && EXCLUDE_KEYWORD_RE.test(name)) {
      continue;
    }

    // 去重：同名节点不再静默丢弃，改为追加序号保留（订阅里常见 `香港 01` 重复两条），
    // 静默丢弃会让用户以为节点没生效且无从排查。
    let finalName = name;
    if (seenNames.has(finalName)) {
      let i = 2;
      while (seenNames.has(`${name} #${i}`)) i++;
      finalName = `${name} #${i}`;
    }
    seenNames.add(finalName);
    if (finalName !== p.name) renameMap.set(p.name, finalName);
    validProxies.push(finalName === p.name ? p : { ...p, name: finalName });
  }

  if (validProxies.length === 0) {
    if (allowEmpty) return [];
    throw new Error("clash.js: 配置文件中未找到任何可用代理节点，请检查订阅源");
  }

  // P0-2：级联改写 dialer-proxy。一次遍历不一定够（A→B→C 里 B 也可能被改名），
  // 采用「直到不再变化」的定点迭代；同时把指向内置 DIRECT/REJECT 的引用保留原样。
  const resolvable = new Set([...validProxies.map(p => p.name), ...BUILTIN_RESERVED_NAMES]);
  for (let i = 0; i < 5; i++) {
    let changed = false;
    for (const p of validProxies) {
      const dp = p["dialer-proxy"];
      if (!dp || typeof dp !== "string" || resolvable.has(dp)) continue;
      if (renameMap.has(dp)) {
        p["dialer-proxy"] = renameMap.get(dp);
        changed = true;
      }
    }
    if (!changed) break;
  }
  // 仍然指向不存在节点的引用：删掉该字段，避免内核直接判定配置失败
  for (const p of validProxies) {
    const dp = p["dialer-proxy"];
    if (dp && typeof dp === "string" && !resolvable.has(dp)) {
      console.log(`⚠️ ${p.name} 的 dialer-proxy 指向不存在的节点「${dp}」，已移除该字段`);
      delete p["dialer-proxy"];
    }
  }

  return validProxies;
}

// ===== 主入口函数 =====
function main(config) {
  const log = (...args) => OPTIONS.LOG_VERBOSE && console.log(...args);
  log("⚡ clash.js — 工业级 Mihomo/Clash 预处理脚本执行中...");

  try {
    // 继承客户端自身的平台网络与系统设置（严守安全与平台管理边界）
    const newConfig = { ...config };
    newConfig["mode"] = "rule";

    // 0. 顶层口径（Clash 字段表均为「支持」，只在客户端未声明时补齐，不覆盖已有值）
    // - unified-delay：Clash 未填写时默认 true，写 false 会保留；这里显式化以便跨客户端一致。
    // - tcp-concurrent：多个解析地址并发拨号（best-practice 最小模板默认推荐）。
    // - ipv6：与 dns.ipv6 默认 false 对齐，避免半残 IPv6（Clash Mac 版已无「IP 栈」UI）。
    // - log-level：warning 日常降噪（排查时临时改 info/debug）。
    if (OPTIONS.ENSURE_UNIFIED_DELAY && newConfig["unified-delay"] === undefined) {
      newConfig["unified-delay"] = true;
    }
    if (OPTIONS.ENSURE_TCP_CONCURRENT && newConfig["tcp-concurrent"] === undefined) {
      newConfig["tcp-concurrent"] = true;
    }
    if (OPTIONS.ENSURE_IPV6 && newConfig["ipv6"] === undefined) {
      // 跟随生效的 dns.ipv6：OVERRIDE_DNS=true 时 dns 会被 buildDnsAndHosts（ipv6: false）整体替换；
      // 否则读客户端声明的 dns.ipv6。避免顶层 ipv6 与 dns.ipv6 相反（半残 IPv6）。
      const effDns = OPTIONS.OVERRIDE_DNS ? null : (config && config.dns);
      newConfig["ipv6"] = !!(effDns && effDns.ipv6 === true);
    }
    if (OPTIONS.ENSURE_LOG_LEVEL && newConfig["log-level"] === undefined) {
      newConfig["log-level"] = OPTIONS.ENSURE_LOG_LEVEL;
    }
    // profile：Clash 未填写时两者默认 true（best-practice 最小模板也显式写 true）。
    // store-selected 由 OPTIONS.STORE_SELECTED 控制，其余值原样透传。
    const profile = { ...(config && config.profile ? config.profile : {}) };
    if (profile["store-selected"] === undefined) profile["store-selected"] = OPTIONS.STORE_SELECTED;
    if (profile["store-fake-ip"] === undefined) profile["store-fake-ip"] = true;
    newConfig["profile"] = profile;

    // 1. 节点过滤治理与去重归一化
    // 代理集合（proxy-providers）模式：Clash 等客户端把订阅节点放在「节点来源」里，
    // 脚本阶段看不到节点名，因此允许 proxies 为空，地区组改用 include-all + filter 交给内核。
    // 判定条件「存在 proxy-providers」而非「proxies 为空」：
    //   include-all 会把 inline proxies 和集合节点一起纳入，混合配置也走这套；
    //   inline 节点仍先过 filterAndNormalizeProxies（去噪/去重/改名）并写入 newConfig.proxies，
    //   再由内核 filter 分组；代价是混合配置下不再享受 classifyNode 的单归属仲裁与软噪音过滤。
    const providerNames = config && config["proxy-providers"] && typeof config["proxy-providers"] === "object"
      ? Object.keys(config["proxy-providers"])
      : [];
    const providerMode = providerNames.length > 0;
    const rawProxies = Array.isArray(config && config.proxies) ? config.proxies : [];
    const filteredProxies = filterAndNormalizeProxies(rawProxies, { allowEmpty: providerMode });
    const allProxyNames = filteredProxies.map(p => p.name);
    log(`✨ 有效节点治理完成: ${allProxyNames.length}/${rawProxies.length}` + (providerMode ? `（另有 ${providerNames.length} 个代理集合由内核按 filter 分组）` : ""));

    // 2. 构建策略组与规则
    let { groups: proxyGroups, serviceRules, serviceProviders } = buildProxyGroups(allProxyNames, log, { providerMode });

    // 3. 空组治理
    // 不再删除空组：clashmi.yml 是静态 YAML，组名集合固定，若这里按需删除，
    // 两份配置的组结构就会漂移。空组成员由各组的 empty-fallback（REJECT）兜住，
    // 内核不会报错，也不会静默直连。
    // 代理集合模式下带 include-all / use 的组不代表空（成员在运行期才确定），不得当成空组处理。
    // 唯一需要处理的是「引用了空组」的组：把空组成员名剔掉，避免用户选到不可用出口。
    const hasDynamicMembers = (g) => !!g["include-all"] || !!g["include-all-proxies"] || !!g["include-all-providers"]
      || (Array.isArray(g.use) && g.use.length > 0);
    const isEmptyGroup = (g) => (!Array.isArray(g.proxies) || g.proxies.length === 0) && !hasDynamicMembers(g);
    const emptyGroups = new Set(proxyGroups.filter(isEmptyGroup).map(g => g.name));
    if (emptyGroups.size > 0) {
      log(`ℹ️ 空组（已用不会命中的占位成员兜底）: ${[...emptyGroups].join("、")}`);
      for (const g of proxyGroups) {
        if (!Array.isArray(g.proxies)) continue;
        const kept = g.proxies.filter(p => !emptyGroups.has(p));
        g.proxies = kept;
      }
      // 内核要求 proxies/use 至少有一项非空，否则 errMissProxy 整份配置加载失败。
      // 而空组又不能补 DIRECT（等于绕过 empty-fallback 静默直连）；
      // 这里补一个「永远不可用」的 REJECT 占位：组本身仍由 empty-fallback 决定去向，
      // 只有当用户手动切到这个空组时才会命中 REJECT（语义上等同于「无出口」）。
      for (const name of emptyGroups) {
        const g = proxyGroups.find(x => x.name === name);
        if (g && (!g.proxies || g.proxies.length === 0)) {
          g.proxies = ["REJECT"];
          g["empty-fallback"] = "REJECT";
        }
      }
    }

    newConfig["proxies"] = [...DIRECT_PROXIES, ...filteredProxies];
    newConfig["proxy-groups"] = proxyGroups;

    // 4. 规则集整合与开关控制
    const allProviders = { ...BASE_RULE_PROVIDERS, ...serviceProviders };
    if (!ruleOptionsEnable.AdBlock) delete allProviders.adblock;
    newConfig["rule-providers"] = OPTIONS.OVERRIDE_RULES
      ? allProviders
      : { ...(config["rule-providers"] || {}), ...allProviders };

    newConfig["rules"] = OPTIONS.OVERRIDE_RULES
      ? buildRules(serviceRules)
      : [...buildRules(serviceRules), ...(config.rules || [])];

    // 5. TUN 模式（遵守最佳实践：默认完全交由客户端界面按当前系统环境控制）
    if (OPTIONS.OVERRIDE_TUN) {
      newConfig["tun"] = buildTunConfig();
    } else {
      // 尊重客户端原有 tun 设置，若客户端未设则不注入，绝不在底层写死 enable: true
      if (config && config.tun) newConfig["tun"] = config.tun;
    }

    // 6. DNS 模式（遵守最佳实践：默认交由客户端界面配置控制）
    if (OPTIONS.OVERRIDE_DNS) {
      const { dns, hosts } = buildDnsAndHosts();
      newConfig["dns"] = dns;
      newConfig["hosts"] = hosts;
    } else {
      // 保持客户端原生 DNS；仅在原始完全未设时保持现状
      if (config && config.dns) newConfig["dns"] = config.dns;
      if (config && config.hosts) newConfig["hosts"] = config.hosts;
      // 只补齐节点解析器：不覆盖客户端的 nameserver / fake-ip / nameserver-policy
      if (OPTIONS.OVERRIDE_PROXY_DNS) {
        // Clash 连接期间 DNS 恒开（dns.enable: false 不会关闭），无需也不能用 enable 做守卫
        const baseDns = config && config.dns;
        newConfig["dns"] = buildProxyServerDnsPatch(baseDns);
        if (!baseDns || baseDns.enable === true) {
          log("🔧 已补齐 dns.proxy-server-nameserver（双 DoH + UDP + system 兜底）");
        } else if (baseDns.enable === false) {
          // Clash 会忽略 enable: false 保持 DNS 开启；其他客户端（mihomo）则 DNS 模块关闭，字段惰性
          log("ℹ️ 已写入 dns.proxy-server-nameserver；当前 dns.enable=false（Clash 会忽略该值并保持 DNS 开启；其他客户端需在客户端开启 DNS 才生效）");
        } else {
          log("🔧 已补齐 dns.proxy-server-nameserver（未写 dns.enable：Clash 连接期间 DNS 恒开；其他客户端需自行开启 DNS 才生效）");
        }
      }
    }

    // 7. Sniffer 嗅探（由客户端配置决定或按需覆盖）
    if (OPTIONS.OVERRIDE_SNIFFER) {
      newConfig["sniffer"] = buildSnifferConfig();
    } else {
      if (config && config.sniffer) newConfig["sniffer"] = config.sniffer;
    }

    log(`✅ 配置生成成功: ${newConfig.proxies.length} 节点 | ${newConfig["proxy-groups"].length} 策略组 | ${newConfig.rules.length} 规则`);
    return newConfig;
  } catch (error) {
    console.log(`❌ clash.js 执行异常: ${error.message}\n${error.stack}`);
    throw error;
  }
}
