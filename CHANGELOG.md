# 更新日志（线性发行记录）

> 本文件是 QWQ SSO 的**线性发行记录**：每次发版都在顶部追加一条 `## vX.Y.Z`。
> 推送 tag 时 `.github/workflows/release.yml` 会自动在 GitHub 为该 tag 建 Release，
> 并把这里对应版本的小节作为 Release 说明。详尽的架构/踩坑说明见 `CLAUDE.md`。

## v3.5.165 弹窗修复：点遮罩不再误关表单丢数据 + 高弹窗顶对齐可滚不截断（用户反馈）

两个长期弹窗问题（纯前端 dashboard.html）：
- **误点遮罩丢数据**：所有 id 型弹窗（新建/编辑应用、新建用户、组织成员、设备、备忘录…全是表单）点旁边虚化遮罩就无确认地关掉、填的内容全没。改全局遮罩处理：弹窗含**可编辑输入**（input 非 readonly/disabled/hidden、textarea、select、contenteditable）时，点遮罩先 `uiConfirm('关闭后填写的内容会丢失，确定关闭吗？')`，取消则保留；纯展示型弹窗（只读内容/二维码/凭据）仍点遮罩即关。大表单动态浮层（导入/备份/授权/组织同步/联邦等）本就只能 X/取消关闭、不受影响。
- **高弹窗上下截断**：一批动态浮层内联 `align-items:center` 且**无 overflow-y** → 比视口高时上下被裁、只能缩小浏览器窗口才看全。统一改为 `align-items:flex-start` + `overflow-y:auto`（覆盖 10 个全屏浮层：2FA 录入/恢复码/设置、移到文件夹、文档预览、公告队列等），高了能滚、不再截断。静态 id 型弹窗此前已顶对齐可滚（v3.4.20.2）。
- ⚠️ 测试：内联 JS 4 块解析 0 错误；dev 浏览器实测 10 项全过（表单点遮罩弹确认且不关、取消后内容保留、展示型直接关、高弹窗 overflow-y:auto + flex-start + 可滚到底）。

## v3.5.164 嵌入式登录组件（embed.js）+ 点击劫持防护 + CORS 收紧

第三方应用可把 QWQ SSO 登录**内嵌进自己页面**:一段 `<script src="…/embed.js">` + `<div data-qwq-login …>` 即渲染登录按钮,点击在**真实 SSO 域**弹窗或整页跳转完成登录,凭证始终在 SSO 域(防钓鱼、绕开第三方 Cookie 失效)。弹窗模式授权码经 `postMessage` 回传,targetOrigin 用已登记的 `redirect_uri` 来源(服务端校验,不可伪造)。
- **显式开关 + 来源白名单**:应用须①勾选「允许嵌入登录组件」②填允许的网页来源,两者齐备才能嵌。`apps` 加 `embed_enabled` / `allowed_origins`(`safeOrigins` 只收合法 web 来源:仅 https,localhost/127 可 http;去重上限 20)。
- 新公开接口 `GET /oauth/widget-config`(按应用来源白名单放行 + 回授 CORS);`/oauth/authorize` 与 `/oauth/consent` 增 `response_mode=web_message`,两处都服务端校验「已开嵌入 + redirect_uri 来源在白名单」,前端绕不过。authorize.html 在 web_message 下 postMessage 回传而非跳转。
- **顺带安全加固**:全站补点击劫持防护(`X-Frame-Options: SAMEORIGIN` + CSP `frame-ancestors 'self'`;嵌入走 embed.js+弹窗、非 iframe,不受影响);修 `cors('*'+credentials:true)` 这一无效组合(配 `CORS_ORIGIN` 则按白名单带凭证,否则 `*` 不带凭证;widget-config 自行按应用白名单回授)。
- 管理端应用新建 / 编辑表单加开关 + 来源白名单;接入凭据面板在开启时展示可复制的嵌入代码片段。
- ⚠️ 测试:`node --check` 五文件 + dashboard/authorize 内联 JS 解析 0 错误;`safeOrigins`/`originAllowed`/`webMessageAllowed` 22 项单测全过;dev 浏览器实测组件渲染(拉 widget-config 注入品牌名)+ 点击构建的授权 URL 带 `response_mode=web_message`。真实跨域弹窗 + postMessage 链路本机无 express 未端到端跑,靠单测 + 逻辑审查(web_message 的两道服务端闸门 + targetOrigin 用已校验的 redirect_uri 来源)。

## v3.5.163 安全加固:`trust proxy` 从 `true` 改为确切代理跳数（默认 1，可调）

🔒 安全加固(server/index.js)。`app.set('trust proxy', true)` 会让 `req.ip` 取自客户端可控的转发头,使基于来源 IP 的控制(API Key 可信 IP 白名单、组织登录 IP 策略)可信度不足。改为确切代理跳数,默认 `1`(Zeabur 等单层反代);前置多层(如 Cloudflare)可用 env `TRUST_PROXY_HOPS` 调(如 `=2`)。设错只会让 `req.ip` 认错(IP 白名单 fail-closed 误拦合法来源,不会变成可绕过),按部署拓扑调一次即可。`node --check` 通过。
- ⚠️ 部署后验证:若你的 API Key 用了可信 IP、或组织登录设了 IP 白名单,升级后确认合法来源仍放行;被误拦就把 `TRUST_PROXY_HOPS` 调到实际代理层数。

## v3.5.162 安全加固:`/setup/reset` 重置安装状态改为 fail-safe 双闸（安全审查）

🔒 安全加固(server/setup.js)。`/setup/reset`(重置安装状态,调试用)此前仅以 NODE_ENV 判定放行,在部分平台默认环境下保护不足。改为 fail-safe:**必须显式设 `ALLOW_SETUP_RESET=1` 且非生产环境**才放行,默认在任何环境都禁用;该变量为纯 env、不进管理端可编辑配置。`node --check` 通过。本轮核心鉴权面审计(JWT / requireAdmin 分级 / 组织管理员范围 / SCIM / OIDC / 开放 API)其余部分未见新问题。

## v3.5.161 iOS App 跟进两项 web 功能:用户级自动签到开关 + 尊重 Passkey 全站开关（用户反馈:iOS 端也要继续改）

iOS 原生 App(ios/)。承接 web 侧 v3.5.156(用户级自动签到开关)与 v3.5.158(Passkey 全站开关),把这两项补进 iOS——这俩是 web 已有、iOS 缺的用户可见功能。逐页在 375px 真机视口排查过:pass/authorize/login-success 等手机为主的公开页已 OK。

- **用户级自动签到开关(HomeTab)**:`/user/me` 本就下发 `auto_checkin_system`(系统开了自动签且签到功能开)与 `auto_checkin_off`(本人是否关)。HomeTabView 签到按钮下加 Toggle「登录系统或使用应用时自动签到」,**仅 `auto_checkin_system` 为真时显示**;勾=开(`auto_checkin_off=false`),翻转调新端点 `POST /api/user/auto-checkin {off}`(APIClient.setAutoCheckin),乐观更新 + 失败回滚。⚠️ `auto_checkin_off` 是 DB INTEGER 0/1,JSON 里是数字,Swift 侧按 `as? Int` 读(Bool 兜底)。
- **尊重 Passkey 全站开关(AccountSettings)**:读 `meUser` 的 `passkey_enabled`;关了则「其它」区不再提 Passkey(标签「Passkey / 更多设置」→「更多设置」、脚注改「本站已关闭 Passkey 登录」)。登录流本就间接尊重——LoginView 的 Passkey 走系统 Safari 的 `/login.html?native=1`,网页端(v3.5.158)已隐藏 Passkey 按钮,故登录入口无需改。
- 新英文词条 3 条补进 `LocalizationIOS.swift`(EN_IOS),繁體运行时逐字转、无需字典。
- ⚠️ 本机 Windows 无 Swift 工具链,靠 GitHub Actions(macos-15)云编译验证;真机交互需装包确认。静态保障:EN_IOS 376 条 0 重复键、3 新键各 1 次、4 改动文件 U+FFFD 0 且括号净零。

## v3.5.160 手机网页端适配:补齐 dashboard 窄屏断点（用户反馈:手机适配没做完）

纯前端(dashboard.html,仅 `@media` 内新增规则)。375px 真机视口逐页排查:dashboard 日常页有真问题;pass/authorize/login-success 等手机为主的公开页实测已 OK,未改。

- 🐛 根因:既有 `@media(max-width:900px)` 只做了侧栏抽屉 + 表格横滚,漏了固定多列 grid 与卡片头。窄屏下 `.stat-grid`(4 列)第 4 张卡被裁;`.detail-grid`(`200px 1fr`)不堆叠 → 「账号详情」标题竖成单字、搜索框被裁、详情面板挤右侧;`.app-grid`/`.shop-grid`(3 列)也挤。
- 修(都在 `@media(max-width:900px)` 内,桌面不受影响):`.stat-grid,.app-grid,.shop-grid` → `repeat(2,1fr)`;`.card-header{flex-wrap:wrap}` + `.card-header>div{flex-wrap:wrap}` + `#adm-user-search{width:100%!important;flex:1 1 140px}`(标题不再竖字、操作组换行铺满);`.detail-grid` → 单列堆叠 + `.detail-list{position:static;max-height:46vh;min-height:0;border-right:none;border-bottom:1px solid var(--bd)}`。新增 `@media(max-width:420px){.stat-grid{grid-template-columns:1fr}}` 手机竖屏统计卡单列。
- 规则作用于全站(所有卡片头、多个管理页两栏),一处补多页受益;弹窗窄屏宽度早有 `.modal{width:calc(100vw-28px)}` 兜底,实测新建用户弹窗 347px 居中无溢出。
- 测试:375px 实测——统计卡 ≤420 单列数字不裁、≤900 两列;账号详情标题横排 + 两栏堆叠;弹窗居中;全程 overflowX:false;内联 JS 4 块解析 0 错误。

## v3.5.159

**站点配置补齐 第二步:安装时超管安全加固（开 2FA + 发恢复码 + 可选加 Passkey）（用户反馈）**

承接 v3.5.158。用户要的「超管 2FA 恢复码」+「安装时给超管注册 Passkey」。做法:**不新造接口**,`/setup/complete` 建完超管后顺带发一个超管登录 token,安装向导在「完成」页上用它**复用既有用户端接口**完成加固,可整步跳过。

- **后端(setup.js)**:`/setup/complete` 捕获创建 / 升级出来的超管行(`adminUser`),锁定安装后 `signToken({uid,name,role:'admin',adminLevel:1})`,响应多回 `token`。import `signToken`。
- **前端(setup.html)**:完成步(step-5)在 🎉 完成卡之前插一张「🔐 安全加固(可选,强烈建议)」卡,submit 成功且拿到 token 就先显示它、暂隐完成卡;`finishToDone()` 切到完成卡。
  - **两步验证**:`harden2faStart` → `/api/user/2fa/setup`(带 Bearer token)出 secret + otpauth,`QRMini.svg` 本地渲二维码 + 密钥;输动态码 `harden2faVerify` → `/api/user/2fa/enable` → 展示 **10 个一次性恢复码**(可复制)。
  - **Passkey**:`hardenPasskeyAdd` → `/api/passkey/register-options` + `WebAuthnGlue.startRegistration` + `/api/passkey/register-verify`。浏览器不支持则换成提示文案。
  - ⚠️ 明确写出 **Passkey 的 RP ID 必须与最终访问域名一致**:若在临时地址 / IP 上装,这步会失败(2FA 不受影响),可跳过、装完在控制台再加。
  - 新增 `setupApi(method,path,body)`(自动带 `Authorization: Bearer <token>`);加载 `/qr-mini.js` + `/webauthn-glue.js`。
- ⚠️ 测试:`node --check` setup.js + setup.html 内联 JS 0 错误。dev 浏览器 stub 三个接口实测:submit→token 存下、安全加固卡显示 / 完成卡暂隐;2FA 开启→secret 填入 + 二维码 SVG 渲染 + 10 个恢复码展示;`finishToDone` 切到完成卡;Passkey 按钮存在(支持时)。真实 2FA/Passkey/HTTP 链路本机未端到端(无 express),靠复用 v3.3.6/v3.3.8 已测的用户端接口 + 决策审查。
- 至此 v3.5.157(数据存储防丢失+步骤重排+弹窗+动画)/v3.5.158(Passkey 全站开关)/v3.5.159(安装时超管加固)把用户反馈的安装向导 + 站点配置批基本做完;初始账号配额用户跳过、未做。

## v3.5.158

**站点配置补齐 第一步:Passkey 全站开关(端到端,补在安装向导 + 管理端系统配置)（用户反馈）**

承接 v3.5.157 的站点配置缺失批。用户确认缺的几项:超管 2FA 恢复码、Passkey(全站开关 + 安装时给超管注册)、开放登录方式细配,补在安装向导和管理端两处(初始账号配额用户跳过、不做)。本版先做 **Passkey 全站开关**(最干净、可端到端验)。

- **语义**:新环境变量 `PASSKEY_ENABLED`,默认开(未设 = 开,存量部署行为不变)。关掉后登录页「用 Passkey 登录」按钮隐藏、账号设定里 Passkey 卡整卡隐藏,**后端一律拒绝** Passkey 的注册 / 登录请求(不只是前端隐藏按钮);已绑定凭据保留,重新开启即可继续用。
- **后端(api.js)**:`passkeyEnabled()=!_featOff(PASSKEY_ENABLED)`(复用注册开关那套 off 词表),挂 `router.passkeyEnabled` 供 passkey.js 懒 require(避免循环依赖)。`/api/public/auth-policy` 多回 `passkey_enabled`;`/user/me` 多回 `passkey_enabled`。
- **后端(passkey.js)**:`requirePasskeyOn` 守卫加到 4 条路由(register-options / register-verify / login-options / login-verify),关则 403「管理员已关闭 Passkey 登录」。
- **安装向导**:step 3「账号登录方式」加 Passkey 勾选项(默认勾);`/setup/complete` 写 `PASSKEY_ENABLED`(未勾才存 '0')。
- **管理端系统配置**:ENV_GROUPS 的「注册与改密」组加 `PASSKEY_ENABLED`(ENV_TOGGLES defaultOn=true → 渲染成默认开的开关);init.js ENV_KEYS 同步。
- **前端(login.html / dashboard.html)**:initAuthPolicy 读 `passkey_enabled` → `window._passkeySiteOn`,关则隐藏按钮(show 处也加判断,兼容异步到达);账号设定 `loadPasskeyCard` 在 `ME.passkey_enabled===false` 时整卡隐藏。
- ⚠️ 测试:`_featOff` 默认开逻辑 6 项全过(未设/1/on 开,off/0/关闭 关);`node --check` api/passkey/setup/init 通过;三页内联 JS 0 错误。dev 浏览器实测:安装向导 step3 Passkey 项存在且默认勾;login 在 auth-policy 返回 `passkey_enabled:false` 时按钮隐藏;系统配置 `envrow-PASSKEY_ENABLED` 渲染成默认开的开关。
- **后续 v2b**:安装时给超管开 2FA + 发恢复码 + 可选注册 Passkey(恢复码那项;WebAuthn RP ID 需与最终域名一致的注意事项)。

## v3.5.157

**安装向导重构 第一步:数据存储持久化前置 + 防数据丢失 + 步骤重排 + 弹窗响应式修复 + 动画（用户反馈）**

用户:「安装界面粗糙;目前仅支持挂载外部数据盘+配 DB_PATH,未设则配置完一重启数据直接丢失且不可找回——要求配置前先部署数据库,再管理员,再站点;弹窗直接拦在上面还导致画面变形。」本版做重构第一步(最关键+已明确的部分);缺失的站点配置项(恢复码/初始账号配额/passkey 等)为后续 v2。

### 🔴 数据丢失风险(核心)
- 根因:`DB_FILE = process.env.DB_PATH || <repo>/data/sso.db`,且 DB_PATH 必须在打开数据库之前确定(db.js 启动链先于一切),**安装向导无法在运行中把库搬到持久盘**。未设 DB_PATH → 落在仓库内 `data/`,在 Zeabur 等容器上重启/重部署即清空 → 配置完一重启全丢且不可恢复。
- 落地为「**数据存储**」前置步骤 + 诚实自检,而非假装能迁移:新端点 `GET /setup/storage-info`(setup.js,装好即 403)返回 `db_file / data_dir / db_path_set / writable / free_mb / looks_persistent`。`looks_persistent` = 是否显式设过 DB_PATH(容器内唯一可靠的持久化信号,无法真正探测卷挂载,故诚实只凭此判断)。
- 向导**第 1 步改成「数据存储」**:显式设过 DB_PATH → 绿色「视为持久化存储」,直接放行;未设 → **红色硬警告** + 数据库路径 + 三步指引(挂持久卷 / 设 `DB_PATH=/data/sso.db` / 重启后「重新检测」)+ 「我已了解风险坚持继续」勾选框,**不勾则「下一步」禁用**。目录不可写另给错误。于是「先部署数据库,再管理员,再站点」被强制成向导顺序。

### 步骤重排(低风险做法)
- 不renumber既有 5 步(易错),而是把「数据存储」作为**前置步骤** `#step-storage`(加载即显示,`#step-1` 初始隐藏):`loadStorageInfo/onStorageAck/startWizard/backToStorage` + `_storageOk` 门;步骤条加 `s0/sc0`「数据存储」,`updateStepBar` 进真实步骤后恒把 s0 标 done,`storageStepBar()` 切回存储态。既有 `goStep/nextStep/updateStepBar(1..5)` 机器**完全不动**。顺序现为:数据存储 → 管理员 → 站点 → 功能 → 快速配置 → 完成(6 步条)。

### 🐛 弹窗画面变形(窄屏真 bug)
- 「从备份恢复」弹窗在 375px 窄屏上卡片溢出右边、内容被裁、像「拦在上面」。修:`#restore-panel{width:min(560px,calc(100vw - 28px));max-width:calc(100vw - 28px)}` + `#restore-panel *{max-width:100%;box-sizing:border-box}` + `.rtab-btn{min-width:0}`(flex:1 的 tab 可收缩)+ `html,body{overflow-x:hidden}` 兜底。桌面端本就正常。

### 动画 + 打磨
- 弹窗入场 `@keyframes modalIn`(上移 8px 淡入 .18s)、步骤切换 `@keyframes stepIn`(仅 opacity .18s,不动位移避免破坏布局)、`@media (prefers-reduced-motion: reduce)` 降级。

### 测试
- `node --check` setup.js 通过;setup.html 内联 JS 0 解析错误。dev 浏览器实测(stub `/setup/storage-info` 两分支):① 危险分支红警告 + 「下一步」禁用 + 勾选后启用 → startWizard 进管理员步(s0 done / s1 active)→ backToStorage 回存储态;② 持久分支绿提示、ack 隐藏、下一步直接可用;③ **窄屏弹窗实测 overflowRight:false、两 tab 与输入框均在面板内(37→184 / 192→338 ⊆ 14→361)、docScrollW==vw 无横向滚动**(原溢出已修)。
- ⚠️ 真实容器的 storage-info(statfsSync 可用性 / 挂载检测)本机未端到端;逻辑诚实只凭 DB_PATH 是否显式设定判断,写探针实测目录可写性。

### 后续(v2,用户同批提到、本版未做)
缺失的站点配置项:**恢复码、初始账号配额、Passkey 添加、开放登录方式的更细配置** 等(语义需与用户确认后再做),以及更多 UI 打磨。

## v3.5.156

**自动签到:新增用户级关闭开关（用户反馈:每个用户自己能关）**

承接 v3.5.155（系统级自动签到）。用户:「有人不想被自动签到,每个用户自己也能关」——加用户本人的开关,与系统开关叠加。

- **语义(两级叠加)**:系统开关 `checkin_auto`(默认开)是总闸;用户级 `users.auto_checkin_off`(默认 0=跟随系统)是本人闸。只有「系统开 且 本人没关」才自动签。存量用户列缺省 0 = 不改变 v3.5.155 的行为。
- **数据(db.js)**:迁移区块 `ALTER TABLE users ADD COLUMN auto_checkin_off INTEGER NOT NULL DEFAULT 0`;`userStmts.setAutoCheckinOff`。
- **核心(api.js)**:`maybeAutoCheckin` 在「非公共账号」之后加 `if (user.auto_checkin_off) return;`。`/user/me` 多回 `auto_checkin_system`(= 系统自动签开 且 签到功能开),供前端决定是否显示本人开关。新端点 `POST /user/auto-checkin {off}`(requireAuth + noPublic,写 setAutoCheckinOff)。
- **前端(dashboard.html)**:首页「今日签到」卡里加一行复选框「登录系统或使用应用时自动签到」(勾=开;`auto_checkin_off=1` 表示本人已关),**仅当系统 `auto_checkin_system` 开且非公共账号会话时显示**;`toggleAutoCheckin(on)` 调新端点、失败回滚勾选态。dev mock 补 `auto_checkin_system` 与 `POST /user/auto-checkin`。
- ⚠️ 测试:`scratchpad/auto-checkin-user-toggle-test.js`(node:sqlite 复刻判定)8 项全过(默认开自动签、同日不重复、本人关不签、重新开恢复、系统关则本人未关也不签、公共账号跳过、签到功能整体关不签、恢复后签)。`node --check` db/api 通过;dashboard 内联 JS 4 块解析 0 错误。
- ⚠️ 真实登录/OIDC HTTP 链路本机未端到端(无 express/better-sqlite3);靠判定单测 + 为既有 `maybeAutoCheckin`(v3.5.155 已测)的薄增量(一个 gate + 一个自助端点)覆盖。

## v3.5.155

**自动签到:当天登录系统 / 经 SSO 使用应用(OA)即视为签到,按签到周期,默认开、可关（用户反馈）**

用户:「某一天登录系统或使用 OA 了,则视为签到。随设置的签到周期为准,默认开启,可关闭。」

- **开关放签到配置**(shop_config `checkin_auto`,默认 '1';缺键也视为开)——与「签到周期」同处,逻辑一致。管理端「商城管理 → 积分配置 → 签到配置」新增「自动签到」勾选 + 说明;`/admin/shop/config` 收 `checkin_auto`。**不是** env,也**没做**用户级关闭(是系统设置;若要用户自助关可后续加)。
- **核心(api.js)**:`autoCheckinEnabled()` = `shopCfg('checkin_auto')!=='0'`;`maybeAutoCheckin(userId)`——静默、`try/catch` **永不阻断登录**:关了 / 签到功能整体关 / 公共账号 / 本周期已签 → 跳过,否则调既有 `performCheckin`(内部再判一次周期,双保险)。`router.maybeAutoCheckin` 导出供其它模块懒 require。
- **钩子点(覆盖"登录系统"+"使用 OA")**:① `finishLogin` 非 2FA 全登录处(密码 / 验证码 / 注册 / 组织登录);② `/2fa/login-verify` 二段完成;③ `oauth.js loginSuccess` 第三方登录;④ `passkey.js` 登录;⑤ **`provider.js /oauth/consent` 签发授权码后**(用户每次经 SSO 进应用都命中 = "使用 OA")。③④⑤ 用 `require('./api').maybeAutoCheckin?.()` 懒 require(无循环依赖)。2FA 用户在 finishLogin 只发中间态、不触发,真正触发在 /2fa/login-verify,不重复。
- 积分 / 连续签到天数与手动签到完全一致(复用 performCheckin);静默执行,下次进首页签到卡即显示"已签到"。
- ⚠️ 测试:`scratchpad/auto-checkin-test.js`(node:sqlite 复刻 shop_config/users + performCheckin/maybeAutoCheckin)11 项全过(缺键默认开、登录触发发分一次、同周期重复登录不再发、显式关不触发、关自动后手动仍可、公共账号跳过、签到功能关时自动不触发、昨签今登跨周期再签、年周期今年已签不再)。server(api/oauth/passkey/provider)`node --check` + dashboard 内联 JS 4 块解析 0 错误。dev 浏览器实测:积分配置卡「自动签到」默认勾选、说明文案、加载/保存 wire 正确、label 不换行。
- ⚠️ 真实登录 / OIDC HTTP 链路(express + better-sqlite3)本机未端到端跑;靠决策单测 + 钩子为既有全登录点的薄增量(复用 performCheckin,已测路径)覆盖。新 UI 文案英文暂回退简中(繁體逐字转),随 i18n 继续补。

## v3.5.154

**动画 第一批:页面切换 / 侧栏分组展开的克制微交互 + prefers-reduced-motion 降级（用户:进动画吧；三块的第三块）**

纯前端(dashboard.html,仅 `<style>` 内新增一段)。严格按"方正、快、不缩放不飘"的偏好做——不是花哨大动效,是让操作有即时反馈的细节。动画底子已有(toast fadeUp / 弹窗 modalPop / spinner / chevron 旋转);本批补两处最明显的空缺 + 无障碍:

- **切页淡入**:`.page.active` 原来只是 `display:block`、切页是硬切。加 `@keyframes pageIn{opacity 0→1}` + `.page.active{animation:pageIn .15s ease-out}`(goto 每次移除再加 `active` → 动画重跑)。**只动 opacity、不加位移**——避免 transform 让用户管理页 `.detail-list` 的 `position:sticky` 临时失效,也更"方正"不飘。
- **侧栏分组展开**:`.nav-group.open>.nav-group-body` 原来瞬间 `display:block`。加 `@keyframes navGroupIn{opacity 0→1 + translateY(-3px)→0}` .16s(容器内无 sticky,位移安全),展开有轻微淡入微升反馈。chevron 旋转本就有。
- **无障碍**:`@media (prefers-reduced-motion: reduce)` 把全局 animation/transition 降到 .01ms——系统开"减少动态效果"时近乎瞬时。
- ⚠️ 测试:dev 浏览器实测(静态服务 public/ + 演示超管)——首页 / 各页切换**实底渲染、不卡首帧**(`.page.active` animName=pageIn/.15s/静止 opacity=1)、分组展开 animName=navGroupIn/.16s、`.detail-list` 仍 `position:sticky top:0`(未被切页动画破坏)。
- ⚠️ 刻意没做:`<details>`/env-section 折叠体的高度平滑展开(从 display:none 动画 height 需 max-height/JS、跨多组件易碎,chevron 旋转已给了反馈);签到成功数字缩放"弹"(与方正风冲突)。后续按需再加。见 [[ui-design-preference]]。

## v3.5.153

**UI 细化 第二批:系统配置页值输入框在常见笔记本宽度被截断(79px)→ 修复（用户:系统过一遍管理端密集页/弹窗,你看着来 = B）**

纯前端(dashboard.html,仅 `.env-row` 一行 CSS)。系统过了一遍管理端主要密集页与弹窗(新建用户 / 系统配置 / 组织管理 / 应用管理 / 编辑应用),逐屏浏览器实测,大多已干净(前面 v3.5.109~146 打磨过)。找到并修掉一个真 bug:

- 🐛 **系统配置页 `.env-row` 用固定列宽 `260px 1fr 110px 36px`**,在 innerWidth=1024(常见笔记本 / 侧栏占 200px 后右栏仅 512px)下,值列(1fr)只剩 ~104px、**输入框被挤到 79px,`https://msg…`/`qwq_live…` 等值全截断看不全**(JS 实测确认)。
- 修:改成 `minmax(150px,220px) minmax(0,1fr) 96px 36px`——键列弹性(150~220)、**值列优先吃剩余空间**、状态列收到 96px、眼睛 36px。1024px 下输入框 79→133px,所有配置值完整显示(实测 + 截图确认)。宽屏下值列更宽。
- ⚠️ 其余复核结论(均实测):新建用户弹窗(两列栅格 + 必填星号 + 统一 chevron)、组织管理(两区块 + 统计 chip + 操作行 + 凭证子区)、应用管理列表、编辑应用弹窗(接入凭据区 + 复制按钮 + 端点,高但遮罩顶对齐可滚,v3.4.20.2 已修)——都干净,无需改。编辑弹窗截图"发虚"是无头测试浏览器不合成入场动画(`modalPop`)的假象,计算值 opacity:1/z:100/实底白,非真 bug。
- ⚠️ 基础层已较完善,"细化"继续做收益递减;后续若还要动,建议用户点具体糙屏。第三块为动画。见 [[ui-design-preference]]。

## v3.5.152

**UI 细化 第一批:首页签到周历条(修"今天已签=绿底绿字"contrast bug + 清爽绿光环 + 格子统一)（用户:三块逐版本做,你看着来）**

纯前端(dashboard.html,仅 `.ck-day` 3 行 CSS)。配色(v3.5.151)定稿后进入"三块(配色/UI细化/动画)"的第二块。审查基础组件 CSS 后确认:基础层(卡片/按钮/输入/弹窗/表格/徽章/复选框/滚动条/聚焦环)已被 v3.5.109~124 一路 token 化 + 方正化,相当干净;真正糙的是**具体小部件**。本批修首页每人每天都看的签到周历条:

- 🐛 **真 contrast bug**:`.ck-day.done`(绿底白字) 与 `.ck-day.today`(绿字) 同特异性(0,2,0),CSS 里 `.today` 在后 → 一个格子"今天且已签到"时拿到绿字、覆盖白字 = **绿底绿字几乎看不清**。加 `.ck-day.done.today{color:#fff;...}`(0,3,0 胜出)还原白字。
- 今天格子加清爽绿光环 `box-shadow:0 0 0 2px var(--ac3)`(原来只换边框色,不够醒目);格子 22→24px、圆角用 `--r-sm` token、加 transition。
- ⚠️ 测试:dev 浏览器实测(静态服务 public/ + 演示用户)——一二 已签(绿底白字)、三 今天带光环清楚标出、四五六日 待签、格子统一;zoom 核对光环与对齐。
- ⚠️ 基础 UI 已较完善,后续"细化"要高价值需用户点具体糙屏(管理端弹窗/密集页),逐批定向做,避免无锚全站瞎扫导致"越改越怪"(见 [[ui-design-preference]] 的教训)。动画为第三块。

## v3.5.151

**配色:浅色面从"浅绿灰"改成"清爽绿"中间档(用户反馈:现在的配色和早些时候相比总感觉怪怪的)**

纯前端(dashboard.html + setup.html 的 :root token)。主色绿 `--ac:#5A8A00` 和主按钮一直没变;真正"怪"的是**次级面色/底色**——早期 hover/选中/输入底色/徽章是鲜亮的青柠绿 `#ECFFAF`(v3.5.109 嫌刺眼调成浅绿灰 `#EEF1E8`),褪成"灰扑扑的绿",既不干净白也不明确绿。给用户渲染了 A(早期青柠绿)/B(当前灰绿)/C(清爽绿中间档)/D(更淡) 四套色板对比(每套套在真实控制台切片:侧栏选中/卡片/主次按钮/聚焦输入/表格行/徽章),**用户选 C**。

- `--sf2:#EEF1E8 → #F0F7DC`、`--sf3:#F3F5EE → #F5FAE6`、`--sf4:#F8F9F4 → #F9FCEF`、`--ac3:#E9F0D6 → #DFEEBF`。有绿身份但不扎眼。
- dashboard + setup 共用这套 token,一起改;**login.html 是另一套明暗双主题模型**(用 `--left-bg`/`--accent-glow`,不涉及这几个 token)不动;**清新(se)皮肤**(v3.5.137)有自己的配色、作用域 `html[data-skin="se"]` 隔离,不碰。
- ⚠️ 测试:dev 浏览器实测(静态服务 public/ + 演示超管)——侧栏选中项/徽章/统计卡/实名卡均为清爽绿、干净不脏不刺眼、无回归;控制台仅既有 `renderUserDeletionSection`/`renderUserSiblings` 的 dev-mock 缺口报错,与本版无关。
- ⚠️ 这是"三块(配色/UI细化/动画)分版本逐个做"的**第一块**;接下来 UI 细化、再动画。见 [[ui-design-preference]]。

## v3.5.150

英文翻译补全：此前英文只做了字典里命中的一小部分（约 600 条），大量用户/管理端界面英文模式下回退简中。本版把网页端**实际出现的干净中文 UI 串逐条翻成英文**。

- 新增 `public/i18n-en.js`（2723 条英文补充字典，`I18N.addDict` 加载），7 个页面都在 `i18n.js` 之后引入。繁體不受影响（一直是逐字转、全覆盖）。
- 覆盖截图点名的缺口：首页签到 / 近期登录 / 应用管理 / 授权页 / 账号设定 / 积分商城 / 门禁 / 管理端统计·等级·门禁·API·审计 / SCIM / 后端返回文案等。
- 修授权页语言切换器被全局 `button{flex:1}` 挤成竖排（i18n.js 的 `.lang-switch .lang-opt` 加 `flex:0 0 auto;width:auto` 覆盖）。
- 修签到条周几：字典里「一→One、日→day」会把周几条渲染成「One Two…day」——把这 7 个单字从字典排除，签到条按语言出 M/T/W 并标 `data-i18n-skip`。
- 首页等高可见**插值串**（用户 Lv.x / 连续签到第 x 天 / 近 x 天共 y 条 / 共 N 人 / 排行榜）改用 `t('…{n}…')` 占位翻译。
- iOS `Localization.swift` 重新生成（合并 i18n-en.js，EN 3349 条），iOS 英文同步补全。
- ⚠️ 仍为简中：带 `${}` 的其它插值串（需逐处改 `t()`，已改高可见几处）；对外短信/邮件正文（独立子工程）。

## v3.5.149

多语言第三步:把三语(简体 / 繁體 / English)**做进 iOS 原生 App**。承接 v3.5.147/148 的网页端，架构沿用「key = 简中串本身;繁體=运行时简→繁;英文=逐条字典」。

- **新文件 `ios/QWQSSO/Localization.swift`**(由脚本从 `public/i18n.js` 自动生成,单一数据源):`Loc` 单例 `@Published lang`(UserDefaults 持久化 + 首次按设备语言猜)、`s2t()`(移植 S2T 逐字表 2441 对 + TW_PHRASE 58 词,清理了 web 表里 2 处 mojibake)、`L()`/`t()`、`LangPicker` 分段切换器。
- **新文件 `ios/QWQSSO/LocalizationIOS.swift`**(手维护):373 条 iOS 专属英文词条,补 web 字典没有的门禁/保管库/打印/设备/组织成员等界面文案。
- **语言切换**:`RootView` 观察 `Loc.shared` + 顶层 `.id(lang)` → 整树重建 → 所有 `L(...)` 重新求值(镜像 web「重新遍历」的简单);当前 tab 由 `@AppStorage` 持久化、重建后不丢。「我的」页加语言选择器,登录前的「我的网域 / 登录」页也随整树切换。
- 30 个 Swift 文件里 **555 处中文串包成 `L(...)`**(Swift 感知 codemod + 无损反向校验保证只在整串两侧插 `L(` 和 `)`);排除逻辑比较 `.contains("已签到")`;修了 codemod 误把 enum raw value `= "密码"` 包成 `= L(...)`(编译不过)→ 还原纯字面量、改在显示处 `Text(L($0.rawValue))`;平台名映射从 `static let` 改计算属性(否则 L() 冻结在首次访问语言)。
- **英文覆盖 439/439 静态串、0 回退**;34 处带 `\(插值)` 的串英文回退简中(繁體仍逐字转),同 web 已知限制。短信/邮件正文本地化仍为独立子工程。
- ⚠️ 本机 Windows 无 Swift 工具链,iOS 靠 GitHub Actions(macos-15)云编译验证。已做静态保障:生成/包裹文件代码级括号平衡、字典无重复键(否则运行时崩)、繁體转换与英文覆盖脚本校验。真机交互需装包确认。

## v3.5.148

多语言第二步:把三语(简体 / 繁體 / English)**铺满整个网页端**——控制台 dashboard + 全部公开页(安装向导 / 授权确认 / 登录成功 / 访客通行码 / 门禁终端)。承接 v3.5.147 的登录页。

- **全部网页可切语言**:控制台在账号菜单加「语言 / Language」切换器;各公开页右上角切换器。记住选择、跟随浏览器语言。
- **繁體对任意中文逐字转=全站全覆盖**(含动态渲染内容、服务端返回的报错文案);**English** 按字典翻译(导航 / 菜单 / 常用按钮 / 字段已覆盖,较深的页面标签暂回退简中,随版本补齐)。
- **服务端返回、显示在网页里的文案**(toast / 弹窗 / 行内报错)由前端翻译器自动翻译,无需改后端;繁體完整,英文按字典。
- **安全**:翻译器只碰含中文的文本节点,不动邮箱 / UID / 令牌等 ASCII 数据;「请输入『X』确认」类短语已保护,繁體下仍显示简中原短语、不会让确认失配。
- ⚠️ **未做(后续)**:iOS App 的 Swift 文案(需独立本地化 + 云编译验证);对外发送的**短信 / 邮件正文**(取决于收件人语言 + 服务商已审核模板,属独立子工程)。

## v3.5.147

多语言第一步:新增 **简体中文 / 繁體中文 / English** 三语支持(此前全站只有简体)。本版先上**基建 + 登录页**,后续版本逐步铺到控制台、后端文案与 iOS App。

- **登录页可切语言**:右上角「简体 / 繁體 / EN」切换器,记住选择,首次按浏览器语言自动选。
- **繁體**由简→繁自动转换生成(含台港用词,如 資訊/影片/軟體/登入/使用者),近乎全覆盖;**English** 用逐条字典翻译。
- 新增 `public/i18n.js`(各页共用的翻译引擎),只翻界面文字,绝不翻用户数据和代码。
- ⚠️ 控制台(管理端)、后端返回的提示文字、iOS App 的多语言为后续版本。

## v3.5.146

重做管理端侧边栏分组的视觉层级(用户反馈:分类分的不明显、看着累、不好管理)。纯前端,仅 `public/dashboard.html`,结构与逻辑不动。

- **分类成块**:每个分类之间加细分隔线,一眼看清分块。
- **分类标题更像标题**:展开时图标变主色、文字加深、箭头旋转——一眼看出当前展开的是哪一类。
- **条目挂在分类下**:组内条目缩进 + 左侧导轨线,明确从属于上方分类;选中项用底色 + 左侧主色条标记。
- 收起的分类是干净的扁平行;移动端抽屉不受影响;清新皮肤 / 深色模式通用。

## v3.5.145

新增 SCIM 2.0 服务器 —— 外部身份源（Okta、Microsoft Entra、HR 系统，或任何支持 SCIM 的产品）用**标准协议**把用户 / 组自动同步进来。

- **自动开 / 关账号**：IdP 那边新增一个人 → 自动在 QWQ SSO 建号；离职 → 自动停用(deprovision)；改资料 / 改分组成员都实时同步。不用对接各家私有通讯录接口。
- **怎么接**：对接方填一个 Base URL `{你的域名}/scim/v2` + 一枚 Bearer Token（在控制台「SCIM 同步」里生成，仅超级管理员可建，令牌只显示一次）。
- **标准覆盖**：Users / Groups 的增删改查 + 过滤 + 分页 + PATCH（含 active 停用），发现端点 ServiceProviderConfig / ResourceTypes / Schemas 齐全。
- **映射**：SCIM User ↔ 平台用户；SCIM Group ↔ 用户标签（可叠加，组成员会随 OIDC `org` scope 下发给应用）。DELETE 用户 = 停用（账号与历史保留，可恢复），不物理删除。

## v3.5.144.1

新增应用弹窗补上「ID Token 签名算法」选项。

- 之前只有**编辑**应用时才能选 HS256 / RS256，新建弹窗漏了——集群登录（kube-apiserver 等只认 RS256 + JWKS）得先建再编辑，容易漏。
- 现在新建应用时就能直接选 RS256。后端本就支持，纯前端补齐。

## v3.5.144

API 密钥：新增「签名调用」模式 —— 比 IP 白名单更强的防泄露手段。

- **密钥不上线**：开启签名后，每次请求用签名密钥对「方法+路径+时间戳+随机数+请求体」算 HMAC-SHA256，密钥本身**永不随请求发送**。
- **无法重放**：签名绑定时间戳窗口 + 一次性 nonce，泄露的日志 / 代理缓存里拿到的签名用不了第二次。
- **三种模式**：仅 Bearer（默认，存量密钥零变化）/ 允许签名（两者都收）/ **强制签名**（不收 Bearer，泄露日志也拿不到可复用凭据）。
- 创建 / 轮换 / 重设签名策略时给出签名密钥 + 调用示例；列表可查看签名密钥、随时改签名策略。
- 为什么不做客户端证书（mTLS）：Zeabur 反代在前面终结 TLS，应用拿不到客户端证书无法强制校验，装样子无益；「两端各生成一半互换」安全性也不比「服务端生成一把强随机」更强——签名调用才是本质升级。

## v3.5.143

API 密钥：补齐「按用途快速授权」+「定期轮换」，对接凭据不再一发了之。

- **用途预设一键签发**：新建密钥时选一个用途（HR 对账只读 / 账号管理 / 积分商城运营 / 门禁终端 / 设备台账 / 实名核验 / 组织同步 / 审计日志 / 全部只读），自动勾上对应权限，不用逐项挑。
- **轮换周期策略**：每把密钥可设轮换周期（30/60/90/180/365 天），到期在管理端提醒；可选「到期后拒绝调用」做**强制轮换**。
- **一键轮换**：点「轮换」即生成一把权限 / 可信 IP / 周期完全相同的新密钥，旧密钥立即失效，替换成新值即可，历史永久可查。
- 顶部到期提醒横幅 + 每把密钥的轮换状态一目了然。删除实名（users:kyc）等高危权限仍需超级管理员单独授予。

## v3.5.142

登录跳转策略：第三方「用 QWQ SSO 登录」校验通过后怎么跳回应用，现在可按**应用 / 登录主体 / 场景 / 凭证分类**自定义。

- **四种模式**：直跳（去中间页、自动授权）/ 倒计时后自动跳（秒数可配）/ 需用户确认 / 强确认（先重新验证密码或动态码再跳）。
- **四个条件**：应用、登录主体（组织成员）、场景（首次授权 / 已授权再登 / 从控制台发起 / 任意）、凭证分类（账号密码 / 验证码 / 第三方 / Passkey / 任意）。按优先级从小到大匹配，第一条命中生效；**都不命中则沿用原行为**（已授权直通 / 首次需确认），所以不配规则时表现不变。
- 强确认是**服务端强制**的安全闸门：命中 reauth 的应用，没有通过重新验证就拿不到授权码，直接 POST 也绕不过。
- 管理端「应用与接入 → 登录跳转」（仅超级管理员）可视化增删策略。

## v3.5.141

系统配置页：把语义受限的裸文本框升级为开关 / 下拉 / 数字框，不用再手敲值。

- **开关（14 个）**：各 `*_ENABLED`（注册 / 改密 / 忘记密码 / 验证码建号 / 三方建号 / 我的设备 / 日志导出）、水印启用 / 烧录、自托管更新、允许删实名、实名认证开关 → 拨动开关，带「已开启 / 已关闭」实时状态；fail-open 项默认开、fail-closed 默认关。
- **下拉（5 个）**：UID 生成方式、邮箱域名策略、运行环境、火山 / 阿里云实名模式 → 枚举下拉（空值选中后端默认）。
- **数字框（25 个）**：各有效期秒数 / 天数 / 位数 / 页数 / 字号 / 透明度 / 角度等 → 数字输入框，带范围约束。
- 自由 / 混合语义字段（水印范围、应用内自动登录列表、颜色、租户、区号等）与密钥一律保持文本不动；密钥的打码三道防线不受影响。
- 保存时：开关 / 下拉 / 数字框没被改动就不提交，避免把显示的默认值当新值写回。

## v3.5.140

管理端菜单从 26 个平铺 tab 收进 7 个可折叠分组，减少视觉杂乱与来回跳转。

- **26 个管理菜单 → 7 个分组**（纯前端 `dashboard.html`）：身份与组织 / 账号治理 / 应用与接入 / 门禁与设备 / 运营内容 / 日志与审计 / 系统设置。
- 按钮 `id`/`onclick` 一个不动，`goto`、权限门、标题映射、锁定、刷新恢复全部照常，零功能改动、可回退。
- 首屏只展开**当前页所在组**，其余收起；点组头展开/收起并记忆（localStorage `sso_nav_open`）；切换页面自动展开其所在组，相关兄弟页一键可达。
- 组织 / 限权管理员：组内按钮全被隐藏的分组整组自动收起。
- 本版只做分组收纳，所有页面原样保留（没有把页面合并成带内部 tab 的超级页）。

## v3.5.139

修复「导入全站数据后凭据失效 + Passkey 失效」+ 新增「配置体检」+ 细化用户管理 / 账号详情。

- **修复 Passkey 导入后用不了（`Unexpected authentication response challenge`，一个浏览器校验失败、一个点不动）。**
  Passkey 的一次性 challenge 以前存在 express-session（内存 MemoryStore + `SESSION_SECRET` 签名的 cookie）里——
  恢复/重启会清空内存、换 `SESSION_SECRET` 会让旧 cookie 失效、多实例之间也不共享，于是「下发 challenge」和「校验 challenge」
  对不上。现在改为**存库**（新表 `webauthn_challenges`，和 `oauth_states` / `otp_store` 同款短时一次性令牌，10 分钟过期），
  校验时用「浏览器实际签的那串 challenge 是否是我们刚下发过的」来判断（`@simplewebauthn` 的函数式 `expectedChallenge`），
  一次性消费防重放、注册 challenge 绑定本人。无 session 依赖 → 恢复/重启/换密钥/多实例都不丢。
- **修复一个真实 bug：导入全站数据后，企业微信企业 ID、消息分发密钥等凭据要再重启一次才生效。**
  根因是启动顺序：`index.js` 的 `loadEnvFromDb()` 在 `require('./db')`【之前】就把环境变量读进 `process.env`，
  而换库（`applyPendingRestore`）发生在 `require('./db')` 时——于是读到的是旧库 / 全新库的配置，导入库里的凭据没进进程。
  症状：管理端「系统配置」显示凭据都在（直接读库），但企业微信登录报「企业 ID 丢了」(`wecom_not_configured`)、
  发短信静默走回「只打印不下发」(`message.isConfigured()` 读 `process.env` 为空)。现在换库后会立即把导入库的
  `env_config` 重新注入本进程（覆盖旧值、但绝不覆盖平台/容器环境变量；旧库独有、导入库没有的键则清掉），无需二次重启。
- **新增「配置体检」**（数据备份页，仅超管）：逐项对比「库里 env_config」与「本进程真正生效的 `process.env`」，
  标出 ✓ 生效 / ⚠ 库里有·未生效（重启后即可）/ ✗ 半配置（丢字段，需补填）/ — 未配置。覆盖核心密钥、消息分发、
  13 个三方登录、5 家实名认证。导入后看一眼就知道哪些凭据没回来，不必逐个功能试才发现。只回布尔与键名，绝不下发密钥明文。
- **细化用户管理 / 账号详情（太繁杂）**：用户管理页统计卡收紧、「近 7 日新增」趋势图改为默认折叠（减少首屏噪音）；
  账号详情去掉与「实名认证」区重复的「真实姓名」行，并把次要分区（授权应用 / 分组·标签 / 联系方式 / 外部通讯录）
  收进默认折叠的分区，常用分区（基本信息 / 实名 / 所属组织 / 登录方式）保持展开，长长的一竖条清爽很多。纯前端，功能不变。

## v3.5.137 — 控制台界面风格切换：新增「清新」风格（StackEnigma / Zeabur 设计系统，Apache-2.0）

给控制台（`dashboard.html`）加可切换的界面风格。风格 1「经典」= 现有方正风（默认）；风格 2「清新」= 基于 Zeabur 开源设计系统的 StackEnigma 外观（草绿主色、Geist 字体、12px 圆角卡片、上下渐变按钮、侧栏当前项抬起白胶囊、柔和阴影）。实现为 `html[data-skin="se"]` 作用域换肤：dashboard 已高度 token 化，主体靠在该选择器下重映射 `--sf/--bd/--ac/--r-*/--sh-*` 等 token，再给按钮渐变、侧栏胶囊、字体做签名级 class 覆盖——完全不影响风格 1。切换器在账号菜单里（经典 | 清新），写 `localStorage.sso_skin`，首帧前应用、刷新不闪。另按反馈调整：圆角收紧一档（卡片 10 / 控件 5 / 徽章 4，不再整圆）、页内按钮放大到 34px、section tabs（`.tabs`）由下划线式改为分段条（灰底轨道 + 当前项抬起白胶囊）。清新风格另带**深色模式**（StackEnigma 深蓝底 + 蓝主色），切换器加「配色：浅色/深色/跟随系统」一行（仅清新风格显示）；`data-theme` 只在清新风格下写、经典风格始终浅色不受影响。本版仅控制台；登录页等后续再做。署名见 `THIRD-PARTY-NOTICES.md`。

## v3.5.136 — 插件系统 v2：第三方登录钩子 + 插件注册上游 OIDC 提供方 + 注入管理面板 + 插件市场

- **第三方 OAuth 登录钩子**：微信/飞书等第三方登录成功也触发 `login.success` / `login.token`（2FA 用户的最终签发点暂未接）。
- **插件注册全新上游 OIDC/OAuth 登录提供方**：插件 `sso.authProvider(key, {...})` 即可接入任意标准 OIDC/OAuth2 上游 IdP；登录页出现「其它登录方式」按钮，用户点按走通用授权码流（`/auth/ext/<key>` → 上游授权 → 回调建号/绑定/登录）。
- **插件注入管理端面板**：插件 `sso.adminPanel({title, render})`，左侧菜单多一项，面板 HTML 由插件服务端生成。
- **插件市场**：内置 5 个示例插件一键安装（改 OIDC 声明 / 登录 Webhook / 自定义落地页 / 通用 OIDC 登录提供方 / 示例管理面板）；支持从 https URL 导入源码审阅后安装。
- 🐛 修 v3.5.135 的安装崩溃：`validate` 的临时注册表漏了 authProviders/panels，装 auth-provider / 面板类插件会 TypeError。
- ⚠️ 测试：引擎 16 项单测（authProvider/mapUser/面板渲染/市场/杀手锏）+ 全量语法 + dev 浏览器实测登录页按钮 / 市场 / 面板注入。

## v3.5.135 — 插件系统 v1：管理端导入模块、注册钩子、扩展 / 修改已有行为

- 管理端「插件」页（仅超管）可导入一段插件代码，**热加载**后注册钩子，改写 / 扩展系统行为：改写 OIDC 声明（`oidc.claims`）、登录副作用与改写 SSO 令牌（`login.success` / `login.token`）、注册自定义页面 / 接口（`/ext/<插件id>/*`，比如自定义跳转页）。改源码 / 配置 / 启停都即时生效，无需重启。
- ⚠️ **插件以完整服务端权限运行**（WordPress 式，等同你亲自写的后端代码）——只装你自己编写 / 审阅过的插件。护栏：仅超管可装、每插件开关、坏插件自动跳过并显示错误、不崩主进程；终极恢复 `PLUGINS_ENABLED=off` + 重启全禁用。
- 新文件 `server/plugins.js`（自建表 + 落盘 require + 钩子注册表）、`PLUGINS.md`（开发指南）。
- ⚠️ 测试：引擎 20 项单测（真 plugins.js，node:sqlite 替身）+ 全量语法 + dev 浏览器实测插件页。当前已接密码 / 验证码登录与 OIDC 声明；第三方 OAuth 登录、注册新上游 IdP 待后续。

## v3.5.134 — 访问前缀门：整个人机界面藏在保密路径后 + 可关端口（仅本机）

- 管理端「关于 → 访问控制」（仅超管）可设一个保密前缀：不知道的人访问任何页面都只看到 **404**；知道的人访问 `你的地址/<前缀>` 即可进入（种一枚签名门票 cookie，之后正常用）。前缀随时可改 / 随机 / 关闭，改完当前管理员自动拿新票不会被锁外面。
- ⚠️ 为不影响第三方登录，**机器对接端点始终对外可达**：OIDC `/.well-known/*`、`/oauth/*`、OAuth 回调 `/auth/*`、开放 API `/api/v1/*`、`/api/public/*`、设备 / 打印代理。门禁只藏登录页 / 控制台 / 安装页 / 控制台 API。进入后地址栏是正常路径（非一直带前缀）。
- 可选「关闭端口访问」：重启后只监听 `127.0.0.1`，外部完全不可达；进不去面板需 SSH 改库 `UPDATE env_config SET value='0' WHERE key_name='ACCESS_PREFIX_CLOSED'` 后重启。
- 新增 `server/gate.js`（纯逻辑，HMAC 签名门票 + 机器端点放行白名单）。
- ⚠️ 测试：gate 24 项单测 + 中间件接线 mock 9 项 + 全量语法 + dev 浏览器实测访问控制卡。开门禁前请先完成第三方域名验证文件校验（根路径文件也会被门禁）。

## v3.5.133 — 自托管友好：密钥首启自动生成 + 向导可填 + 默认端口 11451 + 文档去 Zeabur 中心化

- **全新部署无需预设任何密钥 / 域名环境变量**：`JWT_SECRET`/`SESSION_SECRET` 首次启动自动生成强随机值并持久化到库（env 或库里已有则绝不覆盖）；`BASE_URL` 向导自动探测当前访问地址预填，运行时也按请求域名兜底。
- 向导「站点配置」加「高级设置（密钥）」：可自定义 JWT / 会话密钥或点「随机生成」，留空即沿用自动生成的值。
- 自托管默认端口从 3000 改为 **11451**（平台注入 `PORT` 时以其为准）。
- 文档口径从「Zeabur 专属」改为**通用容器化面板导入**（Render / Railway / Fly.io / 自建 Docker / Zeabur 等步骤一致：挂 `/data` 卷 + `DB_PATH`、访问 `/setup`），Zeabur 模板降为可选；补「从旧部署迁移＝导出备份→新平台→从备份恢复」指引。
- ⚠️ 测试：ensureSecrets 逻辑 9 项单测 + 4 文件语法 + setup.html 内联解析 + dev 浏览器实测向导。microsoft/qq 的 OAuth 回调地址仍需配 `BASE_URL`（必须与服务商注册一致）。

## v3.5.132 — 安装页「从备份恢复」改弹窗 + 恢复前配置复核

- 从备份恢复面板从内联展开卡片改为**弹窗**（遮罩 + 居中卡片 + × / 点遮罩关闭）。
- 校验通过后新增「恢复后配置复核（可选）」：**站点基本**（BASE_URL/SITE_NAME/NODE_ENV）+ **消息分发凭证**（QWQ_MESSAGE_URL/KEY/SMS_GROUP/EMAIL_GROUP）预填备份里的值；改了导入值的字段要勾选「确认覆盖」（强确认），密钥留空＝保留备份里的值。底部「应用改动并恢复 / 跳过，直接恢复」两条路。
- 改动作为一次性 env override 跟着恢复重启落地（`<库>.post-restore-env.json` 标记，开库后按**白名单**应用再删），而不是恢复后重开免鉴权的安装向导。
- 后端：`backup.js` 加 `readRestoreConfig`（只读暂存库取白名单 env，密钥只回是否已配置）/ `stageRestoreEnv`（按白名单写标记）；`db.js` 开库后 `applyPostRestoreEnv`（硬编码白名单二次过滤，伪造键绝不入库）；`setup.js` stage 返回 config、apply 收 overrides。
- ⚠️ 测试：18 项单测全过（白名单过滤、密钥留空跳过、落地删标记、伪造键不入库）；setup/backup/db 语法 + setup.html 内联 JS 解析通过；dev 浏览器实渲染弹窗开关 / 复核预填 / 强确认拦截 / 带 overrides 与跳过两条路。存储桶恢复仍是直接恢复、无复核。

## v3.5.131.3 — 删掉死按钮「全部分类 ▾」（onclick 调未定义的 showCategoryMenu）

- 应用市场搜索栏有个静态按钮 `<button id="category-btn" onclick="showCategoryMenu()">全部分类 ▾</button>`，但 `showCategoryMenu` 全文从未定义——点一下就 `ReferenceError: showCategoryMenu is not defined`。
- 是早期「下拉选分类」设计的遗留：v3.4.44 起应用市场的分类筛选已改由 `renderMarket()` 在网格顶部渲染分类 chip（`_marketCat` 过滤，和商城分类同一套路），这个旧按钮被取代后没删、函数也没写。删掉整个按钮即可——分类筛选不丢（chip 承担），`category-btn` 这个 id 无任何 JS 引用。
- ⚠️ 测试：静态扫描「内联 handler 调用未定义函数」全文 685 个 handler / 636 次调用，删除后 0 处未定义（`not` 是 `:not()` CSS 选择器误报）；两个内联 `<script>` 块解析 0 错误。纯前端 bug 修复。

## v3.5.131.2 — 修全新数据库首次启动即崩溃（`no such column: print_queues`）

- 现象：全新部署（数据目录为空）启动时 `server/db.js` 报 `SqliteError: no such column: print_queues`，进程退出、反复重启（CrashLoopBackOff）。
- 根因：`devices` 的 17 条补列 ALTER（MDM 纳管 / 多传输 / Apple MDM / 设备认领 / 打印队列）与 `oauth_subjects` 的 2 条打印补列写在**建表语句之前**。已有数据库表早就在，ALTER 照常生效，所以线上老库没事；全新数据库首次启动时表还不存在，ALTER 被 `catch(_) {}` 静默吞掉，随后 `prepare('UPDATE devices SET print_queues=…')` 引用不存在的列直接抛错。与 v3.3.0 修过的是同一类问题。
- 修：把这 19 条 ALTER 挪到对应建表之后；`shop_goods` 在 `api.js` 里才建表，其 `category` 列在全新库上同样缺失（新建商品会失败），建表后补一次。
- ⚠️ 测试：用 node:sqlite 模拟 better-sqlite3，在全新空库上加载 `db.js`——修复前复现 `no such column: print_queues`，修复后加载成功且 `devices` / `oauth_subjects` 的新列齐全；对已有库二次启动同样正常。脚本检查所有 `ALTER TABLE` 都位于其建表之后（`shop_goods` 例外，建表在 api.js，已补）。

## v3.5.131.1 — 修 7 处 `ic(org)` 漏引号导致 ReferenceError

- 本会话 emoji→小图标扫荡（v3.5.114+）时把 🏢 组织图标写成 `ic(org)`（裸标识符），但 `org` 未声明——读取即抛 `ReferenceError: org is not defined`，让所在渲染路径整段中断。与 v3.5.121 已修的 `ic(external)` 同类。
- 受影响 7 处：公共账号会话横幅 `showPublicSessionBanner`、实名认证卡 `renderKycCard`、组织列表、成员部门徽章、公共账号弹窗 `openPubAccounts`、公共账号切换器列表（2 处）。统一 `ic(org)` → `ic('org')`（sed，`ic(org)` 为唯一字面量，不误伤 `switchToPublic(`）。
- ⚠️ 测试：浏览器实测修复前 `ic(org)`/`showPublicSessionBanner()` 均抛 `ReferenceError: org is not defined`，修复后横幅正常运行且渲染出 `<svg class="ic">`；全文 0 残留 `ic(org)`、`ic('org')` 共 9 处；内联 JS 解析 0 错误。纯前端 bug 修复。

## v3.5.131 — 空状态配图标：按文案关键词给 emptyState 补淡色小图标

- 承接 v3.5.130 的空状态基建，给列表空状态补上顶部 22px 淡色小图标（`emptyState` 第二参），更友好。
- node 按文案关键词→图标映射（Passkey/凭证→key、备份→download、分组/成员→users、同步源→sync、门→door、打印→printer、伙伴→link、访客码/兑换券→ticket、人脸→user、卡/核验员→idcard、设备→laptop、奖励→gift 等）给 45 处补第二参；「还没有授权（授权页）」无合适关键词保留文本型。
- ⚠️ 正则只匹配单参调用，不重复命中；含单引号的文本不误配。
- ⚠️ 测试：内联 JS 解析通过（0 错误），grep 确认 45 处带 `, 'icon')`；浏览器实渲染核验 `.empty-state`（虚线框/浅底/方角/居中淡字 + 22px 淡图标、文本型无图标）通过。纯前端。

## v3.5.130 — 空状态统一：列表为空占位换成 .empty-state 组件

- 全站列表「暂无 / 还没有 xxx」原是零散的裸 `<div style="color:var(--txd)">文本</div>`（样式各异），统一成 `.empty-state` 组件：居中虚线框 + 浅底 + 淡字 + 圆角 + 可选小图标。
- 新增 CSS `.empty-state` + JS 助手 `emptyState(text, icon)`；node 正则把单引号字面量里的列表空状态 div 批量换成 `emptyState('文本')`，共 46 处、0 残留。
- ⚠️ 只命中真·列表空状态（引号包裹的 `<div>` 字面量 + 含「暂无/还没有」）；散文提示 💡、toast、带动态拼接 `+ esc()` 的都不误伤（干跑 46 条逐一核对）。本批文本型，icon 形参已留好供以后加图标。
- ⚠️ 测试：内联 JS 解析通过（0 错误），替换 46 / 残留 0。纯前端。

## v3.5.129 — emoji→小图标收尾：导出 / 发送按钮箭头前缀统一

- dashboard 散落 chrome emoji 已基本收尽，本版收 3 个箭头前缀动作按钮：「↓ 导出 CSV」/「↓ 导出 .env」→ download、「▶ 发送请求」→ send（与备份导出图标对齐，复用现有图标）。
- ⚠️ 保留：`▾`/`▸` 下拉/折叠箭头（功能性几何符、部分 JS textContent 动态设）；标准页（login/setup 等）emoji 多为 hero 品牌图 / 头像 / 功能身份图标 / 状态标，且无 ic() 助手，保留。
- 至此 emoji→小图标扫荡（v3.5.114/116/121/125~129）基本完成：dashboard 按钮 / 卡头 / 列表名 / 弹窗头 chrome emoji 全部换成统一描边小图标（图标库 46 个），保留 hero / 数据字段 / 散文 / 状态标 / 几何符。
- ⚠️ 测试：内联 JS 解析通过（0 错误），grep 确认本批 3 处目标清零。纯前端。

## v3.5.128 — emoji→小图标续：弹窗头 accent / 会话横幅 / 商城 CTA / 认证时间 / 组织密码 badge

- 承接 v3.5.127 继续收 chrome emoji，主要是弹窗头部装饰图标（同 v3.5.126 公告头模式）。`ICON_PATHS` 加 `cart`（购物车）。
- 弹窗头：API 密钥 🔑→key、新增商品 🎁→gift、申请接入新应用 / 新增应用 📦→apps、页脚项目 📄→file。
- 其它：组织会话横幅 🔒→lock、首页「前往积分商城」CTA 🛒→cart、KYC 认证时间 🕐→clock、组织成员「已设组织密码」badge 🔑→key、Passkey 行首 🔑→key。
- ⚠️ 跳过：等级编辑弹窗 lm-icon 📝（JS 设成该等级 badge 数据）、兑换结果弹窗 cam-icon 🎁（hero 装饰），保留。
- ⚠️ 测试：内联 JS 解析通过（0 错误），grep 确认本批 10 处目标清零、cart 就位。纯前端。至此全站明显散落 chrome emoji 基本收尽。

## v3.5.127 — emoji→小图标续：等级 tab / 组织高级配置 / 门禁门名 / 设备领取码

- 承接 v3.5.126 继续收 chrome emoji。`ICON_PATHS` 加 `gear`（齿轮）。
- 转换：等级管理「普通用户/管理员」tab 👤🛡️→user/shield、组织「本组织高级配置」⚙️→gear、门禁门名 🚪→door、线上电子门 🖥️→laptop、设备「生成领取码」🎫→ticket。
- ⚠️ 跳过 `dir-dup-title`「⚠️ 企业微信重复账号」（JS 用 textContent 动态改写、SVG 放不进 + 语义警示符）与句子里的 📁 文件夹标签，保留。
- ⚠️ 测试：内联 JS 解析通过（0 错误），grep 确认本批 6 处目标清零、gear 就位。纯前端。

## v3.5.126 — emoji→小图标续：账号设定 / 公告 / 富文本工具栏 / 备份导入导出 / 备忘录附件簇

- 承接 v3.5.125 继续收 chrome emoji。`ICON_PATHS` 加 8 个：`camera` / `download` / `upload` / `mail` / `image` / `video` / `megaphone` / `attach`。
- 转换：账号设定「App 审批 / App 实时确认码」📱📲→phone、「实时确认」🔐→lock、「恢复码」🔑→key、重置密码「发送邮箱/短信验证码」📧📱→mail/phone、公告弹窗头 📢→megaphone、富文本工具栏（公告 + 文档）「链接/图片/视频」🔗🖼🎬→link/image/video、身份核验「扫码核验」📷→camera、「短信区号通道」📱→phone、数据备份「导出全部数据/导入恢复」⬇️⬆️→download/upload、备忘录附件「附件数/查看/下载」📎📕📄→attach/file。
- ⚠️ 判定沿用：只换散落 chrome emoji，保留 KYC 🪪 hero、`icon:` 数据字段、👁🙈 眼睛开关（双态切换）、散文 ⚠️💡、✓✗ 状态标。
- ⚠️ 测试：内联 JS 解析通过（2 块 0 错误），grep 确认本批 21 处目标 emoji 清零、8 个新图标就位。纯前端。

## v3.5.125 — emoji→小图标续：跨域联邦 / 门禁访客 / 我的设备簇 + 修 ic(external) 漏引号

- 承接 v3.5.114/116/121 的 emoji→`ic()` 小图标，收点名剩下的**跨域联邦 / 门禁访客 / 我的设备**簇 + 几个明显按钮。`ICON_PATHS` 加 3 个：`pin`（定位针）/ `send`（纸飞机·推送）/ `ticket`（领取码）。
- 转换：联邦伙伴名 / 伙伴应用头 🔗→link、推送 📤→send、访客名 👤→user、我的设备「领取码 / 最近定位 / 锁定 / 定位」🎫📍🔒→ticket/pin/lock/pin、商城券丢弃 🗑→trash、移到文件夹 📁→folder、一键更新 🔄→sync、分组/组织管理员弹窗头 👤🛡️→user/shield、联邦「生成 / 加入跨域码」⚡📥→bolt/import。
- 🐛 **顺带修**：v3.5.121 把「打开 / 切换使用 ↗」按钮换成 external 图标时 **6 处全写成 `${ic(external)}`（漏引号）** → `external` 非变量、`ic(undefined)` 返回空串 → 这些按钮的外链图标一直没显示。全局修为 `ic('external')`。
- ⚠️ 判定沿用：只换散落 chrome emoji，保留 `icon:` 数据字段、`<option>` 里的 📁、散文 ⚠️💡、✓✗ 状态标、大 hero 图、MDM 命令图标、状态徽章。其余各页仍有 chrome emoji，后续逐页收。
- ⚠️ 测试：内联 JS 解析通过（2 块 0 错误），grep 确认目标 emoji 清零、6 处 `ic(external)` 全修、新图标就位。纯前端。

## v3.5.124 — 全局细化：行内代码 / 代码块统一样式（UI 细化）

- 全站 `<code>`（API 端点、env 变量名、scope、UserId 等，约 41 处）原来是**浏览器默认裸等宽字**、无底无框 → 统一成**方正浅底代码片**（`--sf2` 浅底 + 1px 细框 + 3px 圆角 + 等宽 + `break-all` 防长串溢出），`<pre>` 代码块同款。
- 用**元素选择器**（`code{}`/`pre{}`），特异性最低 → 已有的具体样式（`.api-base-url code` 绿色、scope 芯片白底、密钥展示框等）**照旧优先**，只给「散文里没样式的裸 code」补上芯片感。实测注入一段 prose 里的 `<code>` 命中新样式；scope/密钥芯片保持原样。
- dashboard / login(1) / setup(5) 三页各按 token 加，一致。
- ⚠️ 测试：dev 浏览器实测——plain `<code>` 命中 `--sf2`/3px/细框、`.api-base-url code` 仍绿、scope 芯片仍白底；三页 UTF-8 + dashboard 内联 JS 解析通过。纯 CSS。

## v3.5.123 — 全局细化：细滚动条 + 品牌色文本选中（UI 细化）

- 系统默认的粗滚动条在精致 UI 里很突兀 → 全站换成**细滚动条**（9px、透明轨道、`--bd2` 柔灰拇指 + 2px 透明内边、hover 变深、`border-radius:3px` 方正感），`scrollbar-width:thin` 兼顾 Firefox。
- 文本选中 `::selection` 换成**品牌色淡底**（dashboard `--ac3` 浅绿 + 深字；login 用 `--accent-glow` 半透明、setup 用 `--ac3`，各自主题安全）。
- 纯 CSS、一块搞定、零逐站风险，dashboard / login / setup 三页一致。
- ⚠️ 测试：dev 浏览器确认 `::-webkit-scrollbar-thumb` 与 `::selection` 规则已应用、滚动容器（nav-scroll / content）在、用户列表正常；三页 UTF-8 + dashboard 内联 JS 解析通过。
- ⚠️ 空状态（「还没有 xxx」约 90 处）文案与结构各异、还混着 uiAlert / 说明性文字，不能一刀切替换 → 本版未做，留作后续按页定向处理。

## v3.5.122 — 统一加载态：裸「加载中…」换成转圈 spinner（UI 细化）

- 全站列表容器的加载占位原来是裸文字「加载中…」（一闪而过、很糙）→ 统一成**转圈 spinner + 「加载中」**。
- 新增 CSS `.ld`（行内居中 + 柔灰小字）/ `.ld-spin`（13px 描边圆环、顶边品牌绿、.6s 匀速转）+ JS 常量 `LD`。
- 覆盖全部 84 处：JS 里 `box.innerHTML='加载中…'` 等 13 处换成 `LD`；静态 HTML 的 71 处（`<div id=xxx>加载中…</div>`、表格 `<td>加载中…</td>` 占位）全局换成 spinner 内联标记。渲染时真正发请求的延迟里就能看到转圈（dev mock 太快会一闪）。
- ⚠️ 测试：dev 浏览器实测——memo 等静态容器初始即显 spinner、用户/设备列表正常加载（`LD` 在作用域内无 ReferenceError）、未加载容器里有 59 个 spinner、`.ld-spin` 圆环 CSS 生效、零相关报错；UTF-8 + 内联 JS 解析通过。纯前端。

## v3.5.121 — emoji→小图标续：账号设定头 + 组织/打开 chrome（用户反馈「继续」）

- 承接 v3.5.114/116。扫清剩余的「散落 chrome emoji」：
  - 账号设定三个卡头 🔐 两步验证 / 🔑 Passkey / 🖨️ 打印 → lock / key / printer（`data-ic` 占位 + hydrate）。
  - 🏢（组织，列表 / 徽章 / 公共账号 / 我管理的组织 / 部门，7 处）→ `ic('org')`。
  - ↗（打开 / 打开应用 / 切换使用 等按钮，6 处）→ 新图标 `ic('external')`（箭头出框）。
  - 新增图标 external / idcard / gift（共 31 个）。
- ⚠️ **刻意不动**（这些不是「奇怪的散落 emoji」，是成体系的）：① `icon:` 数据字段（ENV_GROUPS 分类 / 左侧菜单 / 平台元数据 / 商城奖励类型 的图标映射，一整套主题化配置）；② 弹窗里 32~48px 的大装饰图标（绑定 / 兑换结果等 hero 图）；③ 散文 `⚠️`/`💡`、MDM 命令图标映射、奖牌 🥇🥈🥉、© 等。
- ⚠️ 测试：dev 浏览器实测账号设定头 lock/key/printer 图标、全文 🏢/↗ 已清零、`[data-ic]:empty`=0、零相关报错；UTF-8 + 内联 JS 解析通过。纯前端。

## v3.5.120 — 企业微信图标换成腾讯官网官方全彩标（用户反馈）

- 用户给出腾讯企业微信官网（tencent.com/.../wecom/）与 iconfont。从**腾讯官网**抓到官方全彩 SVG `wecom-1.svg`（蓝气泡 + 橙/绿/黄/蓝连接节点，#0078ff/#fb6500/#2dbc00/#ffcc00），替换掉 v3.5.119 的单色字形版 → `brand-icons.js` 的 wecom 现为**真·官方全彩标**。
  - 处理：原 SVG 颜色写在 `<style>.cls-N{fill:…}` 里（内联到页面会样式泄漏）→ 解析类→改成每个 path 的内联 `fill`、删 `<defs>/<style>`；原 viewBox `0 0 50 50` 里图形实际只占一块 → 按 `getBBox` 收紧为 `3.51 6.83 42.97 36.32`，小尺寸也填满方片。
- ⚠️ **钉钉保持 v3.5.119 的官方字形**：iconfont 搜「钉钉」1901 个全是**用户上传**（登录才能下载、授权不清、多为单色单路径），非权威官方标；且钉钉真实 logo 本就近单色蓝，现有 ant-design 官方字形 + 品牌蓝已准确。
- ⚠️ 测试：node 校验 14 键全合法 SVG + wecom 含四色；dev 浏览器渲染实测企微官方气泡标填满方片、品牌色正确。纯前端资源。

## v3.5.119 — 钉钉 / 企业微信 图标换成 Iconify 官方品牌字形（用户反馈）

- 承接 v3.5.118。用户指向 Iconify（iconify.design，聚合 150+ 图标集、20 万+ 图标）。查实：钉钉 / 企业微信**没有多色官方标**（商标 logo 各库都不收），但有**官方品牌字形**（单色），而这俩的真实 logo 本就基本是「蓝底白字形」近单色——于是用官方字形 + 品牌蓝渲染，接近真实标。
  - 钉钉 = `ant-design:dingtalk`（官方钉钉翼/d 标），品牌蓝 #1684FC。
  - 企业微信 = `tdesign:logo-wecom-filled`（官方企业微信聊天气泡标），品牌蓝 #2E77F0。
  - 经 Iconify API（`?color=` 直接烧色）取 SVG、归一化 20×20 嵌入。
- 至此 **14 个登录平台图标全部用官方资源**：Simple Icons（微信/QQ/微博/GitHub/Apple/快手/小红书/B站）+ Dashboard Icons（飞书/抖音全彩）+ Iconify（钉钉/企业微信官方字形）+ Google 四色 G、Microsoft 四色方块（官方多色）。无自绘近似版。
- ⚠️ 测试：node 校验 14 键全是合法 SVG；dev 浏览器渲染实测钉钉翼标 / 企微气泡标均为官方字形、品牌蓝正确。纯前端资源。

## v3.5.118 — 飞书 / 抖音 图标换成 Dashboard Icons 官方全彩（用户反馈）

- 承接 v3.5.117。用户指向 dashboardicons.com（homarr-labs/dashboard-icons，服务 / 应用 logo 合集）。查实：该库有 **飞书(lark) 与 抖音(tiktok 同款音符标)的官方全彩矢量**，于是把 `brand-icons.js` 里这两个从手绘近似版换成官方资源（经 jsDelivr 取 raw SVG、原样嵌入）。
  - 飞书 = `lark.svg`（蓝 #3370ff + 青 #00d6b9 的真实「飞书」标）。
  - 抖音 = `tiktok.svg`（黑音符 + 青 #26f4ee + 红 #fb2c53 偏移，抖音 / TikTok 同一音符标的全彩版）。
- ⚠️ **钉钉 / 企业微信仍保留手绘版**：四个图标库都没有它们的官方矢量——Simple Icons 404、LobeHub（991 个，仅 `bytedance` 公司标）、svgl（仅 TikTok 单色）、Dashboard Icons（无 dingtalk / wecom）。要官方标只能等用户贴各家开放平台的 SVG。
- ⚠️ 测试：node 校验 14 键全是合法 SVG + 飞书/抖音含品牌色；dev 浏览器渲染实测两个都是真实全彩官方标。纯前端资源。

## v3.5.117 — 登录平台品牌图标改用 Simple Icons 官方矢量（用户反馈）

- 用户：各家登录凭证 / 外部服务的 icon 参考 simpleicons.org 与 lobehub.com/icons。把 `public/brand-icons.js`（login + dashboard 共用）里能对上的品牌标**换成 Simple Icons 的官方 CC0 矢量**（各自品牌色）：微信 / QQ / 微博 / GitHub / Apple / 快手 / 小红书 / 哔哩哔哩（8 个，之前是手绘近似版，小红书原来只是「书」字）。
- **保留**：① Google 四色 G、Microsoft 四色方块（本就是官方多色版，Simple Icons 的单色版反而更差）；② 企业微信 / 飞书 / 钉钉 / 抖音（Simple Icons 未收录，保留品牌色手绘版；需更精确可后续参考 LobeHub 替换）。新增 `weibo` 键。
- 实现：`si(label,hex,d)` 小助手包成 `<svg viewBox="0 0 24 24" fill="#hex"><path d="…"/></svg>`，路径取自 Simple Icons CDN（仅用于标识对应登录服务的标称性用途）。
- ⚠️ 测试：node 校验 14 个键全是合法 SVG；dev 浏览器把全部图标渲染在白底方角片上实测——官方标清晰、品牌色正确、与方正几何一致。纯前端资源，无逻辑改动。

## v3.5.116 — emoji→小图标续：设备 / 门禁 / 打印页（用户反馈「继续」）

- 承接 v3.5.114（只做了组织管理视图），把**设备管理 / 门禁 / 打印**页的 UI-chrome emoji 换成行内描边小图标 `ic()`，风格同左侧导航、与 v3.5.115 的方正几何一致。
- **新增图标**：user / door / tag / printer / phone / dice / laptop / file / chart。
- **转换点**：设备卡片元信息（👤→user、🏢→org、🚪→door、🏷→tag）；打印机卡标题（🖨️→printer）；MDM 面板按钮（📥→import、📲→phone、🍎→import）；门列表类型（🖥️电子门→laptop、🚪实体门→door）；实体卡「🎲 随机」→dice；打印规则「⏰ 时段」→clock；静态卡头 `🖨️ 打印机/规则`、`⏳ 待审打印`、`📊 打印审计`（`data-ic` 占位 + 启动 hydrate）。
- ⚠️ **刻意保留**：① 散落的 `⚠️`/`💡` 散文提示标记（标准警示/提示符，不是「奇怪的装饰 emoji」）；② MDM 命令图标映射（lock/unlock/restart/wipe/retire… 各自不同的 emoji，换成线性 SVG 反而会多条命令撞成同一个图标、丢信息）。
- ⚠️ 测试：dev 浏览器实测设备页——7 个 SVG 图标、0 个未 hydrate 占位、仅剩 3 处 💡 散文提示、零相关报错；dashboard UTF-8 + 内联 JS 解析通过。纯前端。
- 📌 其它页（商城 / 公告 / 备份 / 核验 等）仍有 chrome emoji，`ic()` 图标库已扩到 28 个，后续「继续」按页收。

## v3.5.115 — UI 回「方方正正」：收紧圆角 + 压扁阴影（用户反馈）

- 用户：「ui 还是太柔和了，我更喜欢之前那个方方正正的。」——v3.5.109~113 把圆角放大、阴影做柔、加呼吸感，太软。本版把**几何**收回硬朗，**保留**干净配色（去荧光绿）与行内小图标（v3.5.114）。
- **圆角 token 收紧**：`--r-sm 6→2px`、`--r-md 9→3px`、`--r-lg 13→4px`、`--r-pill 999→3px`（徽章 / 胶囊也方）。
- **全站散落的大圆角一并收方**：dashboard / login / login-success 里硬编码的 `border-radius` 6/7/8/9/10/11/12/14/999px 统一降到 **3px**（已是 2~5px 的保持不动；**单选框 `50%` 保留圆形**，不误伤）。
- **阴影压扁去"飘"**：卡片 `--sh-1` 改 `none`（纯描边定框，方正扁平）、`--sh-2`/`--sh-3` 收成更紧更实的投影；弹窗内联 `0 8px 40px` 柔飘阴影收成 `0 10px 30px` 更利落。
- **弹窗入场**去掉 `scale` 缩放的柔「弹」感，改快速上移（.14s）。
- ⚠️ 测试：dev 浏览器实测——组织卡 / 徽章 / 胶囊 / 按钮 / 弹窗全部方角（r-md=3px、模态=4px）、单选框仍圆、无新增报错；三页 UTF-8 与内联 JS 解析通过。纯 CSS / 内联样式收口，无结构与后端改动。

## v3.5.114 — UI 细化·行内小图标替代散落 emoji + 凭证整理（用户反馈）

- 新增**行内描边小图标** `ic(name)`（viewBox 20 / currentColor / 1.6，与左侧导航同风格），统一替换组织管理视图里散落的 emoji：🏢→组织、👥→成员、📦→应用、🛡️→盾、🔑→钥匙、📁→文件夹、🔄→同步、⚡→闪电、🔐→锁、ℹ️→信息、➕→加、🔗→链接、⏳→时钟、📇→导入 等。静态 HTML 用 `<span data-ic="…">` 占位、启动时一次性填入 SVG。
- **登录凭证整理**：组织卡片里的凭证行归入一个浅色「登录凭证 · N」子分组（不再是浮在卡片底部的裸行）；每行以**真实品牌图标**（微信 / 企业微信 / 飞书…，复用登录页 `BRAND_ICONS`）起头，编辑 / 删除改为图标按钮，更紧凑。本站「默认主体」凭证列表同样换成品牌全彩图标。
- 文件夹共用资源、通讯录同步行、事件订阅标题等也一并去 emoji、改小图标。
- 用户反馈："很多奇怪的 emoji 其实可以换成小图标。凭证也整理一下。"

## v3.5.113 — UI 细化·组织管理 / 成员管理 / 账号添加（治"挤"与"不突出"）

- **组织卡片**重排三层：名称放大突出 + 状态 + 右侧统计胶囊(成员/开放应用/管理员)；操作按钮单独一行、留白、「成员管理」做成绿色主按钮更显眼、删除靠右分隔；整卡白底+细阴影，告别又挤又乱的绿带。
- **组织成员弹窗**加宽(780px)并重构：「🔗 加入已有账号」与「➕ 新建账号并加入」做成**两个并排、都展开的突出区块**（新建账号不再折叠埋起来），输入排成网格，共用的同步勾选下移。
- 用户反馈："组织管理 / 成员管理 / 账号添加还是比较糙，要么挤在一起，要么不够突出"——本版针对性解决。

## v3.5.112 — UI 细化·自定义复选框 / 单选框

- 原生 checkbox/radio 换成自绘：未选是柔边圆角空框，选中是橄榄绿 + 白勾（radio 为实心内点）；尊重各处内联尺寸、带聚焦环与禁用态。dashboard（104 个）+ setup（15 个）。
- ⚠️ 关键保护：`.toggle` 开关组件靠隐藏 input 实现，自定义规则会把它变成方块 → 专门加 `.toggle input` 还原规则（已在真实 flex 场景验证开关 36×20 正常、勾选变绿）。
- 纯 CSS，dev 实测复选框自绘/勾选、开关无损、零新增报错。

## v3.5.111 — UI 细化·组件级（下拉箭头 + 弹窗入场动画 + toast）

- 原生 `<select>` 去掉各 OS 的默认三角，换统一的柔灰 chevron（聚焦变绿）；用 `!important` 覆盖各处内联 background，一处规则覆盖全站下拉，修掉"appearance:none 后无箭头"的回归。dashboard 15/15 下拉、login/setup 同步。
- 弹窗不再生硬弹出：遮罩淡入 + 弹窗轻微上浮缩放入场（modal / ui-dlg）。
- toast 提示圆角 + 阴影，更现代。
- 纯 CSS，dev 实测下拉/弹窗正常、全部 select 自定义箭头，零新增报错。

## v3.5.110 — UI 细化收尾（登录成功页 + 确认全站页面一致）

- 登录成功中转页 login-success：浅色荧光绿→柔和、卡片 14px 圆角+软阴影、成功图标柔绿、主按钮绿色软阴影（修掉又一个跑偏的紫色辉光）。
- 其余页面核对：authorize（Apple 风）、pass（访客码）、access-terminal（门禁终端）本就是干净的中性/深色设计，未动。至此全部用户页面视觉一致。

## v3.5.109 — UI 细化第一批（控制台 + 登录 + 安装：去荧光绿、柔圆角、细阴影、呼吸感）

- 把刺眼的荧光绿 `#ECFFAF`（原本做 hover/输入框底色/左栏背景）统一换成柔和浅绿灰，整屏不再发光。
- 建立统一的间距/圆角/阴影/聚焦环 token，卡片/弹窗/输入框柔化圆角 + 细阴影、输入框中性白底 + 聚焦环、弹窗浮起 + 遮罩磨砂、表格行距与 hover、徽章胶囊化。
- 覆盖 dashboard / login / setup 三页（authorize 已精致，未动）；纯 CSS、后置覆盖、不动结构，dev 实测四屏正常、零新增报错。

## v3.5.108 — 导入兼容性软提示（降级能导，先告知用不上/做不到的）

- 备份导入是整库快照：旧→新安全（启动自动补齐表/列），新→旧（降级）可导但新功能数据本版本用不上。
- 导入预览新增**软提示（不阻断）**：判断备份相对当前是升级/同版/降级，降级时列出 ① 本版本认不得的表/列（用不上的数据）② 原理上做不到的（无法让旧版本理解后发布的结构、早于 .zip 格式的版本打不开、导出不含平台 env）。
- 加 `PRAGMA user_version`（SCHEMA_VERSION）+ MANIFEST `schema_version` 作结构版本标记；`db.liveSchema()` 供比对。管理端与安装向导两处导入都显示提示。

## v3.5.107 — OIDC id_token 可选 RS256（JWKS 公开公钥）

- **应用可改用 RS256 签名**：管理端「应用管理」编辑应用，「ID Token 签名算法」选 RS256 后，id_token 与 Back-Channel Logout 的 logout_token 改用平台私钥签名（头部带 `kid`），公钥经 **`/oauth/jwks`**（同 `/.well-known/jwks.json`，发现文档里的 `jwks_uri`）公开。适合不持有 `client_secret`、只认非对称签名的验证方，例如 Kubernetes kube-apiserver 的 OIDC 认证。默认仍是 HS256，已接入的应用不受影响。
- 私钥：设了环境变量 `OIDC_RSA_PRIVATE_KEY`（PEM）就用它（**多实例部署请务必设置**）；否则首次使用时自动生成并保存。超级管理员可经 `POST /api/admin/oidc/keys/rotate` 轮换，旧公钥在 JWKS 中再保留 7 天。

## v3.5.106 — 开放 API 列出某扇门当前放行的人

- **新接口 `GET /api/v1/access/doors/:id/members`**（scope `access:read`）：按这扇门的授权规则（含规则时段），列出此刻有权通过的人——`id`（即 OIDC `sub`）/ `uid_seq` / `uid_code` / `name`，密钥同时有 `users:read` 时附带 `email`；支持 `page` / `limit`（最多 500）。接入方可以整份对账「谁有权限」，不必等每个人先登录一次。
- 名单只看授权规则，门级禁入时段不清空名单，另用 `blackout` 字段说明此刻是否处于禁入时段；公共账号、停用账号不在其中；查询名单不写通行记录。

## v3.5.105 — 电子门（线上门禁：用门禁规则校验线上访问权限）

- **新概念「电子门」**：门有了类型——**实体门**（扫码 / 刷卡 / 人脸，默认）或**电子门**（仅线上校验，无扫码终端）。电子门复用同一套门禁授权规则（按组织 / 分组 / 标签 / 等级批量放行 + 逐人允许·拒绝 + 时段 / 禁入时段），只是改为**在线上校验一个已登录的人是否有权访问**，而不是去开一扇物理门。
- **两个线上校验接口**（不「开门」，只回放行 / 拒绝，并记一条通行日志）：持用户会话的网页调 `POST /api/user/access/gate {door_id}` 自查当前用户；后端服务持 API Key 调 `POST /api/v1/access/gate {door_id, uid}`（scope `access:verify`）校验某个用户。实体门与电子门都能查。
- 电子门在扫码 / 刷卡 / 人脸终端一律拒（`reason=virtual_door`），也不出现在「我能通行的门」里；用户「门禁」页新增「线上可访问（电子门）」一栏，列出当前有权访问的线上区域。
- 管理端「门禁管理」新建 / 编辑门时选「电子门」即可；选电子门会隐藏开门码模式 / 子码 / 陪同等实体门专属项，禁入时段两类门都保留。
- 🐛 顺带修复：从网页新建 / 编辑门时因代码引用了一个不存在的备注输入框而报错、保存失败的老问题。

## v3.5.104 — 管理端限制注册（可全关 / 部分关）/ 自助改密 / 忘记密码

- **系统配置 → 注册与改密**新增一组开关，默认全开，填 `off` / `false` / `关闭` 等即关闭。
- **注册可全关也可部分关**：`REGISTRATION_ENABLED` 是总开关（关掉即全关）；总开关开着时，还能分三个渠道单独关——`REGISTER_PASSWORD_ENABLED`（账号密码注册）、`REGISTER_CODE_ENABLED`（邮箱 / 短信验证码遇新号自动建号）、`REGISTER_OAUTH_ENABLED`（三方登录遇全新身份自动建号）。某渠道开 = 总开关开 且 该渠道没被单独关。
- 关闭某渠道只拦**新建号**：已有账号登录、绑定、通讯录同步认到的成员都不受影响，管理员仍可在「用户管理」手动建号。登录页据后端策略自动隐藏「注册」「忘记密码」入口（真正的拦截在后端）。
- **`PASSWORD_CHANGE_ENABLED`**（自助改密）、**`PASSWORD_RESET_ENABLED`**（忘记密码）：关闭后用户端「重置登录密码」与登录页「忘记密码」隐藏且后端拒绝；管理员代为重置不受影响。
- ⚠️ 关「三方登录自动建号」会拦住新员工首次用企业微信 / 飞书登录自动建号，这类场景请保持该渠道开启或先走通讯录同步。

## v3.5.103 — App 实时确认码（手机端实时确认，第二因子）

- **新增 2FA 方法「App 实时确认码」**：服务端实时下发的滚动验证码，只在打开 QWQ App / 控制台的「实时确认」面板时显示。在本站登录第二步、或第三方应用 / 门户做双重验证时，读出面板里的码输入即可完成验证。
- 与身份验证器（TOTP）的区别：这个码由服务端实时生成和校验，**必须有登录着的 App 会话才能看到**，可随时轮换、一次性消费、离线不可用；安全性更贴合「人就在手机前」。
- 账号设定里开启（需先开两步验证作兜底）；开放 API 新增 `realtime:verify`，第三方应用可凭它校验用户输入的实时确认码。
- ⚠️ 码为 6 位、默认 90 秒有效（可配 `REALTIME_CODE_TTL`）、输错 5 次即作废；手机端交互靠装包验证。

## v3.5.102.1 — 导出/导入页写清敏感性提示

- 数据导出/导入页、关于页、安装向导的恢复面板都加上了醒目说明：**导出含全站数据与全部密钥（JWT、各平台 AppSecret、API 等，均为明文）**，用户登录密码只是 bcrypt 哈希、实名信息已脱敏；**强烈建议导出时填加密口令**、文件妥善保管；**不含**在 Zeabur 等平台面板里直接设的环境变量（恢复到新环境后需重设）。导出口令弹窗文案也相应强化。

## v3.5.102 — 导出改 ZIP 格式 + 安装向导「从备份恢复」+ 关于页导入导出入口

- **导出改为标准 .zip**：「导出全部数据」现在下载一份 `qwq-sso-*.zip`（里面是 `sso.db` + `MANIFEST.json` + `README.txt`），任何解压工具都能打开查看；填了口令则库文件为加密的 `sso.db.enc`。导入同时兼容新 `.zip` 与旧 `.db.gz` 两种格式。
- **安装向导「从备份恢复」**：全新部署数据丢失后，直接在安装页上传导出文件、或填存储桶（R2/OSS/本地）凭证从云端拉一份恢复——恢复后用备份里的管理员账号登录，无需再走安装向导。
- **管理端「关于 / 更新」页**也加了「数据导出 / 导入」入口（与「数据备份」页一致，仅超级管理员可见）。
- ⚠️ 定时备份目标仍存 `.db.gz`（更省）；恢复会重启服务。

## v3.5.101 — 全站数据导出 / 导入恢复 + 备份支持阿里云 OSS + 修企业微信登录反复跳转

- **一键导出全部数据**：管理端「数据备份」页「⬇️ 导出全部数据」即时下载整库快照（含全部凭据、系统配置 env、各平台数据），可填口令加密。
- **导入恢复（一键恢复全站）**：「⬆️ 导入恢复」上传一份导出 / 备份文件，校验并预览将恢复的数据量后，用它覆盖当前全站数据并自动重启——数据丢失后一键恢复，省去手动替换数据库。每份已存的备份文件也新增「从此恢复」按钮。恢复在重启时、数据库被打开之前完成，并自动把当前库另存一份留底。
- **备份支持阿里云 OSS**：备份目标类型新增「阿里云 OSS 存储桶」（与本地目录、Cloudflare R2 并列，可多个同时开启）。
- 🐛 **修企业微信登录反复跳转**：之前配了企业微信登录后，一打开登录页就自动跳到企业微信登录网址、返回又被带走，无法正常登录。现改为只有**主动点击**该登录方式才跳转，不再一打开就自动跳。
- ⚠️ 恢复会重启服务；自托管且无守护进程时需手动重启。真实 R2/OSS 链路无凭据未端到端联调（OSS 用官方签名算法实现并独立复算验证）。

## v3.5.100 — 打印接入 Phase 3a（打印审计看板 + 打印时段策略）

- **打印审计看板**：管理端「设备管理 → 📊 打印审计」按当前组织看近 7/30/90 天的打印任务数、估算页数、状态分布，以及按页数排名的 Top 打印机 / 成员和最近任务明细。
- **打印时段策略**：组织可在「打印规则」里设定「允许打印的时段」（星期 + 起止时间，可跨夜）；设了之后只在命中的时段内放行，不在时段内发打印会被拒。不设 = 全天可打印。
- ⚠️ Google Admin 打印管理深度对接（Chromebook）未做——需真实 Google Workspace 管理员环境；Chromebook 打印已可经局域网代理 / 直连 IPP 使用。至此打印接入 Phase 1/2/3a 完成。

## v3.5.99 — 打印接入 Phase 2b（直连 IPP + iOS 发打印 + Chromebook 指南）

- **直连 IPP**：SSO 服务器网络可达的网络打印机，管理端登记时传输方式选「直连 IPP」填 `ipp://主机:631/ipp/print`，服务端后台 worker 自动把文档用 IPP 直发给打印机（零依赖手写最小 IPP 客户端，需水印的先烧录再发）。云端够不到局域网打印机时仍用打印代理。
- **iOS 发打印**：App「我的 → 打印」列出我所在组织的打印机，选照片/文件（PDF·图片·Office）+ 文档类别 + 份数/双面/彩色 → 发打印，并看任务状态、取消。
- **Chromebook 指南**：`tools/print-agent/README.md` 增 §4 直连 IPP、§5 Chromebook（作客户端；局域网 Linux 代理 / Crostini 容器 / 直连 IPP）。
- 顺带修复：组织成员相关接口在「无权」时会 500（`guardOrgWrite` 拒绝分支引用了未定义的 `res`），现改为干净的 403。
- ⚠️ 真机打印 / 真实 IPP 打印机无设备未联调（失败即标记失败、不阻断）。至此打印接入 Phase 1 + 2 全部完成。

## v3.5.98 — 打印接入 Phase 2a（打印触发规则 + 审批 + 配额 + 水印烧录）

- **打印触发规则**：组织管理员在「设备管理 → 🖨️ 打印规则/审批/配额」里设定文档类别（如 普通 / 合同 / 机密），每个类别可选「烧身份水印+追踪码」「需管理员审批」「设为默认」。用户发打印时选类别。
- **审批流**：需审批的类别进「待审打印」，管理员批准后才进代理队列、拒绝即失败并清文档。
- **配额**：组织每日打印页数上限（按估算页数×份数，PDF 按页数、图片/Office 按 1 页）+ 平台每日总量兜底（env `PRINT_PLATFORM_DAILY_PAGES`）。
- **水印烧录**：需水印的类别，下发给代理前把「发起人+时间+追踪码」烧进 PDF/图片（复用导出烧录），打印件泄露可用追踪码反查；需水印的类别仅支持 PDF/图片。
- ⚠️ Phase 2 剩余：直连 IPP、iOS 发打印、Chromebook 指南。真机打印/水印需现场验证。

## v3.5.97 — 打印接入 Phase 1（打印机纳入设备管理 + 打印代理管线）

- 打印机现在是设备管理的一种，按组织归属。组织成员可在「我的设备 → 🖨️ 打印」里把资料（PDF/图片/Office）发到组织的打印机直接打印，并看任务状态。
- 云端够不到局域网/USB 打印机，靠**打印代理**（`tools/print-agent`，和 MDM 代理一样在组织内机器上轮询拉任务打印）。管理端「设备管理 → 打印机/打印代理」登记代理（拿一次性凭据）与打印机（选代理+队列名）。
- 打印后端：mac/Linux 走 CUPS `lp`；Windows 用 SumatraPDF；Office 经 LibreOffice 转 PDF。
- 文档端到端：上传校验（白名单+大小+每日次数）、BLOB 存储、打印完/过期清本体。env `PRINT_MAX_MB`/`PRINT_DAILY_LIMIT`/`PRINT_JOB_RETAIN_HOURS`。
- 设计见 `打印接入-设计.md`。⚠️ Phase 2：打印规则引擎（类别→水印/审批）、配额、直连 IPP、iOS、Chromebook。真机打印需现场验证。

## v3.5.96 — 设备认领（下发需确认 / 领取码）+「我的设备」入口常显

- 「我的设备」入口现在常显（没分到设备也能进去输领取码认领）；管理员可用 `DEVICES_SELF_ENABLED=off` 对所有人隐藏。
- 管理员「下发」设备不再直接生效：默认进「待认领」，用户在「我的设备」点确认认领后才放开使用（锁定/定位等）；管理员也可勾「直接生效」跳过确认。
- 领取码：管理员在设备上「生成领取码」（清当前所有者），把码发给用户，用户在「我的设备」输码即认领、获得使用权（码一次性）。
- 存量已归属设备视为已认领，不受影响。网页与 iOS 都已接入。
- 测试：认领流 node:sqlite 复刻验证；语法校验通过；iOS 靠 CI。

## v3.5.95 — 应用内 TOTP 保管库（端到端口令加密）

- QWQ App 现在是一个云同步的验证器（类似 Authy）：扫码/粘贴把别的网站的 2FA（otpauth://）导进来,本机出 6 位滚动码（MeTab →「验证器 / 2FA 保管库」）。
- 端到端加密：先设一个「保管库口令」,种子在手机本地用它 PBKDF2+AES-GCM 加密后才上传,服务器只存密文、永远拿不到明文;跨设备装上 App、输同一口令即可同步。
- ⚠️ 口令忘了=库里 2FA 不可恢复（端到端的固有代价）。每条可「长按 → 复制备份链接」迁到别的验证器。label/服务名明文存(列表可读),只有种子端到端。
- 测试：保管库存储逻辑 node:sqlite 复刻；TOTP 算法用 RFC 6238 官方向量验证全对；服务端只存/发密文。iOS 靠 CI 云编译。
- 「App 2FA 三部曲」收尾（C）；A 登录态时长、B App 审批、C TOTP 保管库全部完成。

## v3.5.94 — App 审批式 2FA（登录时手机 App 点批准）

- 登录二段现在可用「手机 App 批准」代替手输动态码：开了 2FA 的账号再开「App 审批登录」后,在别处登录会在手机 App 弹「批准/拒绝」,点批准即可进入(仍可随时回退用动态码/恢复码)。轮询实现,不需推送证书。
- 防锁死：App 审批是 TOTP 的附加方式,开启要求已开 TOTP,所以 TOTP 码+恢复码永远是兜底,新设备没手机可批时不会被锁在外面。
- 入口：网页「账号设定 → 两步验证」与 iOS「账号设定」都能开关;iOS 新「登录审批请求」页列待批准并批准/拒绝,MeTab 在有待批准时红色提醒。
- ⚠️ App 内走系统 Safari 的第三方登录(微信/飞书等)二段仍用动态码,不走审批。
- 测试：审批流 node:sqlite 复刻验证;语法校验通过;iOS 靠 CI 云编译。
- 这是「App 2FA 三部曲」第二步(B);下一步 C 应用内 TOTP 保管库。

## v3.5.93 — App 登录态时长单独设（APP_JWT_EXPIRES_IN）

- 原生 App 的登录态有效期现在可独立于网页设定：配 `APP_JWT_EXPIRES_IN`（如 30d），App 登录就用它，网页仍用 `JWT_EXPIRES_IN`；留空=两者相同。
- 机制：App 请求带 `X-QWQ-Client: ios` 头，后端 `signToken` 据此选时长；接入密码/验证码登录、2FA 二段、Passkey 登录三处（第三方 OAuth 经浏览器回调仍用全局时长）。系统配置「系统与页脚」可填。
- 这是用户要的「App 2FA 三部曲」第一步（A）；下一步 B 审批式 2FA、C 应用内 TOTP 保管库。
- 测试：时长选择 + 防呆逻辑复刻验证；语法校验通过。

## v3.5.92.4 — 飞书同步也灌手机/邮箱/企业邮箱进 user_contacts（供疑似重复辨认）

- 企业微信同步早已把手机/邮箱/企业邮箱灌进 user_contacts、疑似重复按手机/邮箱辨认也读它；但**飞书同步从不灌**、且个人邮箱与企业邮箱被合并成一个。现在飞书同步也把 mobile/个人邮箱/企业邮箱分别灌进 user_contacts（抽出通用 `importDirContacts`），既有成员下次同步补齐。
- 合并弹窗每账号多显示「其他联系方式」（企业邮箱常只在 user_contacts 里），供肉眼对照。
- 效果：飞书（及企业微信）同步进来、手机/邮箱/企业邮箱相同的账号会被自动归为疑似同一人。⚠️ 企业微信同步 Secret 受限(48009)时拿不到手机/邮箱是企微侧权限。
- 测试：联系方式拆分/入库逻辑复刻验证；语法校验通过。

## v3.5.92.3 — 疑似重复账号用「应用内姓名」辨认 + 搜索覆盖应用内姓名/组织内 UID

- **疑似重复账号**：之前「姓名」线索只看显示名，`dirname` 线索只把应用内姓名与组织内 UID 互比——跨源同人（如飞书显示名 Reid、应用内姓名 吴治含，与企业微信账号 吴治含）连不起来。现在把**应用内姓名并入「姓名」线索**，同一套归一化比对显示名，能辨认为疑似同人。
- 每个账号在合并弹窗里多显示「应用内姓名 / 组织内 UID」，供肉眼对照；线索标签更清晰。
- **搜索**：`/admin/users` 搜索纳入应用内姓名 + 组织内 UID——搜中文真名能同时列出显示名是英文/昵称的同一人账号，勾选后合并。
- 测试：node:sqlite 复刻——跨源同人落同一姓名桶、不误连其他人；搜应用内姓名/组织内 UID 命中正确。语法校验通过。

## v3.5.92.2 — 用户管理搜索补全 + 刷新菜单不再闪跳

- **搜索补全**：后端 `/admin/users` 搜索补上 `uid_code`（对外展示的自定义 UID，如 EMP0004），之前按看到的 UID 搜不到；聚焦「当前组织」时搜索原本被静默丢弃，现在 org + q 可同时生效；失效的「当前组织」id（组织被删）会让搜索永远被忽略，`loadAdminOrgSelect` 加守卫自动清掉。
- **刷新菜单闪跳**：刷新时先闪用户端首页再跳到管理端上次菜单。加 `#boot-splash` 启动遮罩盖住这一跳，`bootToLastPage` 完成后淡出（loadMe 失败 + 3.5s 兜底都会撤遮罩）。
- 测试：新搜索 SQL node:sqlite 9 项全过；语法校验通过。

## v3.5.92.1 — 组织弹窗加宽（高级配置不再是「窄页」）

- 🐛 v3.5.92 把高级配置做成分区表单后仍显得窄（用户反馈「为什么是这样的窄页」）。根因：组织弹窗 `.modal` 内联死卡 `max-width:420px`，分区表单的两列网格每列仅 ~180px，整体是一条又长又窄的竖条。
- 修（纯前端）：弹窗宽度改 `width:min(96vw,880px)`；高级配置网格改 `repeat(auto-fill,minmax(230px,1fr))`（880px 下自动 2~3 列、窄屏回落 1 列）；顶部名称+文件夹并排两列；短信/邮件、KYC 两个凭证分区也改多列。窄屏 `@media(max-width:760px)` 规则仍把弹窗压到不溢出。后端与 feature_config 机制未改。
- 测试：静态复刻弹窗浏览器实测——弹窗 880px 宽，各分区多列整齐，不再是竖条。

## v3.5.92 — 组织高级配置表单规范化 + iOS 我的设备（Apple 地图定位）

- **组织弹窗高级配置规范化**：之前 MDM/水印/门禁/Wallet 三段挤成一堆只有 placeholder 的输入框（用户反馈「怪怪的」）。改成按元数据（`ORG_FEATURE_SECTIONS`）JS 渲染的**分区表单**：Apple MDM / Google 服务账号 / 水印 / 门禁 / Apple Wallet / Google Wallet 六个分区，每个字段有持久标签 + 说明 + 两列网格，证书类整行文本框。load/save 改为遍历元数据键。
- **iOS「我的设备」**：MeTab 新增入口。`MyDevicesView`（归属本人的设备列表 + 自助锁定/定位，复用 `/user/devices` + `/user/devices/:id/commands`）；定位结果带坐标时 `DeviceMapView` 用 **MapKit（Apple 地图）** 显示红色定位针 + 「在地图 App 中打开」。`APIClient` 加 userDevices / deviceSelfCommand。
- **agent 定位加公网 IP 粗定位**：参考 agent 的 locate best-effort 查 ip-api.com（免费无密钥，城市级），回报 lat/lng/city，供 App 地图显示。失败则只回主机名/IP。⚠️ 电脑无 GPS，仅城市级精度。
- 测试：组织高级配置表单浏览器实测渲染（分区+标签整齐）；agent 真实测试 8 项回归全过。iOS 靠 GitHub Actions 云编译验证。

## v3.5.91 — Google Wallet 访客码 + Wallet（Apple+Google）按组织

- **Google Wallet 新通道**：访客通行码可「添加到 Google 钱包」。新 `server/google-wallet.js`（零依赖）——复用 MDM 的 Google 服务账号（GOOGLE_SA_*）+ `GOOGLE_WALLET_ISSUER_ID`，RS256 签「Save to Wallet」JWT（内联 generic class+object，条码=访客码），`https://pay.google.com/gp/v/save/<jwt>`。接口 `GET /api/public/pass/:code/google-wallet`（302 跳保存链接）；pass.html 加「添加到 Google 钱包」按钮。
- **Wallet 按组织**：`pkpass.js` isConfigured/buildVisitorPass + google-wallet 都加 E getter；访客码按【所属组织（第一扇门的 subject_id）】取 Wallet 覆盖凭据——各组织用自己的 Apple Pass 证书 / Google Issuer / 品牌。`/public/pass/:code` 回 `wallet`/`google_wallet` 按组织。
- 组织弹窗加「Wallet 卡片（本组织）」折叠区（Apple 证书 + Google Issuer，证书打码）；全局 Wallet 组改名「Wallet（Apple/Google）」+ 加 GOOGLE_WALLET_ISSUER_ID。init.js 同步。
- 至此用户要的**四项（MDM/水印/门禁/Wallet）按组织覆盖 + Google Wallet 全部完成**。
- 测试：Google Wallet JWT 签名 + pkpass 按组织 16 项全过（未配/配齐、JWT 结构+验签、object 字段、条码、按组织 isConfigured）。⚠️ 真实 Google/Apple Wallet 无凭据未联调。

## v3.5.90 — 水印 + 门禁主码有效期按组织覆盖

- 复用 v3.5.89 的 feature_config 机制，扩展可覆盖键：水印 `WATERMARK_*`（8 项，烧录/字体仍全局）+ 门禁 `ACCESS_QR_TTL`。⚠️ 门禁签名密钥 `ACCESS_QR_SECRET` 保持全局（跨门签名，不按组织拆）。
- `watermarkPolicy(sid)` 按组织覆盖；`GET /api/public/watermark?org=` + dashboard initWatermark 带当前组织；附件水印烧录按查看者所属组织。
- 门禁主码 `/user/access/qr` 的 TTL 按用户所属组织覆盖（15~600 夹紧，回退全局 60）；子码仍按门 sub_ttl。
- 组织弹窗加「水印 + 门禁（本组织）」折叠区；系统配置水印/门禁组标注可按组织覆盖。
- 测试：水印+TTL 按组织 9 项全过（覆盖/回退/越界夹紧）。⚠️ 下一步 Google Wallet + Wallet 按组织。

## v3.5.89 — MDM 厂商凭据按组织覆盖（多租户第一步）

- 用户反馈：MDM / Wallet / 水印 / 门禁这些可能该按组织管理、统一平台不对。先做 MDM（设备本就归属组织）+ 打通用机制，其余分版本跟进。
- 通用机制：`oauth_subjects.feature_config`（JSON）存按组织的 env 覆盖；`orgEnvGetter(sid)` = 组织配了用组织的、空则回退全局 `process.env`（并发安全，随调用栈走，同 kyc.js envGetter）。
- `mdm.js` 所有读 env 的函数（transports 的 configured/deliver、googleAccessToken、buildApnsJwt、apnsPush、listVendorDevices、createAndroidEnrollmentToken、transportsMeta、transportConfigured、deliverCommand）都加可选 `E` getter（默认全局，零行为变化）。
- api.js：MDM 命令下发 / 自助命令 / 命令历史 / 纳管 / 描述文件 topic / 设备列表 transports / vendor 拉取 / Android token 全部按【设备所属组织】传入 `orgEnvGetter(dev.subject_id)`。
- 组织弹窗（组织管理 → 编辑组织）加「MDM 厂商凭据（本组织）」折叠区（Apple APNs + Google 服务账号 + Chrome + Android，密钥打码 •••• 已配、留空不改、清空=回退全局），与既有「短信/实名」组织专属凭证一致。系统配置 MDM 组标注「全局默认，可按组织覆盖」。
- 测试：按组织覆盖逻辑 16 项（覆盖/回退、configured 按组织、transportsMeta(E)、密钥掩码、合并 mask/空/新/未动）；回归 MDM 传输 24 + Apple 26 全过（默认 E 无行为变化）。
- ⚠️ 下一步：Wallet（Apple+Google）/ 水印 / 门禁 TTL 按组织覆盖、Google Wallet 新通道，分版本做。

## v3.5.88 — Apple MDM 协议端点（iPhone / iPad 真纳管）

- 补上 iPhone 那条的服务端 MDM 协议端点，设备装纳管描述文件后即可被远程锁定/擦除/下发配置。
- 新 `server/plist.js`（零依赖 XML plist 编解码）+ `server/mdm-apple.js`（`.mobileconfig` 纳管描述文件生成 + 命令翻译：lock→DeviceLock、wipe→EraseDevice、clear_passcode→ClearPasscode、restart→RestartDevice、push/remove_profile→InstallProfile/RemoveProfile）。
- 接口：`POST /admin/devices/:id/apple-profile`（下载 .mobileconfig，设 transport=apple_mdm + 每设备随机 token）；设备侧 `PUT /api/mdm/apple/:token/checkin`（Authenticate / TokenUpdate 存 APNs 凭据 / CheckOut）、`PUT /api/mdm/apple/:token`（Idle 取下一条命令、Acknowledged/Error 回报 + onCommandAcked 副作用、NotNow 跳过、iOS 不支持的命令服务端跳过）。
- `devices` 加 `mdm_push_token` / `mdm_push_magic` / `mdm_unlock_token`（check-in 回填）。apple_mdm 通道下发改为 APNs 唤醒（body=PushMagic）+ 设备回拉。前端设备行「🍎 下载纳管描述文件」。
- ⚠️ 鉴权当前只到「每设备 URL token」级（无 SCEP）；生产应加设备身份证书 + Mdm-Signature 校验。真机 enroll 需 Apple MDM 推送证书（MDM_APNS_*）。
- 测试：plist 编解码 14 项 + Apple 协议端到端逻辑（node:sqlite 复刻 check-in→取命令→回报→副作用）26 项全过；server 全量 + dashboard 内联 JS 语法通过。真机无证书未联调。

## v3.5.87 — MDM 把「列设备 / 建 enrollment token」接进界面

- 省掉手填 `ext_device_id`。MDM 面板对 Android / Chromebook 通道新增：
  - **📥 从 Google 拉取设备**：调厂商 API 列出设备（Android `enterprises/{ent}/devices`、Chromebook Directory `chromeosdevices`），选中即回填 `ext_device_id`。
  - **📲 生成纳管二维码**（Android）：自动建空策略 + `enterprises/{ent}/enrollmentTokens`，显示 token 值与二维码（设备 afw#setup / 扫码纳管）。
- 新 `mdm.listVendorDevices(transport)` / `mdm.createAndroidEnrollmentToken()`（gated + try/catch）；接口 `GET /admin/mdm/vendor-devices`（列设备，系统管理员）、`POST /admin/mdm/android/enrollment-token`（建 token，Lv.2）、`POST /admin/devices/:id/transport`（选中后回填 transport+ext_device_id，不重置 enroll secret）。
- `MDM-接入指南.md` 更新为界面化流程。测试：gating 4 项（未配不发网络）+ 传输层 24 项回归全过；server + dashboard 内联 JS 语法通过。⚠️ 真实 Google API 无凭据未联调。

## v3.5.86 — 我的设备·自助锁定 / 定位（丢失设备自救）

- 「我的设备」从只读升级：设备 owner 本人可对**自己的、已纳管的**设备下发**非破坏性**命令——锁定（可带锁屏留言）、定位。擦除/退役/重启等仍只管理员（避免账号被盗就能擦掉名下所有设备）。
- 接口 `POST /user/devices/:id/commands`（requireAuth + noPublic）：owner-only（非本人 404）+ 命令白名单 `SELF_SERVICE_CMDS=[lock,locate]`（其余 403）+ 纳管/停用门；复用同一命令队列 + `deliverCommand` 路由，审计 `device.self_command`。
- 定位结果回看：`GET /user/devices` 加 `last_locate`（该设备最近一次 acked 的 locate 结果），前端显示「📍 最近定位：主机名 · IP」。db.js `deviceCommands.lastAckedByType`。
- 测试：自助命令鉴权门 node:sqlite 9 项全过（owner+enrolled 放行 lock/locate、owner 下 wipe/retire 挡 403、非 owner/别人设备 404、未纳管/已停用 400、不存在 404）；server + dashboard 内联 JS 语法通过。

## v3.5.85 — 用户端「我的设备」（归属到本人的设备，只读）

- 设备既然可归属到人，用户端就应能看到自己的设备。新增用户端「我的设备」页：列出 `owner_user_id` = 本人的设备（名称/类型/状态/纳管状态/机型/系统/序列号/所属组织/最近在线/备注）。
- 只读——纳管与远程操作仍只在管理端。接口 `GET /user/devices`（requireAuth + noPublic），字段白名单下发，**不含** `enroll_hash` / `ext_device_id` 等敏感字段。
- 导航项 `ni-devices` 仅当名下有设备时点亮（`checkMyDevicesNav`）；加入 USER_PAGES + bootToLastPage 守卫 + 页面标题映射；公共账号会话不显示。db.js `deviceStmts.byOwner`。
- 测试：node:sqlite 复刻 byOwner 查询 8 项全过（按 owner 过滤、JOIN 组织名、created_at DESC 排序、字段白名单不含 ext_device_id）；server + dashboard 内联 JS 语法通过。

## v3.5.84.1 — Android/Chromebook MDM 接入文档 + 修 Android 擦除映射

- 新增 [`MDM-接入指南.md`](MDM-接入指南.md)：Android（Android Management API）、Chromebook（Chrome Management API）两条通道的完整接入步骤——建 Google 服务账号、各自的 API 启用 / enterprise 绑定 / 域级委派、取 `ext_device_id`、填哪些环境变量、支持的命令矩阵、排错。
- 🐛 修 Android 擦除：Android Management API 的 `issueCommand` **没有 WIPE 枚举**，擦除是 `DELETE enterprises/.../devices/...`（恢复出厂）。v3.5.84 错把 wipe 映射成 issueCommand type=WIPE，改为 DELETE 特判（带 `wipeDataFlags=WIPE_EXTERNAL_STORAGE`）。其余 lock/clear_passcode/restart/retire 仍走 issueCommand。
- README / agent README 加接入指南链接。测试 `mdm-transport-test.js` 更新为 24 项全过。

## v3.5.84 — MDM 多传输适配层（iPhone / Chromebook / Android 通道，gated）

- 把 MDM 下发做成**多传输适配层**（`server/mdm.js` `TRANSPORTS` 注册表）：一台设备走哪条通道由 `devices.transport` 决定——
  `pull_agent`（电脑跑 agent.js，已跑通）/ `apple_mdm`（iPhone/iPad·APNs）/ `google_chrome`（Chromebook·Chrome Management API）/ `android_mgmt`（Android·Android Management API）。
- 厂商通道 gated：未配凭据时命令照样进队列、`deliverCommand` 回 `transport_not_configured`，管理端标「传输未配置」；配齐凭据后下发直接经厂商 API 执行。命令→厂商命令名映射 `VENDOR_CMD`；不支持的命令标 `unsupported_command`。
- 新增 Google 服务账号 access_token 助手（RS256 JWT）、Android Management `issueCommand` / Chrome Directory `commands` 调用、Apple APNs（ES256 JWT + HTTP/2 唤醒推送）——API 请求结构按官方文档写好，gated + try/catch。
- 数据：`devices` 加 `transport` / `ext_device_id`；纳管端点可选通道 + 填厂商设备 id；设备列表回 `transports` 元数据；命令下发走 `deliverCommand` 并回报下发结果与原因。
- 前端：MDM 面板显示设备传输通道 + 是否已配凭据，纳管时可选通道并填 ext_device_id，下发结果提示原因；系统配置新增「MDM 设备纳管」组（APNs + Google 服务账号 + Chrome 域级委派 + Android enterprise）。init.js ENV_KEYS 同步。
- 测试：`scratchpad/mdm-transport-test.js` 23 项全过（命令映射、通道路由、未配 gating、配齐后缺 ext_id / 不支持命令判定、Google RS256 JWT 可验签、APNs ES256 JWT 结构）。⚠️ 真实厂商 API 无凭据未联调，拿到各厂商证书/服务账号后需验证一遍。

## v3.5.83.1 — MDM 参考 agent 填入各 OS 真实动作

- `tools/mdm-agent/agent.js` 的 handlers 从演练占位换成 Windows / macOS / Linux 的真实动作：
  - **lock** Win `LockWorkStation` / mac `CGSession -suspend` / Linux 依次试 `loginctl lock-session`、`xdg-screensaver`、`gnome-screensaver-command`、`dm-tool`、`xflock4`。
  - **restart** 真重启（延迟几秒先回报）；**locate** 回主机名+内网IP+平台；**push_profile/remove_profile** 真落盘/删除，mac 带 `.mobileconfig` 时 `profiles install/remove`。
- 安全门禁：**wipe** 需 `--allow-wipe` + 环境变量 `MDM_WIPE_CMD`（自备真实擦除命令）两者齐备才跑（桌面无干净的用户态出厂擦除，不内置危险命令）；**custom** 需 `MDM_ALLOW_CUSTOM=yes`。
- 测试：mock check-in 服务端跑 agent 一轮，locate/unlock/push_profile/remove_profile 四条安全命令 8 项断言全过（真写/真删描述文件、回报 acked）。lock/restart/wipe 破坏性未触发，靠逻辑+语法覆盖。

## v3.5.83 — 企业微信登录抓取手机/邮箱（snsapi_privateinfo）+ 空字段提示改准

- 根因查实（非猜）：企业微信 2022-06-20 起，**新建**的自建应用 / 通讯录同步助手用 `user/get` 读通讯录不再返回手机/邮箱等敏感字段，后台勾「字段权限」对新应用的 user/get 也不生效（只有升级前的老应用能拿）。errcode=0 但字段空 = 平台限制，不是 IP 问题（IP 不对会 60020）。
- 唯一还能通过 API 拿到的路：登录时 `scope=snsapi_privateinfo` → 回调拿 `user_ticket` → `auth/getuserdetail` 读手机/邮箱/企业邮箱，成员同意即抓到灌进 user_contacts。`oauth.js`：企业微信登录 scope 由 `snsapi_base` 改 `snsapi_privateinfo`；回调拿到 `user_ticket` 就 POST `auth/getuserdetail` 合并敏感字段再 `importWecomContacts`；拿不到 ticket（扫码网页登录 / 不在可见范围 / 成员拒绝）自动降级为只拿 userid，不影响登录。
- 把 `dirsync-wecom.js` 的 `diagnose` 结论与 `no_contact` 警告从误导的「去后台勾字段权限」改为准确说明（新应用平台限制 + 三条可行办法：成员登录一次抓取 / 批量导入 / 手动改）。
- ⚠️ 真实企业微信未联调（本机无企业微信企业）；snsapi_privateinfo + getuserdetail 按官方文档（path/96443）实现，靠语法校验 + 逻辑审查。

## v3.5.82.1 — MDM 参考设备代理（tools/mdm-agent）

- 给拉取式纳管配可直接运行的参考 agent：`tools/mdm-agent/agent.js`（零依赖 Node，跨平台）+ README + config.example.json。
- 定时 check-in 拉命令 → 本机执行 → 回报。handlers 默认安全占位（Windows 真锁屏，wipe 默认只演练需 --allow-wipe，custom 不执行）；真机真实动作按 OS 自行填。
- 测试：起 mock 服务端到端跑通（check-in → 执行 locate+push_profile → 两条 acked → 本地写描述文件），协议契约与服务端一致。

## v3.5.82 — MDM 设备纳管（命令下发 + 拉取式代理 + 配置描述文件）

- 承接 v3.5.21（设备管理当时只做登记台账）。真实厂商协议（Apple MDM/APNs、Android、Windows）需厂商证书，本机无法联调 → 作为「传输适配器」gated；落地核心是**拉取式设备代理**：设备 agent 用 enroll secret 轮询 check-in 拉取命令、回报结果，传输无关、可单测。
- 命令：锁定/解锁/重启/清除密码/定位/远程擦除/退役/推送·移除配置描述文件/自定义（擦除·退役强确认口令）。
- 新 `server/mdm.js`（命令校验 / enroll secret / 传输门控）+ `device_commands`/`mdm_profiles`/`device_profiles` 表 + devices 补纳管列。
- 管理端：设备行「MDM」面板（生成纳管 token + check-in URL、命令按钮、历史、已装描述文件）+「配置描述文件」CRUD。权限沿用设备（系统管理员 / 本组织的组织管理员）。设备代理公开协议 `POST /api/mdm/checkin` + `/api/mdm/result`（enroll secret 鉴权）。
- 配 `MDM_APNS_TOPIC/KEY/KEY_ID/TEAM_ID` 才会主动推送唤醒设备，否则靠轮询。
- 测试：mdm-test.js 24 项全过（命令校验、enroll secret、队列 check-in/ack 副作用）。真实厂商证书纳管未联调。

## v3.5.81.1 — 企业微信联系方式：读取 Secret 填反自动纠正 + 诊断按钮

- 承接 v3.5.80.1（用户反馈「仍没有解决」）。若**读取用 Secret 本身无权读通讯录详情**（48009），user/get 补全那条路根本到不了——本版从两头解决：
- **自动纠正填反**：`fetchDirectory` 先探读取 Secret，48009 且有「管理用 Secret」就改用它读（很多人把「自建应用」Secret 填到了管理用栏、受限的「通讯录同步」Secret 填到了读取栏）。无需改配置即可拿到联系方式。
- **诊断按钮**：企业微信同步源行加「诊断」→ 逐步探 gettoken/读部门/user/list/user/get，只回有无不回明文，给出结论（两 Secret 填反 / 字段权限没开 / 读取 Secret 无权读），直接告诉你卡在哪一步。
- 测试：6 项诊断决策 + 8 项 fetch 回归全过。真实企业微信未联调（本机无企业微信企业），诊断按钮即为真实环境定位用。

## v3.5.81 — iOS 人员管理（按组织 + 第三方同步源部门树）

- 手机端应用中心「管理工具」新增「人员管理」磁贴：系统管理员看全部组织、组织管理员看自己管理的组织。
- 按第三方同步源（企业微信/飞书）的**部门树**（缩进层级）+ 未分配/待分配/已挂起分组查看成员；搜索姓名/UID/邮箱。
- 成员详情：联系方式（手机/邮箱/企业邮箱）增删改（改企业邮箱 a@→b@ 即在此）、重置登录密码、停用/启用——全部复用 v3.5.79/80 的组织管理员 scoped 接口（限本组织成员）。
- 后端仅加 `/user/app-center` 的 `members` 工具标志，不加新写接口。部门增删改/同步源配置仍在网页端。
- ⚠️ iOS 靠 GitHub Actions 云端编译验证；真机交互需装机确认。

## v3.5.80.1 — 修企业微信同步拿不到手机/邮箱/企业邮箱（改用 user/get 补全）

- 🐛 根因：`fetchDirectory` 优先走批量 `user/list`，企业微信自 2022 起限制该接口——返回成员与姓名却剥掉手机/邮箱/企业邮箱、且不报错；逐个 `user/get` 才是读敏感字段的受支持接口。原代码只在 user/list 抛错时才回退 user/get，而它不抛错，于是 user/get 永不被调用，联系方式恒空。
- 修：user/list 成功后若无任何成员带联系方式，就逐个 `user/get` 补全；仍拿不到则保留 user/list 结果（有姓名、不白降级）。user/list 本就带联系方式的情况原样保留。
- `no_contact` 警告更新：已用 user/get 尝试仍为空=企微字段权限天花板，指引到「自建应用 → 通讯录 → 可调整字段权限/成员详情」勾选手机/邮箱/企业邮箱，或改用批量导入。
- 测试：`scratchpad/wecom-contacts-fetch-test.js` 8 项全过（含剥空→补回、user/get 也拿不到→保留、48009 占位）。真实企业微信未联调。

## v3.5.80 — 管理端直接改成员联系方式（手机/邮箱/企业邮箱）

- 管理端 + 用户端「我的组织」可直接编辑成员的手机/邮箱/企业邮箱（如企业邮箱 a@→b@），这些值也喂疑似重复识别。
- `contacts.updateContact` + `PATCH /admin/users/:id/contacts/:cid` / `PATCH /user/contacts/:cid`；主要联系方式改值会镜像回登录主字段（被他人占用则不镜像）。admin 联系方式接口放开给组织管理员（限本组织成员）。
- 前端：用户详情联系方式行加「编辑」；「我的组织」成员行加「联系方式」弹窗（编辑/删除/添加）。
- ⚠️ 企业微信「传不回来」是其敏感字段读取权限问题（需后台授权），非代码 bug；本版补的是人工直接改这条路。
- 下一步：iOS 人员管理（按企业微信/飞书部门树），单列。

## v3.5.79 — 组织管理员 scoped 写能力（停用/启用、重置密码、本组织门禁）

- 承接 v3.5.78，按用户确认放开组织管理员在**本组织范围内**的写：停用/启用成员、重置成员密码、管理本组织门禁（门+规则）。分组/标签（平台级）不放开。
- 后端：`orgAdminMemberDenied`/`orgAdminDoorDenied` 两个范围 helper；相关 user/door/rule 写接口改 `requireAdmin(2,{orgAdmin:true})` + 范围校验（12 处 opt-in = 3 读 + 9 写）。实体卡/人脸/访客码/联邦/伙伴应用仍系统管理员专属。
- 前端：门弹窗加「归属组织」（组织管理员锁定本组织、系统管理员可选全局/组织）；门禁页对组织管理员只留「门/通道」；成员停用启用+重置密码放在「我的组织」成员行。
- dev 实测 + 回归；门↔组织归属此前无 UI（存量门皆全局），本版补上。

## v3.5.78 — 修组织管理员越权 + 管理端可达性重做（安全）

- 🔴 安全：v3.5.76 让 `requireAdmin` 对组织管理员「读写全放行、接口层自己拦」，但 177 个 requireAdmin 接口只有 ~6 个真做了组织过滤，其余 ~170 个（写系统配置、授权、下载整库备份…）对组织管理员敞开 = 提权。改为 `requireAdmin(level, {orgAdmin})` **默认拒绝组织管理员**，只给 3 个已验证范围过滤的 GET（/admin/users、/admin/logs、/admin/access/doors）opt-in。组织管理员真正要用的功能走 requireAuth+canManageOrg，不受影响。
- 🐛 组织管理员进不去管理端（setMode 硬判 role!=='admin'）、刷新回退、默认落地页锁定、菜单含全局「组织管理」——全部修正：`setMode` 改判 `adminRole==='none'`、`bootToLastPage` 纳入 org_admin、新增 `firstAdminPage()`、`ORGADMIN_PAGES` 去掉 adm-oauth（收窄为 设备/日志）。顺带修好限权管理员同样的进入/落地问题。
- dev 浏览器实测 + 回归通过；成员管理仍走用户端「我的组织」。组织管理员的 scoped 写能力（停用/重置/门禁规则等）待确认能力边界后单列一版。

## v3.5.77.1 — 企业微信登录二维码改为网页登录跳转（用户反馈）

- 电脑端企业微信登录的二维码调不出来——根因是旧的内嵌 `WWLogin` JS-SDK（`wwcdn.weixin.net.cn`）已失效。改为点「企业微信」直接跳 `/auth/wecom`，后端跳企业微信「网页登录」（`login.work.weixin.qq.com/wwlogin/sso/login`，自带扫码 / 一键登录）。企业微信内 / 手机端的应用内授权行为不变。

## v3.5.77 — 按组织分站点（多租户分域）（用户反馈）

- 每个组织可在「组织管理」里设一个「独立站点域名」（`oauth_subjects.domain`）；系统配置加 `MULTITENANT_BASE_DOMAIN`（多租户主域名），`<组织码>.主域名` 自动指向对应组织（子域通配）。两者都支持。
- 请求按 Host 识别组织站点（`orgByHost`）：命中某组织的独立域名或子域通配时，登录页只显示该组织的登录凭证、`/public/orgs` 只返回该组织；登录页顶部显示「正在登录 · XX」。未命中则维持多组织通用。

## v3.5.76 — 组织管理员进管理端（完整菜单限本组织）+ 系统配置子菜单重组织（用户反馈）

- **组织管理员管理端**：组织管理员（非系统管理员、被指定为某组织的组织管理员）登录后进入管理端，看到组织维度菜单（用户管理 / 组织管理 / 设备管理 / 门禁管理 / 登录日志），平台级菜单隐藏；数据自动聚焦到其管理的组织，且不能切换到别的组织。后端 `/user/me` 回 `org_admin`、`requireAdmin` 识别组织管理员（`req._orgAdmin`）、`/admin/users` `/admin/access/doors` `/admin/logs` 等接口按组织管理员限本组织。
- **系统配置子菜单重组织**：「数据备份」「域名验证」从侧边栏独立菜单改为系统配置子菜单（侧边栏跳转入口，原菜单隐藏）；「短信区号通道」已并入「消息通知」。

## v3.5.75.2 — 合并记录折叠 + 额外凭证按组织过滤 + API 文档外链 + 删除实名权限（用户反馈）

- 账号详情「合并记录」改为默认折叠、点标题展开；「注销与删除 → 账号合并记录」卡改为可折叠 `<details>`。
- 组织管理页「额外主体（登录主体）·凭证」跟随顶栏「当前组织」下拉过滤：聚焦某组织时只显示该组织的主体。
- 「API 调用 → 接口文档」顶部加 GitHub `API-docs.md` 外链入口。
- API key 创建放宽到 A2+（`requireAdmin(2)`）；`users:kyc`（删除实名）scope 非 A1 创建时 403（需 A1 创建/批准）。
- 菜单「环境变量」改名「系统配置」；「短信区号通道」并入系统配置「消息通知」分类（侧边栏子项 + 顶部入口）。

## v3.5.75.1 — 成员列表手动改部门时清除待分配/挂起状态

- 补 v3.5.75 的状态一致性：成员列表里直接「存部门」改成员部门时，同时把 `pending` 清 0（待分配/挂起 → 已分配），避免「待分配列表还显示他、但实际已有部门」的不一致。待分配区的「分配」按钮（带出站移动）逻辑不变。

## v3.5.75 — 通讯录同步「待分配成员」工作流（用户反馈）

- 每个同步源可预设一个「待分配部门 ID」：同步拉成员时，位于该部门的成员**不自动分实际部门**，标记为「待分配」（`org_members.pending=1`）。
- 组织成员弹窗新增「⏳ 待分配成员」折叠区：列出待分配成员，逐个选部门后「分配」（更新 SSO 部门归属 + 出站把成员从待分配部门移到目标部门）或「挂起」（`pending=2`，暂不处理）。成员列表里待分配/挂起成员有对应徽章。
- 分配出站只作用于「目标部门有对应同步源类型 ext_id」的同步部门；手动部门只在 SSO 内改。挂起的成员同步时不被重新标记待分配。

## v3.5.74.4 — 同步源列表加「选部门」入口 + 用户管理按组织过滤（用户反馈）

- **同步源「选部门」入口**：组织成员弹窗的同步源行上加「选部门」按钮，点一下直接打开同步源弹窗并自动加载部门树（不用再「编辑 → 加载部门」两步）。
- **按组织管理补全到用户管理**：顶栏「当前组织」下拉切换后，除设备/门禁外，「用户管理」列表也按组织过滤（`/admin/users?org=` 只列该组织成员），列表计数标「该组织成员」。切回「全部」恢复全量。

## v3.5.74.3 — 出站建号：无手机号的成员跳过飞书（不当作失败）

- 飞书 `mobile` 单独必填、不能只用邮箱替代，所以成员没手机号时飞书建号必然失败（常见于企业微信同步进来、没回传手机号的成员）。改为：出站建号时成员无手机号 → **跳过飞书**（企业微信仍正常建号），结果标「⏭ 跳过」并附原因，不再当成「✗ 失败」。前端 `_pushToast` 结果弹窗区分「成功 / 跳过 / 失败」。

## v3.5.74.2 — 修飞书出站建号 99992402（employee_type / mobile 必填）

- 🐛 根因：飞书 `POST /contact/v3/users` 有 **4 个必填字段**——`name`、`mobile`、`department_ids`、`employee_type`。此前只传了 name、可选传 mobile/department_ids，**一直没传 `employee_type`**，手机号为空时也静默省略 `mobile`，飞书因此持续报 99992402 field validation failed。
- 修：`createMember` 补 `employee_type: 1`（正式员工）；`mobile` 改为必填（为空明确报「手机号必填」，非空按 E.164 补 +86）；`department_ids` 仍必填。缺任一必填字段都返回可读的中文报错，不再让飞书回含糊的 99992402。

## v3.5.74.1 — 修飞书出站建号 99992402（department_ids 必填）

- 🐛 根因：飞书 `POST /contact/v3/users` 的 `department_ids` 是**必填**字段，且根部门 `"0"` 不能作成员归属。飞书同步源没选具体部门时 `deptIdsOf` 返回 `['0']`，旧代码把它过滤后为空、就不传 `department_ids`，飞书报 99992402 field validation failed。
- 修：出站建号时飞书的 `department_ids` 优先用「成员归属部门」的飞书 ext_id（`org_departments.source='feishu'` 的 `ext_id`），否则回退同步范围（去掉根部门 "0"）；仍为空则**明确报「未确定成员归属部门」**，不再让飞书回 99992402。顺带：`createMember` 对 mobile 校验 E.164（非法不传）、email 校验格式（非法不传）、name 空明确报错；飞书 `call` 的错误信息透传 `field_violations`（具体哪个字段错）。

## v3.5.74 — 临时 / 限权管理员（用户反馈）

- **限权管理员**：从管理员等级派生，限定「能管的应用 + 组织/分组范围 + 生效时段」，到期自动失效。数据表 `limited_admins`，管理端「限权管理员」页（超管）增删授权。
- 限权管理员登录后：只有「应用管理」「组织管理」两个菜单；读权限等同 Lv.3，写操作严格限制在授权范围内（应用写按 apps 列表、组织写按 scope_id；不勾应用=不限应用，范围 all=不限）。
- 生效时段：`valid_from`/`valid_to`，`requireAdmin` 中间件在每次请求实时判（过了截止就失效，无需等 token 过期）。审计 `admin.limited_granted/revoked`。

## v3.5.73 — 通讯录固定时间点同步 + 成员搜索 typeahead（用户反馈）

- **通讯录自动同步加「每天固定时间点」**：同步源可配 `schedule_times`（如 `03:00,15:00`，本地时间），非空时优先于 `interval_hours`；到点且「上次同步早于该点」才跑（漏跑会补一次，不会重复刷）。
- **成员搜索 typeahead**：把「按账号加入 / 授给谁 / 绑定实体卡」这类盲输 UID 的输入，改成边输边列匹配成员（名字 + UID + 邮箱/手机）可选，选中填唯一 UID。复用 `/admin/users?q=`。

## v3.5.72 — 部门按通讯录连接隔离 + 部门增删限权（用户反馈）

- **部门按通讯录连接各成一套独立树**：`org_departments` 加 `source_id`（指向 `dir_sync_sources.id`，手动部门为空），部门 upsert 唯一键从「组织 + 来源类型 + 外部 id」改为「连接 + 外部 id」——同一组织下接两个企业微信 / 飞书时，各连接的部门互不串，避免同名部门混成一棵。
- 升级迁移：已有同步部门按「组织 + 来源类型」回填到对应连接（每类型取第一个连接）。
- **部门增删限权**：同步出来的部门由通讯录管理、只读（不可手动改名/删除/移动）；只有手动部门可增删改，仍走组织管理员/系统管理员权限（`canManageOrg`）。手动部门也不能挂到同步部门下（避免两棵树交叉）。
- 前端组织成员弹窗的「部门（树状）」区按连接分组显示（手动部门 / 各企微·飞书连接），同步部门标「同步」，下拉也用 optgroup 分组。

## v3.5.71 — 手机号带国家码存储 + 按区号路由短信凭证（用户反馈）

- **手机号带国家码存储**：手机号现在带国家码（`+8613800000000` / `+85212345678`）；存量裸 11 位（中国大陆）启动时自动补 `+86`。后端 `parsePhone` 按常见国家码前缀表解析、`normalizePhone` 把裸 11 位补默认区号、`isPhone` 支持 +86 严格校验与其他区号宽松校验。登录/注册/验证码/改绑/建号/导入/组织建成员/开放 API `/v1/sms/send` 等所有手机号入口统一走归一化。
- **默认区号可配**：环境变量 `DEFAULT_PHONE_CC`（默认 `+86`），系统配置「消息分发」组里可改；裸 11 位手机号按它补全。
- **按区号路由短信凭证**：管理端新增「短信区号通道」页（`/admin/sms-channels` CRUD），每个国家码可配一套 QWQ Message 凭证（地址/密钥/通道组/模板），像添加登录凭证那样。发短信按 `组织覆盖该区号 > 全局区号通道 > 组织默认凭证 > 全局短信凭证` 优先级路由；没单独配的区号回退全局。组织也可在「组织管理」里按区号覆盖自己的短信凭证（`oauth_subjects.sms_channels`）。
- 登录页注册面板的手机号下拉区号现在真正生效（提交时拼进手机号）；登录/验证码登录的账号框也认带国家码的手机号。

## v3.5.70.5 — 修出站建号：企业微信 userid 冲突错误码 + 飞书根部门

- 企业微信 userid 冲突（60102）现在正确走「增补部门」，之前误写成 60106（邮箱已存在）。
- 飞书建号过滤掉根部门 "0"（虚拟根不能作成员归属），修复 99992402 field validation failed。

## v3.5.70.4 — 修飞书出站建号：手机号带 +86

- 飞书建号时手机号补 `+86` 前缀（E.164 格式），修复 `99992402 field validation failed`。

## v3.5.70.3 — 修出站建号：飞书 user_id 非法 + 企业微信手机号已存在

- 飞书出站建号不再传 user_id（组织内 UID 不合法），改为飞书自动生成 open_id 后取回写映射。
- 企业微信手机号已在通讯录时（60104）返回友好提示「请用通讯录同步拉取绑定」，不再重复建号。

## v3.5.70.2 — 出站建号失败时弹窗显示详细错误

- 出站建号失败时改用弹窗显示每个同步源的具体错误（含 errcode /「无写权限」原因），之前 toast 只显示「失败：企业微信」且 2.5 秒就消失、看不到原因。

## v3.5.70.1 — 修出站建号失败（企业微信 department 应为整数数组）

- 修复企业微信出站建号报错：`user/create` 的 `department` 要求整数数组，之前误传字符串数组，现改为整数（空则默认根部门）。并改进「无写权限」提示，明确「通讯录同步 Secret」与「自建应用 Secret」的区别。

## v3.5.70 — 管理端「当前组织」切换

- 管理端顶栏加「当前组织」下拉：管理员（系统管理员 + 组织管理员）可切到某个组织，设备管理、门禁管理随之聚焦到该组织，顶部显示「当前组织：X」并可「返回全部」。
- 保留管理员能力（不降级为普通用户）；组织管理员下拉只列自己管理的组织。

## v3.5.69 — 出站 provisioning：成员加入/离开组织自动增删企业微信/飞书账号

- 成员加入组织时，可勾选「同步到企业微信/飞书建号」——对启用且有写权限的通讯录同步源自动建号（外部标识用组织内 UID 或随机码），已存在则增补部门、不覆盖多部门。
- 成员移出组织时，强确认后在企业微信/飞书里删除其对应账号。成员行加「同步」按钮可事后补建号。

## v3.5.68.1 — 修部署失败（删除未使用的 upsertExt 语句）

- 修复 v3.5.68 导致 Zeabur 部署失败的问题：`org_departments` 的部分唯一索引与一个未使用的 `ON CONFLICT` 冲突目标不匹配，导致数据库初始化崩溃。删除该语句（实际同步逻辑用「先查再 insert/update」，未受此语句影响）。

## v3.5.68 — 正式树状部门体系（成员按部门归属 + 通讯录同步自动建部门 + 门禁部门授权）

- 组织成员从「自由文本部门」升级为正式的树状部门：每组织一套部门树，成员归属到具体部门节点，组织成员弹窗可管理部门（新建/改名/删除，删除时成员置空、子部门上提）。
- 通讯录同步（企业微信/飞书）自动把外部部门（含父子关系）建成部门树，并把成员归到对应部门。
- 门禁授权规则新增「按部门」维度，可按部门批量放行/排除。

## v3.5.67 — 组织成员管理补齐：按组织建成员 + 分配登录凭证 + 成员部门

- 组织成员弹窗新增「➕ 新建账号并加入本组织」：为还没有平台账号的人直接建号 + 入组（可同时设部门、组织内UID）。
- 成员行新增「登录凭证」：给成员绑定/解绑三方登录（选平台 + 填其在该平台的标识，如企业微信 UserId、飞书 open_id），绑定后该成员用那个三方登录即落到此账号。
- 成员可设「部门」（自由文本，如「技术部/后端组」）：行内输入 + 存部门，名字旁显示 🏢 部门徽章。

## v3.5.66 — 批量导入支持多手机/多邮箱（企微回不了字段时用导入代替）

- 批量导入组织成员（管理端粘贴 + 开放 API /v1/orgs/:sid/members/import）现支持一人多手机/多邮箱：第一个有效值做登录主字段，其余写进「成员多联系方式」。
- 粘贴格式：第一列可填多个手机/邮箱，用分号 `;` 隔开，如 `13800138000;a@x.com;a@corp.com, 张三, EMP0001`。
- 认人改为「任一邮箱/手机命中即同一人」。适用于企业微信通讯录同步 Secret 读不到手机/邮箱（权限天花板）时，改用导入补全联系方式。

## v3.5.65 — 疑似重复识别加跨平台线索 + 企微空字段提示

- 疑似重复账号识别新增跨平台线索：外部通讯录「应用内姓名 / 组织内UID」相同（如企微与飞书的同一人 MilkSU）、手机号相同（含多联系方式）、邮箱改为完整匹配并纳入多联系方式——这些同人账号现在会归组，由管理员手动确认合并。
- 企业微信同步若有成员取到姓名却没手机/邮箱，同步结果会提示「请到企业微信后台给自建应用/通讯录 Secret 开放手机号、邮箱字段的读取权限」（字段权限在企微侧，代码无法绕过）。

## v3.5.64 — 企业微信通讯录「主动同步」也灌多联系方式

- 企业微信通讯录同步（主动拉全员 / 回调实时同步，均已存在于 dirsync-wecom）现在会把成员的手机 / 个人邮箱 / 企业邮箱同时写进「成员多联系方式」(user_contacts)——此前只有登录过的人才有多联系方式，现在主动同步进来的人也有。
- 三条路（主动同步 / 回调实时 / 登录灌入）的联系方式数据统一；上限仍按组织、去重、静默跳过。

## v3.5.63 — 企业微信回传成员联系方式 + 成员多手机/多邮箱

- 企业微信登录现把成员的手机 / 个人邮箱 / 企业邮箱（`/cgi-bin/user/get` 的 mobile/email/biz_mail）作初始联系方式灌入（需应用有通讯录读取权限 + scope snsapi_privateinfo；权限不足静默跳过，不阻断登录）。
- 新增成员多联系方式能力：一个成员可挂多个手机/邮箱，上限按组织可覆盖（默认每人 10 手机 / 20 邮箱，`MEMBER_MAX_PHONES`/`MEMBER_MAX_EMAILS` 环境变量或组织弹窗可改）。
- 额外联系方式仅作资料，不用作登录标识符；账号页可把某条「设为主要」镜像到登录主字段。
- 管理端用户详情可增删联系方式；开放 API 新增 `GET /v1/users/:uid/contacts`（复用 users:read）。账号页三方凭证收进可展开折叠。

## v3.5.62 — 疑似重复账号批量识别与合并

- 用户管理新增「疑似重复账号」按钮（仅超级管理员）：一次列出所有可能是同一个人的账号组，每组标明线索——
  - 强线索：同一实名、同一个微信 / 飞书 unionid、企业微信同一 UserId（默认勾选）；
  - 一般线索：姓名相同（会忽略空格和「（企微）」这类括号注记）、邮箱 @ 前面相同（默认不勾，请逐组核对）。
- 每组选保留账号（默认资料最全的），勾选多组后一次合并；每组各有一条合并记录，30 天内可单独撤销。
- 不是同一个人的组可以标记「不是同一人」，之后不再提示（可恢复）。
- 实名不同的人、两个管理员不会被分到一组；公共账号、已删除账号不参与。

## v3.5.61 — 用户管理：勾选账号快速合并

- 用户管理勾选 2 个以上账号，批量栏多了「合并为一人…」（仅超级管理员）：弹窗列出每个账号的邮箱 / 手机、密码、实名、两步验证、Passkey、三方绑定、组织、积分，默认选资料最全的当保留账号，可改选；不能参与的账号（公共账号、管理员不能被并入、注销中 / 已删除、实名不是同一人）直接标出原因。
- 确认名单后再输入「合并账号」才执行；其余账号的绑定、组织成员、积分等转到保留账号后删除，合并后默认 30 天内可到「注销与删除 → 账号合并记录」撤销。
- 按账号 id 合并，同名账号也不会认错人。

## v3.5.60 — 飞书通讯录也能放在组织文件夹上共用

- 组织文件夹的「文件夹共用」面板，「+ 通讯录」现在可选**飞书（企业自建应用）**：App ID、App Secret、事件订阅只在文件夹上存一份，文件夹里的组织在「+ 通讯录同步」里选「套用文件夹通讯录」，各自勾选要同步的部门。
  - 同一个人同时在两个组织的部门里，只会有一个账号。
  - 飞书后台只用填一个事件订阅地址，通讯录一变，套用它的各组织都会自动同步一次。
  - 组织自己的飞书同步源可以「迁移」到文件夹（旧的事件订阅地址仍可用）；也能在文件夹上「按部门建组织」，同 App ID 的文件夹飞书登录凭证会一并设定给新组织使用。
- 已有组织套用时不能改连接的 App ID（换应用请另建一份）。

## v3.5.59 — 飞书通讯录同步 + 修飞书登录

- 新增**飞书通讯录同步**：用飞书「企业自建应用」，飞书免费版就能用（通讯录、登录、事件订阅类接口不占飞书的 API 调用额度）。在组织卡片「+ 通讯录同步」里选「飞书」，填 App ID / App Secret，加载部门勾选同步范围即可。
  - 和企业微信那套一样：可多选部门（含子部门）、按邮箱 / 手机认出已有账号、同步后绑定同一 App ID 的飞书登录、设默认组织密码且不覆盖成员单独的修改、离职 / 暂停 / 移出部门的人自动从组织移出、可定时同步、可「全部覆盖」。
  - 同一个人用别的飞书应用登录时也能认出来（按飞书 union_id），不会再建一个号。
  - 组织内 UID 可用飞书工号。
  - 可配置**事件订阅**实时同步：飞书通讯录一有变动约 10 秒后自动同步一次（支持 Encrypt Key 加密与签名校验）。
  - 本系统停用 / 删除账号时可同步暂停飞书成员；注销与删除的交接项、「异常账号」、「残留成员」都支持飞书成员（核验在职 / 暂停 / 离职，在飞书里暂停或删除）。
  - 应用的通讯录权限没开到根部门时，按权限范围里的部门同步，不会误把人移出。
- 修：**飞书登录一直失败**——换取 user_access_token 时从错误的位置读 access_token，永远拿不到。现在登录失败会在登录页显示飞书返回的错误码和原因；登录凭证没填回调地址时按当前访问的域名自动拼。

## v3.5.58.1 — 修企业微信应用内登录

- 企业微信接口出错时（登录码失效、Secret 不对、服务器 IP 不在企业可信 IP、回调域名不在可信域名等），登录页会显示具体原因和错误码，不再只显示「企业微信登录失败」；IP 不可信时会带上企业微信报告的 from ip，照着加进可信 IP 即可。
- 修：之前企业微信报错时仍继续往下走，会先建一个账号再绑定失败，留下无法登录的空账号（「异常账号」页里的孤立账号有一部分就是这样来的）。现在拿不到成员 UserId 一律不建号，建号和绑定在同一事务里。
- 不是本企业成员（只有 openid）的人不能再用企业微信登录（之前会用 openid 新建一个账号）。
- 读不到成员详情（应用可见范围外 / Secret 受限）时照常用 UserId 登录。
- 登录凭证没填回调地址时，按当前访问的域名自动拼 `/auth/wecom/callback`。

## v3.5.58 — 异常账号处理页

- 管理端新增「异常账号」页：列出账号存在、却没有任何能登录方式的账号（没有三方登录绑定、密码、邮箱、手机、Passkey，也没有组织密码），分三类显示：同步进来但没绑上登录、在组织里但无法登录、孤立账号。
- 同步进来但没绑上登录的，能找到同一企业的企业微信登录凭证就可以「补绑企业微信登录」，补绑后即可用企业微信登录。
- 勾选后可批量删除：先选企业微信里的成员怎么处理（一并删除 / 禁用 / 保留），再确认名单，最后原样输入「删除 N 个异常账号」。企业微信那边删除失败的账号不会被删除，会列出原因；选保留的成员会出现在「注销与删除 → 企业微信残留成员」里。删除仍按账号删除规则执行，保留期内可恢复。

## v3.5.57 — 删除账号时企业微信登录账号也要核验 + 残留成员清理

- 修复：账号在本系统删除了，企业微信里人却还「在职」。原因是只用企业微信登录过、不是通讯录同步进来的成员，删除时只「自动解除登录绑定」，不要求先在企业微信里处理。现在只要这家企业配了通讯录同步（组织自己的或文件夹的），这类登录账号也会进交接清单，要在企业微信里禁用 / 删除（或核验已离职）后才执行删除；进行中的旧申请打开时同样会补上这一项。
- 「注销与删除」页新增「企业微信残留成员」：点「检查企业微信」，列出已删除账号（保留期内）绑定过的、企业微信里还在的成员及其状态（在职 / 已禁用 / 已退出 / 已不存在），可勾选后在企业微信中禁用或删除，要输入「禁用 N 个企业微信成员」这类确认语。现在已被正常账号使用的 UserId 不会列出、也不能操作。
- 「用户管理」左侧人员列表改为占满窗口高度，不再在底部留一截空白、把人截掉。

## v3.5.56 — 公告可推送到 Webhook / 群机器人

- 发布 / 编辑公告的弹窗里新增「同时推送到 Webhook / 群机器人」勾选：勾上就把这条公告推到通知分组（飞书 / 钉钉 / 企业微信群机器人或自定义 Webhook），不再只能靠「推送类别」里的公告开关。编辑时勾选会以「公告更新」推送。
- 还没配置通知分组时，勾选框置灰，并提示先在 QWQ Message 分发中心建分组，再到「环境变量 → 消息通知 → 系统通知（Webhook / 群机器人）」填分组编号。
- 推送类别里开了「公告发布」时，新建公告默认勾选；这次不想推可以取消。停用状态的公告不推送。

## v3.5.55 — 用户管理批量操作

- 「用户管理」账号列表每人前面加了勾选框，表头可全选当前列表；搜索换条件后已勾选的人保留。勾选后上方出现批量操作栏：启用、设分组、加标签、去标签、调整积分、停用、删除。
- 停用、删除、调整积分属于危险操作：先列出名单确认，再要原样输入「停用 N 个账号」这类确认语（N 是人数）才执行。
- 每个账号仍按单个操作的规则逐个校验：不能停用 / 删除自己和同级或更高级别的管理员，删除按原有权限直接删除或进入审批，积分不能扣成负数。一个失败不影响其他人，失败的会列出原因，并保持勾选方便重试。

## v3.5.54 — 积分排行

- 积分商城新增「积分排行」Tab：按积分从高到低列出前 N 名（默认 50，可设 10~100），前三名带奖牌，自己的那一行高亮；不在榜内也会显示「你排第几名」。
- 默认开放。管理员在「积分商城 → 积分配置 → 积分排行」可关闭，关闭后用户端不再显示这个 Tab（手机 App 的「更多 → 积分排行」入口也一并隐藏）。
- 只统计正常在用的账号，公共账号、停用、已合并、注销中 / 已删除的账号不上榜；开放 API 的积分排行榜同样按这个口径。

## v3.5.53 — 组织名称不能重复

- 新建组织、给组织改名时，名称已被其他组织占用就不能保存（全角 / 半角括号、空格、大小写视为同名），提示「组织名称已被占用」。
- 「按部门建组织」里已有同名组织的部门不能勾选，标「已有同名组织」；接口层面也会跳过同名部门并告知。
- 升级前已经重名的组织在组织管理里标「⚠️ 重名」，可以把多余的改名或删除；它们照常可用，只是不能再改成别的已占用名称。

## v3.5.52 — 系统通知：经消息分发推到 Webhook / 群机器人

- 「系统配置 → 消息通知」新增「系统通知（Webhook / 群机器人）」：在 QWQ Message 分发中心建一个 Webhook 或飞书 / 钉钉 / 企业微信群机器人分组，把分组编号填进来，系统就会把重要事件推过去，可以点「发送测试通知」验证。
- 能推的事件：账号注销 / 删除申请（含等待审批）、账号删除 / 恢复 / 彻底清除、账号合并与撤销、高危权限授予与撤销、通讯录同步失败与发现重复账号、数据备份失败、同一实名账号数超限、系统一键更新、新公告。可以按类别选择，默认除公告外全部推送。
- 通讯录同步一直失败时只在第一次（或失败原因变了）推送，不会每次定时同步都推；推送失败不影响业务本身。

## v3.5.51 — 交给文件夹的通讯录 / 登录凭证要组织自己设定才用；按企业微信部门自动建组织

- 把组织的通讯录或登录凭证迁到文件夹，现在只是「交给文件夹」：组织不再自动套用 / 使用。组织要继续同步，在组织的「+ 通讯录同步」里选这份文件夹通讯录（或在文件夹面板点「套用到组织…」）重新选部门；已经同步进来的成员保留，以后再套用会按企业 + UserId 认回同一账号，不会重复建号。企业微信后台填的旧回调地址继续有效。
- 文件夹里的登录凭证改为由组织设定是否使用：组织卡片上点「使用 / 不再使用」，或在文件夹面板「设定使用的组织…」勾选。只有设定使用的组织，同步时才会把成员绑定到这套凭证、才在同人合并范围内。升级前已有的文件夹凭证自动设定给当时在该文件夹里的组织，行为不变。
- 文件夹通讯录新增「按部门建组织…」：从企业微信拉回部门树，勾选的每个部门建一个同名组织放进文件夹，套用这份通讯录、只同步该部门（含子部门），同企业的文件夹登录凭证一并设定给新组织使用，可选建好后立即同步。

## v3.5.50 — 企业微信成员不再被拉成两个账号；读 / 写两份 Secret；系统内弹窗

- 修：企业微信成员有时会出现两个账号。原因是认人只看「这个同步源的映射」和「它要绑定的那一个登录凭证」——成员用同一企业的另一个企业微信登录凭证登录过，或同一企业被两个不在同一文件夹的组织分别同步，就认不出来、又建一个号。现在同步和企业微信登录都按「企业 ID + UserId」认人（跨所有同步源和所有企业微信登录凭证，UserId 不区分大小写），认到了就把新的登录凭证也绑到那个账号上。
- 以前已经重复的账号：「组织管理」页顶部会列出来（同一 UserId 对应的几个账号，默认保留资料最全 / 编号最小的那个），超级管理员确认后合并，可在「账号合并记录」里限期撤销；同步结果里也会提示本次遇到几个重复的人。
- 企业微信同步源（及文件夹通讯录）分开两份 Secret：读取用「自建应用」Secret，另加可选的「通讯录同步 Secret（管理用）」专门用来在企业微信里禁用 / 启用 / 删除成员。之前只有一份时，用自建应用 Secret 去删除成员会报 48002。
- 撤销账号合并不再要求「先撤销后一次」：只有后一次合并真的改到了同一份数据（比如保留账号后来又被并进了别的账号）才需要倒序撤；只是把几个账号先后并进同一个保留账号的，可以按任意顺序撤销，积分按每次的增量扣回。
- 控制台里所有浏览器原生的提示框 / 确认框 / 输入框都换成了系统内的弹窗（回车确认、Esc 取消，删除类操作按钮标红，富文本插入链接时保留选中的文字）。

## v3.5.49 — 注销 / 删除账号时三方账号一并摘除，交接项改由系统核验

- 账号删除执行时，它绑定的三方登录账号（企业微信等）和通讯录成员映射会从这个账号上摘掉并封存：保留期内不能再用这些三方账号登录，也不能把它们绑到别的账号；通讯录同步不会再给它们建号或关联。管理员在已删除账号的详情里能看到被封存了哪些外部账号。恢复账号时原样放回，彻底清除时一并删掉。
- 交接清单不再靠勾选：企业微信成员这一项要在企业微信里删除或禁用后才算完成，系统会实时查企业微信核验（「重新核验」）；管理员也可以直接在清单里点「在企业微信中禁用 / 删除」（需要有通讯录写权限的 Secret）。组织 / 分组管理员职责、名下设备按系统里的实际情况自动判断，管理员可在清单里一键处理。只有「重要应用」系统查不到，由管理员确认，本人不能自己勾。
- 升级前已经删除、但三方账号还挂着的账号，升级后启动时会自动补摘并封存。
- 正在注销或已删除的账号不能参与合并。

## v3.5.48 — 撤销合并 + 注销与删除批量操作

- 账号合并可以撤销：合并后 30 天内（「系统配置 → 账号注销」的 MERGE_UNDO_DAYS 可改，0 = 不能撤销），在「注销与删除 → 账号合并记录」或保留账号的详情里点「撤销合并…」，输入「撤销合并」确认。被并入的账号连同原来的登录绑定、组织成员关系、积分、备忘录、登录记录原样恢复；合并之后保留账号上又改过的内容保留现值。同一批账号合并过多次时，要从最近一次往前撤。
- 「账号合并记录」列出每次合并：保留哪个账号、并入了哪些（姓名 + UID）、谁在什么时候用什么方式合并的（含绑定三方账号时自动并入空壳账号的情况）。本版之前的合并从审计存证里列出来，只能看、不能撤销（当时没有记改动日志），只能从数据备份找回。
- 超级管理员和做这次合并的人可以撤销；组织管理员能看到并撤销自己做的合并。
- 「注销与删除」页可以勾选（含全选）后批量操作：批准、驳回、撤回、恢复、彻底清除（仅超级管理员）。先列出名单确认，再输入确认词（彻底清除 / 批准删除 / 恢复账号）才执行；逐条返回结果，失败的会说明原因。

## v3.5.47 — 文件夹共用通讯录与登录凭证 + 逐条迁移

- 组织文件夹上可以放一份「通讯录」（如企业微信）和共用的登录凭证。企业 ID、Secret、接收事件服务器只存一份；文件夹里的每个组织在「+ 通讯录同步」里选「套用文件夹通讯录」，各自挑要同步的部门、绑定方式、默认组织密码等。
- 一份文件夹通讯录在企业微信后台只填一个回调地址：成员变动推过来后，套用它的各组织都会自动同步一次；也可以在文件夹上「全部同步」。同一个人同时在两个组织的部门里时，会落到同一个账号（没有邮箱手机也能认出来）。
- 文件夹共用的登录凭证会出现在登录页，文件夹里的组织都能用它登录，同一人在整个文件夹范围内认作同一账号；同步时也可以自动绑定到它。
- 已有的组织自己配的通讯录 / 登录凭证不会自动搬：文件夹上会列出「可迁移」的每一项，管理员逐条点「迁移…」并输入「迁移」确认后才挪过去（同一企业已有文件夹通讯录就并进去）。迁移后已同步的成员、旧的回调地址都继续有效；不迁移照旧可用。
- 文件夹上的通讯录 / 凭证只有系统管理员能管；组织管理员能看到本组织套用的情况、启停和立即同步，但不能改同步范围。

## v3.5.46.1 — 合并后不再保留原账号 + 用户列表显示不全

- 合并账号后，被合并的账号不再以「已合并」状态留在用户列表里：它的登录记录、积分明细、兑换券、实名记录等历史全部转到保留账号，然后删除这个账号。升级前已经合并过的账号，系统启动时会自动按同样方式处理。
- 用户管理里左侧的人员列表改为跟随页面固定、在列表内部滚动，顶部显示总人数，人多时也能完整翻到底。

## v3.5.46 — 数据备份（本地目录 / Cloudflare R2，可多个同时开启）

- 新增「数据备份」页（仅超级管理员）：把整个数据库做成压缩快照，存到服务器本地目录或 Cloudflare R2 存储桶。可以添加多个目标、同时开启，每个目标单独设置自动备份频率（只手动 / 每小时 / 每天 / 每周等）和保留份数，旧的自动清理。
- 每个目标可设加密口令（AES-256-GCM）；存到外部存储桶建议加密。解密命令：`node server/backup.js decrypt 备份文件 输出.db.gz 口令`。
- 可以立即备份、查看备份文件并下载；每次备份的结果（文件、大小、失败原因）显示在目标上，并记入审计。
- 注意：备份里包含全部数据和系统配置里的密钥；Zeabur 等容器重新部署会清空本地磁盘，本地目录请挂持久卷或同时开 R2。

## v3.5.45 — 同一实名多账号：数量上限 + 按实名合并

- 同一个人（按实名认证认定）默认最多 3 个已实名账号，超过时新账号的实名认证不会通过，提示先合并。可在「系统配置 → 实名认证」修改（0 = 不限）。需要配置实名去重密钥（KYC_PSEUDONYM_SECRET）才能识别同一人。
- 已实名的用户在「账号设定 → 实名认证」里能看到同一实名下的其他账号（联系方式脱敏），勾选后输入「合并账号」即可并到当前账号。
- 超级管理员可以在用户详情里把任意账号合并到当前账号（不限组织），详情里也会列出同一实名的其他账号。

## v3.5.44 — 账号注销 / 删除 + 停用时同步暂停应用权限

- 用户可以在「账号设定」里注销账号：有 30 天冷静期，期间账号照常可用、随时可撤销；冷静期满后账号停用，90 天内管理员可以恢复，过了就把账号和个人数据彻底删除、找不回来。三个天数都能在「系统配置 → 账号注销」里改。
- 管理员可以删除账号，要原样输入对方 UID 确认。超级管理员和被授权「删除账号」的人直接执行；其他管理员发起的要比他级别高的管理员审批，没人审批就等 7 天后执行。管理员不能删除自己，也不能删除同级或更高级的管理员。超级管理员还可以把已删除的账号立即彻底清除。
- 删除前会做预检：账号关联了企业微信等外部通讯录账号、企业登录账号、组织 / 分组管理员职责、标记为「重要应用」的应用、名下设备时，会生成交接清单，每一项都标记完成后才会真正删除。应用编辑里可以勾选「重要应用」。
- 新增「注销与删除」页：查看进行中和已删除的申请，可以审批、驳回、撤回、勾选交接项。用户详情里也能直接发起删除、恢复、立即清除。
- 账号停用 / 删除后，已登录的会话立即失效（以前要等令牌过期），发给第三方应用的令牌也一起作废。通讯录同步源打开「停用时同步暂停」后，会同时把企业微信里对应的成员设为禁用，恢复时再启用。

## v3.5.43 — 账号详情补全 + 实名清除权限收紧 + 权限授权

- 管理端账号详情新增：所属组织（组织内 UID、所在文件夹、来源、是否组织管理员 / 设了组织密码）；登录方式按凭证列出平台、所属组织 / 凭证名和三方 UID；外部通讯录账号（企业微信 UserId、应用内姓名、部门）。
- 「姓名」改叫「显示名」，另列「真实姓名」，以实名认证为准；外部系统传回的姓名只作为「应用内姓名」展示。
- 实名清除收紧：用户自己删除实名默认不允许（系统配置「允许用户删除实名」填 true 才开放）；管理端清除实名只有超级管理员，或被授权的人能做。
- 新增「权限授权」页（仅超级管理员）：把「清除实名认证」「删除 / 注销账号」授给某人，并限定范围：全部用户、某组织成员、某组织文件夹、某分组、某标签。授权与撤销记入审计。

## v3.5.42.1 — 修复企业微信绑定绑不上、受限 Secret 同步只建了少数账号

- 在电脑浏览器里绑定企业微信时，之前跳的是只能在企业微信里打开的授权页，授权在企业微信自带浏览器里完成，回到 SSO 没有绑上，反而在企业微信那边新建了一个账号。现在浏览器里改走企业微信「网页登录」（扫码或电脑端一键登录），在同一个浏览器里回来，能正常绑上。之前多出来的那个账号，重新绑定一次会自动并进你的账号。
- 通讯录同步用的是受限的「通讯录同步」Secret 时，只拿得到 UserId，之前这些人一律不建账号（所以同步了 39 人，用户管理里没变化）。现在默认照样建号，姓名先用 UserId，换成自建应用 Secret 再同步会自动换成真名；同一人的几个号可在成员列表合并。不想这样可以在同步源里关掉。
- 同步时记下每个人在企业微信里的姓名（应用内姓名），只用于展示，不再当作账号的姓名覆盖。

## v3.5.42 — 手机端第三方登录改为点击跳转 + 应用内自动登录

- 手机上「第三方快捷登录」不显示二维码，现在微信 / 企业微信也改成点一下就登录：在微信 / 企业微信里直接授权登录；在普通手机浏览器里会提示到微信 / 企业微信里打开，并可一键复制本页链接。
- 在企业微信、微信、飞书、钉钉里打开登录页时，如果配置了该平台的登录凭证，会自动用它登录（例如企业微信自建应用里打开 SSO → 直接企业微信登录，不用再点）。企业微信改为静默授权，不再弹确认页。
- 同一平台配了多个凭证时会让用户选一个；也可以在凭证行点「应用内登录地址」复制带指定凭证的地址，填到自建应用的主页，打开就直接用这个凭证登录。
- 登录失败回到登录页、或退出登录后，不会又被自动登进去。可在「系统配置 → 第三方登录跳转 → 应用内自动登录」关闭或只对部分平台开启。
- 修复：只配了飞书 / 钉钉等跳转类登录时，打开登录页会被直接带去授权页。

## v3.5.41 — 同一人多个账号合并（企业微信一人多号）

- 企业微信里同一人有好几个账号时，因为企业微信不再提供手机号和邮箱，同步没法认出是同一人，会各建一个账号。现在可以把它们合并成一个。
- 组织成员列表会显示每个人对应的企业微信账号（UserId），发现同名成员时顶部会提示，可一键选中；也可以自己勾选多个成员，点「合并为同一人」，再选保留哪个账号。
- 合并后，这几个企业微信账号登录都会进入保留的账号，之后同步也不会再分开建号；登录绑定、组织成员关系、组织内 UID、积分等都转到保留账号，其余账号停用并标记为已合并。其中一个企业微信账号离职，只要还有别的账号在，人就不会被移出组织。
- 用户自己也能合并：登录后在「登录方式绑定」里绑定自己的另一个企业微信账号，那个账号原来自动建的空账号会自动并进来。
- 组织管理员只能合并只在本组织、没设平台密码 / 实名 / Passkey 的账号；其他情况由系统管理员操作。管理员账号不能被合并，实名是不同人的也不能合并。每次合并都记入审计存证。

## v3.5.40 — 域名验证文件（企业微信可信域名等）

- 管理端新增「域名验证文件」：把企业微信「可信域名」、微信公众号业务域名等平台给的验证文件（如 `WW_verify_xxxx.txt`）上传或粘贴进来，本站就会在 `https://本站域名/文件名` 提供它，不用再去服务器上放文件。
- 选择文件会自动带出文件名和内容；默认 72 小时后自动删除，也可选 1 小时 / 24 小时 / 7 天 / 30 天 / 永久或自定义，之后还能延期或手动删除。
- 仅超级管理员可用，添加、替换、延期、删除都记入审计存证；.html 也按纯文本提供，不会被当成网页执行。

## v3.5.39.1 — 修复企业微信接收事件服务器保存时报「openapi回调地址请求不通过」

- 企业微信校验地址时发来的加密串里常带「+」，之前被当成空格，导致签名和解密都对不上、校验失败。现在原样读取，校验能通过。
- 同步源编辑页会显示最近一次企业微信来校验的结果和失败原因（Token 不一致、EncodingAESKey 不一致、企业 ID 不符、还没在本系统保存等）；如果保存时报错但这里一直没有记录，说明企业微信访问不到这个地址。

## v3.5.39 — 企业微信接收事件服务器（实时同步）+ 兼容「通讯录同步」Secret 受限（48009）

- 通讯录同步源可以配置「接收事件服务器」：在同步源里生成 Token 和 EncodingAESKey，把页面上的 URL 一起填到企业微信后台「通讯录同步 → 设置接收事件服务器」。之后企业微信里成员或部门一有变动，约 10 秒后自动同步一次（一阵批量变动只同步一次）。成员改了 UserId 也能对上原来的账号。
- 修复同步时报「48009 api forbidden for contact assistant」：企业微信已限制「通讯录同步」Secret 读取姓名、部门名等信息。现在遇到这种情况会自动改用只读 ID 的接口继续同步——已关联过的成员照常同步、离职照常移出，新的人因为认不出是谁不会建号，并提示改填「自建应用」的 Secret。
- 配置页说明改为推荐使用自建应用的 Secret；常见企业微信错误（Secret 不对、IP 不在可信 IP、没有部门权限等）的报错会附上中文处理建议。

## v3.5.38 — 组织文件夹

- 「组织管理」页可以建文件夹，把组织归类：顶部有文件夹标签栏（全部 / 各文件夹 / 未归类，带数量），点某个文件夹只看它里面的组织。
- 选「全部」时组织按文件夹分组显示，每组可以折叠，最后是「未归类」。
- 组织卡片上的「📁 移到」可以放进某个文件夹、移出，或者新建一个文件夹并直接放进去；编辑组织时也能选所在文件夹，新建组织默认放进当前选中的文件夹。
- 文件夹可以重命名、删除；删除后里面的组织回到「未归类」，组织本身不受影响。文件夹只用于管理端归类，不影响登录和权限。

## v3.5.37 — 通讯录同步可选部门、同步默认凭证，单独改过的不覆盖

- 通讯录同步的范围可以多选部门（勾父部门即包含子部门）。点「加载部门」会列出当前 Secret 能看到的部门——适合用集团总公司的企业微信账号、但只开了某几个部门权限的情况。
- 每个同步源可以设置同步回来的默认凭证：把成员的企业微信 UserId 绑到哪些登录凭证（自动 / 指定多个 / 不绑定），以及默认的组织密码（只存加密哈希）。
- 成员被单独改过的（解绑或改绑登录凭证、改了或清了组织密码），普通同步不会覆盖；需要统一改回时，用行上的「全部覆盖…」并输入确认口令「全部覆盖」，操作会写入审计存证。
- 手动加入或导入的成员不会被设置默认组织密码；某个 UserId 已经绑在别人身上时，同步也不会抢占。

## v3.5.36 — 通讯录同步支持多个同步源；本站凭证改为列表管理

- 一个组织可以接多个通讯录同步源（例如多家企业微信），每个同步源像登录凭证一样单独添加、编辑、启用/停用、立即同步；同一个人在多家企业里时，要都离开才会被移出组织。原来的单个配置会自动迁移成一个同步源。
- 「组织管理」页的本站登录凭证不再把所有平台全部展开：只列已配置的平台，可以单独编辑、停用（只关闭登录入口，凭证保留）、删除，点「+ 添加凭证」再选平台。
- 组织的登录凭证行也加了「停用 / 启用」快捷按钮。

## v3.5.35 — 企业微信通讯录同步

- 组织可以对接企业微信通讯录：填企业 ID 和「通讯录同步」Secret、选一个部门，就能把该部门（含子部门）的成员同步成组织成员。
- 已有账号按企业微信 UserId / 邮箱 / 手机自动关联，匹配不到才新建；如果系统里配了同一企业的企业微信登录，同步的成员之后用企业微信登录会进到同一个账号。
- 企业微信里离职、禁用或移出部门的成员会从组织移出（手动加入的成员不受影响）；一次都没拉到人时不会移除任何人。
- 支持手动「立即同步」和每 1 / 6 / 24 小时自动同步；开放 API 新增 `POST /v1/orgs/:sid/dir-sync/run`。

## v3.5.34 — iOS 主屏幕快捷操作：出示开门码

- 长按 App 图标多了「出示开门码」，点一下直接全屏出示门禁动态码（App 没打开或在后台都可以；未登录会在登录后自动弹出）。
- 交接文档总览更新到当前版本（功能范围、目录、数据库表清单）。

## v3.5.33 — 导出的图片 / PDF 自带水印

- 开启「导出文件加水印」后，备忘录附件里的图片和 PDF 在查看、下载时由服务器把「查看人 + 时间 + 追踪码」直接烧进文件本身；绕过网页直接调接口拿到的也是带水印的文件，处理失败时不会退回原文件。
- 每次导出都有追踪码并记入审计存证；文件外泄后，管理员在「审计存证」页输入追踪码即可查到是谁、何时导出的。
- 服务器没有中文字体时会自动下载一次（固定版本 + 哈希校验）；下载不了也会保留 UID / 邮箱 / 时间 / 追踪码。
- 开放 API `PUT /v1/watermark` 新增 `burn` / `burn_text`。

## v3.5.32 — 手机端：身份核验 + 我的组织

- 核验员在 App「应用中心 → 管理工具」里多了「身份核验」：扫对方开门码，查看脱敏身份信息（不会消耗对方的码）。
- 「我的」页显示我所属的组织和组织内编号；「应用中心」左上角可切换组织，只看该组织开放给你的应用。

## v3.5.31 — 分组/组织管理员可在网页「门禁」页签发访客码

- 用户端「门禁」页新增「我签发的访客码」：分组管理员 / 组织管理员可以直接签发、查看、撤销自己发出的访客码（以前只能在系统管理员的管理端操作）。
- 安全收紧：非系统管理员签发访客码时，只能开放**自己有权通行的门**；只能看到和撤销自己签发的。

## v3.5.30 — 手机端应用中心加入管理工具（门禁 / 设备管理 / 用户管理）

- iOS「应用中心」顶部新增「管理工具」磁贴，按权限显示，和网页管理端用同一套接口，只是入口不同：
  - **门禁**：访客码（签发：选门 / 失效时间 / 次数 / 陪同人；撤销；二维码 + 分享访客链接）；管理员另有「门」列表和「通行记录」。
  - **设备管理**：列表、按类型筛选、搜索、登记、编辑、删除（组织管理员只看/只能登记到自己管理的组织）。
  - **用户管理**：搜索用户，左滑停用 / 启用（系统管理员）。
- 新接口 `GET /api/user/app-center`：告诉客户端该显示哪些管理磁贴（系统管理员 / 组织管理员 / 可签发访客码者；组织会话只算当前组织）。

## v3.5.29 — 门禁：门子码 + 禁入时段 + 访客陪同带入，主码默认 60 秒

- 主码（能开有权限的所有门）默认有效期 45 → **60 秒**（系统配置「主码有效期」可改，15~600）。
- **门子码**：用户/访客点某扇门可出示该门专属子码（只能开这一扇、一次性）。每扇门可独立设：只认子码、子码有效期、禁入时段、访客须陪同。
- **禁入时段**：门和访客码都能设（星期 / 时段 / 日期，多条，支持跨夜）；门的禁入时段对所有人生效（含访客、跨域访客、刷卡人脸）。
- **陪同带入**：访客码可指定陪同人；访客在设备上验码后进入「等待陪同人」，陪同人 2 分钟内在同一扇门扫自己的码（或刷卡/人脸）即双双放行；未指定陪同人时由签发人陪同。扫码终端显示黄色「等待陪同人」。
- iOS：门禁页点某扇门出示该门子码。
- API：`/v1/access/verify` 新增 `pending_escort` 结果与 `need_subcode`/`wrong_door_code`/`door_blackout`/`pass_blackout`/`need_escort` 原因；`/v1/access/check` 也受禁入时段约束并可完成陪同。

## v3.5.28 — 应用图片图标 + 我的应用文件夹 + App 应用中心改桌面式

- 应用可上传图片作为图标（png/jpg/gif/webp，≤512KB；SVG 不收）。应用编辑弹窗「上传图片 / 移除」；没有图片时仍显示 emoji。网页应用市场、管理端列表、授权页、登录过渡页、App 全部显示。
- 我的应用文件夹：每个人可以建文件夹整理自己的应用（像手机桌面），只影响自己的展示，不改可见性和授权。网页应用市场加文件夹筛选 / 新建 / 重命名 / 删除 / 📁 移到文件夹。
- iOS：应用页改为「应用中心」桌面式网格——显示图标（图片或 emoji，之前完全不显示）、文件夹（点开、重命名、删除）、点按/长按菜单（打开 / 授权 / 取消授权 / 移到文件夹）；保留搜索和分类。
- 说明：管理员定义的「分类」（v3.4.44）仍在，用于全局归类；文件夹是个人的。

## v3.5.27 — 独立安全≠只许密码：改为可叠加的组织附加管控

- 「独立安全」回归本意：组织独立管理下级成员、组织会话锁定不可切换；**登录方式沿用平台主策略**（组织密码 / 平台密码 / 验证码都可用），不再一刀切只许组织密码。
- 新增两项可选的组织附加管控（主体弹窗里勾选）：「必须使用组织密码」（成员未设组织密码时不回退平台密码）、「禁止验证码登录到本组织」。
- 独立安全组织走验证码登录同样得到锁定的组织会话。
- 兼容：已开独立安全的组织在升级时自动勾上「必须使用组织密码」，保持原有行为，管理员可随时取消。

## v3.5.26 — 组织登录收尾：验证码通道 + org-scoped 会话后端收口

- 「登录到组织（IAM 用户）」浮层新增「验证码」方式：邮箱 / 手机号 + 验证码（走该组织专属消息凭证）。只认已存在的组织成员、不自动建号；独立安全组织仍须组织密码。新接口 `POST /api/account/org-login-code`，同样执行组织 IP 白名单 / 登录时段 / 强制 2FA。
- 独立安全组织会话（org_scoped）「不可切换」从仅前端提示改为后端强制：不能用管理端、不能切公共账号；组织管理员权限只限当前组织；应用市场 / 授权 / OIDC 发起只认全局应用 + 本组织应用；组织停用、关闭直登或本人被移出后令牌立即失效。前端同步隐藏管理端切换与公共账号入口，判断以令牌为准。
- API-docs 新增 3.6.3「登录到组织」。

## v3.5.25 — 组织管理员的设备管理入口

- 用户端「我的组织」页新增「本组织设备」卡（仅组织管理员可见）：按组织 / 类型筛选、搜索、登记、编辑、删除。只显示归属自己所管理组织的设备；登记时必须选一个所管理的组织（后端同样校验）。
- 与管理端「设备管理」共用列表与弹窗逻辑（`loadDevices/renderDevices/openDeviceModal` 加 `ctx` 参数：`adm` / `org`）。后端接口不变（v3.5.21 已按组织管理员限权）。

## v3.5.24 — 组织登录通道执行组织登录策略（安全修复）

- 「登录到组织（IAM 用户）」(`/api/account/org-login`) 现在执行该组织的 **IP 白名单** 与 **登录时段** 策略（之前只在三方登录通道执行，组织登录可绕过）。组织级判定先于密码校验，拒绝时不泄露密码对错，并记登录日志。
- 组织「强制两步验证」在组织登录通道与三方登录通道一致：只看 `require_2fa`（不再要求同时开独立安全）。
- 策略判定抽成 `server/org-policy.js`（`withinLoginWindow` / `subjectGateError`），两条通道共用，防判定漂移。

## v3.5.23 — API-docs 逐接口补全

- `API-docs.md` 开放 API 从「选摘」补成全部 45 个 `/v1/*` 接口全覆盖：速查表补设备/水印行；新增 6.15 设备管理、6.16 水印策略、6.17 外部通讯录导入分节。
- 版本头更新、去掉选摘免责声明。

## v3.5.22 — 文档交接更新

- 把 CLAUDE.md / README.md / API-docs.md 追平到 v3.5.x 当前实现：功能清单、目录结构、数据库表清单、开放 API scope 表全部补齐。
- API-docs 仍为选摘（主干接口详，较新接口以 server/api.js 实现 + dashboard「API 调用」内置文档为准）。

## v3.5.21 — 设备管理（登记 + 台账）

- 新增「设备管理」：登记 Apple / Google / Microsoft 设备、自有协议门禁机 / 读卡器（`devices` 表，类型/序列号/状态/标签/备注）。
- 归属：可绑用户、可归属组织（登录主体）；系统管理员管全部，组织管理员只管本组织设备。
- 门禁机 / 读卡器可关联「门禁管理」里的门（`access_doors`）。
- 开放 API（scope `device:read`）：`GET /v1/devices` 台账同步 + `POST /v1/devices/{id}/heartbeat` 心跳上报。
- 本版为「登记 + 台账」；真实 MDM/协议纳管（下发配置/锁定/擦除）后续按需接入。

## v3.5.20 — 登录到组织（IAM 用户）+ 组织自有密码 + org-scoped 会话

- 登录页「登录到组织（IAM 用户）」入口（挪到忘记密码右边，主表单不再有抢眼的组织下拉）：选组织（显性下拉 / 组织码搜不显性）+ 账号 + 组织密码 → `POST /api/account/org-login`。
- 组织自有密码：`org_members.password_hash`，组织管理员可给成员设/清（`PUT/DELETE /admin/orgs/:sid/members/:uid/password`）。登录校验优先组织密码；独立安全组织必须用组织密码，非独立组织可回退平台密码。
- 独立安全组织（`oauth_subjects.independent_security`）：org-scoped 会话，登录后锁定当前组织、不可切换（顶部横幅提示 + 应用市场组织下拉禁用）；强制 2FA。
- 模型：复用平台账号 + 限定组织（非全新账号类型）；token 带 `org`/`org_scoped`，过 2FA 二段仍保留。

## v3.5.19 — 线性发行记录 + 自动 GitHub Release

- 新增本 `CHANGELOG.md` 作为线性发行记录（历史因发版工作流 `rm -rf .git` 会被重置，故用随仓库走的文件 + GitHub Release 留存线性记录）。
- 新增 `.github/workflows/release.yml`：推送 `v*` tag 时用 Actions 内置 `GITHUB_TOKEN` 自动创建/更新 GitHub Release，说明取自本文件对应小节（无需本地 gh 登录）。
- 约定：以后每次发版都在此追加一条，而不只是打 tag。

## v3.5.18 — 组织可见性收尾：成员跨组织复用 + 不显性组织（组织码登录）

- 组织「成员开放」(`members_open`)：其他组织管理员可查看并复用其成员（脱敏池 `GET /admin/orgs/:sid/shareable`），避免重复建号。
- 不显性组织：`org_code`（唯一短码）+ `direct_listed`（是否在登录页下拉列出）。登录页可用组织码搜索到不公开的组织直登（适用于临时）。
- `GET /api/public/orgs` 只列显性；`GET /api/public/org-by-code` 按码解析。

## v3.5.17 — 组织专属凭证·第三步：org-first 登录（闭环）

- 登录页「登录到组织」：发码/登录带 `org`，用该组织短信/实名凭证；登录后 `sso_current_org` 贯穿自助实名（成员才生效）。
- 公开 `GET /api/public/orgs`；支付宝 `kyc_pending.org_id` 保证回调查询用同组织凭证。

## v3.5.16 — 组织专属凭证·第二步：实名(KYC)

- `kyc.js` 加 `envGetter` 覆盖层（参数透传、并发安全），5 家服务商 + 支付宝签名链全部可按组织覆盖。

## v3.5.15 — 组织专属凭证·第一步：短信/邮件

- `message.js` 加 `resolveCfg(override)`，组织 `msg_config` 覆盖全局；`oauth_subjects` 加 `msg_config`/`kyc_config`/`allow_direct_login`。
