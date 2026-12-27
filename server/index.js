/**
 * 统一登录系统 - 主服务入口 v2.0
 */
require('dotenv').config();

// ── 第一步：把数据库中保存的环境变量注入 process.env ──
// 必须在所有其他 require 之前执行，确保 sms/email/oauth 等模块读到正确的值
//
// ⚠️ 本函数读的是【当前磁盘上的库文件】。恢复（导入全站数据）时，db.js 的 applyPendingRestore 要等到本函数之后、
//    require('./db') 时才把导入库换上来 —— 所以这里读到的是【旧库 / 全新库】的 env_config，导入库里的企业微信企业 ID、
//    消息分发密钥、各三方/实名密钥等根本没进 process.env（以前要再重启一次才生效，表现为「导入后企业 ID 丢了、
//    发短信走回打印模式」）。为此先记两组键，交给 db.js 换库后重新注入（见 db.js reseedEnvAfterRestore）：
//      __ssoPlatformEnvKeys —— 本函数运行【前】就存在的真·平台/容器环境变量（Zeabur 面板 / 容器 env，恢复时绝不覆盖）
//      __ssoDbSeededKeys    —— 本函数从库里补进 process.env 的键（恢复时若导入库里没有，应当清掉）
global.__ssoPlatformEnvKeys = new Set(Object.keys(process.env));
global.__ssoDbSeededKeys = new Set();
(function loadEnvFromDb() {
  try {
    const Database = require('better-sqlite3');
    const path = require('path');
    const dbPath = process.env.DB_PATH || path.join(__dirname, '../data/sso.db');
    const tmpDb = new Database(dbPath, { readonly: true });
    const rows = tmpDb.prepare(
      "SELECT key_name, value FROM env_config WHERE value IS NOT NULL AND value != ''"
    ).all();
    let count = 0;
    rows.forEach(({ key_name, value }) => {
      if (value && value.trim()) {
        // 只填补空缺，不覆盖已存在的环境变量（Zeabur/系统环境变量优先）
        if (!process.env[key_name]) {
          process.env[key_name] = value;
          global.__ssoDbSeededKeys.add(key_name);
          count++;
        }
      }
    });
    tmpDb.close();
    if (count > 0) console.log(`[ENV] 从数据库补充了 ${count} 个环境变量`);
  } catch (e) {
    if (!e.message?.includes('no such table') && !e.message?.includes('ENOENT')) {
      console.warn('[ENV] 数据库环境变量加载失败:', e.message);
    }
  }
})();

// ── 第二步：加载其他模块（此时 process.env 已含数据库中的值）──
const express   = require('express');
const session   = require('express-session');
const cors      = require('cors');
const path      = require('path');
const rateLimit = require('express-rate-limit');

const { isSetupDone } = require('./db');
const gate         = require('./gate');       // 访问前缀门（v3.5.134）
const setupRoutes  = require('./setup');
const oauthRoutes  = require('./oauth');      // 本系统 → 去登录微信/飞书等（消费方）
const providerRoutes = require('./provider'); // 第三方 → 用 QWQ SSO 登录（提供方）
const apiRoutes    = require('./api');

const app  = express();
const PORT = process.env.PORT || 11451;   // 平台一般会注入 PORT；自托管默认 11451

// Zeabur 等平台在反向代理后面：信任代理，让 req.protocol/req.ip 反映真实值
// （Passkey 的 origin 校验依赖正确的 https 协议判断）
// ⚠️ 安全（v3.5.163）：原先设 `true`（信任全部跳数）会让 req.ip 取自客户端可控的
// X-Forwarded-For 最左项 → API Key 可信 IP 白名单、组织登录 IP 策略可被伪造头绕过。
// 改为确切代理跳数，默认 1（Zeabur 等单层反代）。若前面还套了 Cloudflare 等多层，
// 用 env TRUST_PROXY_HOPS 调（如 =2）。设错的后果是 req.ip 认错（IP 白名单可能误拦合法
// 来源，属 fail-closed，不会变成可绕过），按部署实际拓扑调一次即可。
const trustProxyHops = (() => {
  const n = parseInt(process.env.TRUST_PROXY_HOPS, 10);
  return Number.isFinite(n) && n >= 0 ? n : 1;
})();
app.set('trust proxy', trustProxyHops);

// ── 基础中间件 ──
// CORS（v3.5.164 收紧）：原先 `origin:'*' + credentials:true` 是无效组合（浏览器对带凭证的请求
// 会拒绝通配 ACAO），等于从没生效过。改为：配了 CORS_ORIGIN（逗号分隔白名单）→ 反射白名单来源 + 允许凭证；
// 否则 → `*` 但不带凭证（对公开只读接口安全，且与此前「从未真正带凭证」的实际行为一致）。
// 嵌入登录的 /oauth/widget-config 自己按应用白名单回授 ACAO，不依赖这里。
const corsAllow = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(cors(corsAllow.length ? { origin: corsAllow, credentials: true } : { origin: '*', credentials: false }));
// 点击劫持防护（v3.5.164）：SSO 的登录 / 授权页绝不应被第三方 iframe（否则可做 UI 覆盖钓鱼）。
// 嵌入式登录走 embed.js + 弹窗，不是 iframe，因此 frame-ancestors 'self' 不影响它。
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  next();
});
// 留一份原始请求体：飞书事件订阅的签名（X-Lark-Signature）要对原始字节算（v3.5.59）
// 留一份原始请求体：① 飞书事件订阅签名要对原始字节算（v3.5.59）；② 开放 API 签名调用要对请求体哈希（v3.5.144，/api/v1/*）。
// 用 req.url 判断（含 .includes 以兼容访问前缀模式下的 /<prefix>/api/v1/...）。
app.use(express.json({ verify: (req, _res, buf) => {
  const u = req.url || '';
  if ((req.originalUrl && req.originalUrl.startsWith('/api/public/dirsync/')) || u.includes('/api/v1/')) req.rawBody = buf.toString('utf8');
} }));
app.use(express.urlencoded({ extended: true }));

// ── Session ──
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-session-secret',
  resave: false, saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  },
}));

// ── 访问前缀门（v3.5.134）：ACCESS_PREFIX 设了就隐藏整个人机界面，知道前缀才能进 ──
// 机器对接端点（OIDC / OAuth 回调 / 开放 API / 设备代理，见 gate.EXEMPT）始终放行，否则 SSO 会断。
app.use((req, res, next) => {
  const prefix = gate.normPrefix(process.env.ACCESS_PREFIX);
  if (!prefix) return next();                                  // 未开启
  const d = gate.decide(req.path, req.headers.cookie || '', prefix);
  if (d.action === 'exempt') return next();                    // 机器端点放行
  if (d.action === 'block') return res.status(404).type('html').send(gate.notFoundHtml());
  if (d.setCookie) {                                           // 敲门成功，种门票
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', gate.cookieHeader(prefix, secure));
  }
  req.url = gate.stripUrl(req.url, prefix);                    // 带前缀深链 → 剥成正常路径
  next();
});

// ── 安装守卫：未完成安装时，非 /setup 请求全部重定向 ──
app.use((req, res, next) => {
  if (
    req.path.startsWith('/setup') ||
    req.path.startsWith('/public') ||
    req.path === '/favicon.ico' ||
    req.path === '/'
  ) return next();
  if (!isSetupDone()) {
    if (req.path.startsWith('/api') || req.path.startsWith('/auth') || req.path.startsWith('/scim')) {
      return res.status(503).json({ error: '系统尚未完成初始化，请访问 /setup 完成安装' });
    }
    return res.redirect('/setup.html');
  }
  next();
});

// ── 根路由（必须在 static 之前）──
app.get('/', (req, res) => {
  if (!isSetupDone()) return res.redirect('/setup.html');
  res.redirect('/login.html');
});

// ── 无后缀路由兼容（/dashboard → /dashboard.html）──
app.get('/dashboard', (req, res) => res.redirect('/dashboard.html'));
app.get('/login',     (req, res) => res.redirect('/login.html'));
app.get('/setup',     (req, res) => res.redirect('/setup.html'));

// ── 页脚 HTML 生成 ──
function buildFooterHtml() {
  const e = process.env;

  // 版权行（不可修改核心部分）
  const distributor    = e.FOOTER_DISTRIBUTOR?.trim();
  const distributorUrl = e.FOOTER_DISTRIBUTOR_URL?.trim();
  const distPart = distributor
    ? (distributorUrl && /^https?:\/\//i.test(distributorUrl)
        ? ` & <a href="${distributorUrl}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;">${distributor}</a>`
        : ` & ${distributor}`)
    : '';
  const copyright = `Copyright © 2026 <a href="https://qwq.us" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;">QWQ INC.</a>${distPart}`;

  // 动态扫描所有 FOOTER_XXX 环境变量（排除 DISTRIBUTOR/_URL/DISTRIBUTOR_URL）
  const items = [];
  const skip  = new Set(['FOOTER_DISTRIBUTOR', 'FOOTER_DISTRIBUTOR_URL']);
  Object.keys(e)
    .filter(k => k.startsWith('FOOTER_') && !k.endsWith('_URL') && !skip.has(k))
    .sort()
    .forEach(k => {
      const val = e[k]?.trim();
      if (!val) return;
      const url = e[k + '_URL']?.trim();
      items.push(url && /^https?:\/\//i.test(url)
        ? `<a href="${url}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;">${val}</a>`
        : val);
    });

  const sep      = `<span style="margin:0 10px;opacity:.2;">|</span>`;
  const infoLine = items.length
    ? `<div style="margin-top:4px;flex-wrap:wrap;justify-content:center;display:flex;gap:0;align-items:center;">${items.join(sep)}</div>`
    : '';

  // 版本信息点击跳转 GitHub（不可修改）
  const versionLink = `<a href="https://github.com/QWQ-Inc/qwq-sso" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;opacity:.7;">Powered by QWQ SSO v3.5.164</a>`;

  return `<footer style="text-align:center;padding:20px 20px 8px;margin-top:24px;font-size:11px;color:rgba(0,0,0,.38);border-top:1px solid rgba(0,0,0,.07);line-height:1.9;user-select:none;">
  <div style="font-weight:500;">${copyright}</div>${infoLine}
  <div style="font-size:10px;opacity:.55;margin-top:3px;">Licensed under MIT License &nbsp;·&nbsp; ${versionLink}</div>
</footer>`;
}

// ── HTML 注入：__SETUP_DONE__ + 页脚（替换占位符）──
app.use((req, res, next) => {
  if (req.path.endsWith('.html')) {
    const fs = require('fs');
    const filePath = path.join(__dirname, '../public', req.path);
    if (fs.existsSync(filePath)) {
      let html = fs.readFileSync(filePath, 'utf8');
      html = html.replace('__SETUP_DONE__', isSetupDone() ? 'true' : 'false');
      // 替换页脚占位符（在内容区内部，而非整个页面底部）
      html = html.replace(/__FOOTER_HTML__/g, buildFooterHtml());
      return res.type('html').send(html);
    }
  }
  next();
});

// ── 路由 ──
app.use('/setup', setupRoutes);
app.use('/auth',  oauthRoutes);
app.use('/api',   apiRoutes);
app.use('/api/passkey', require('./passkey'));   // Passkey / WebAuthn
// SCIM 2.0 服务器（v3.5.145）：外部 IdP / HR 用标准协议把用户 / 组同步进来。
// 两个挂载点都指向同一路由：对接方多把 Base URL 配成 /scim/v2，但也容忍裸 /scim。必须在 static 之前。
const scimRoutes = require('./scim');
app.use('/scim/v2', scimRoutes);
app.use('/scim',    scimRoutes);
// 域名验证文件（v3.5.40）：管理员上传的 /WW_verify_xxx.txt 等，放在根路径下对外提供（到期自动失效）
app.use(apiRoutes.serveVerifyFile);
// 插件自定义路由（v3.5.135）：/ext/<插件id>/* 由插件注册的 handler 处理；非 /ext 放行。必须在 static 之前。
app.use(require('./plugins').routeMiddleware());
// OIDC Provider：/.well-known/openid-configuration 和 /oauth/* 挂在根路径（必须在 static 之前）
app.use('/',      providerRoutes);
app.use('/',      express.static(path.join(__dirname, '../public')));

// ── 启动 ──
// 端口关闭（v3.5.134）：ACCESS_PREFIX_CLOSED=1 时只绑 127.0.0.1，外部完全不可达，
// 恢复需 SSH 改库 env_config（ACCESS_PREFIX_CLOSED=0）后重启。
const BIND_HOST = process.env.ACCESS_PREFIX_CLOSED === '1' ? '127.0.0.1' : '0.0.0.0';
app.listen(PORT, BIND_HOST, () => {
  console.log(`[SSO] 服务已启动：监听 ${BIND_HOST}:${PORT}` + (BIND_HOST === '127.0.0.1' ? '（端口访问已关闭，仅本机 / SSH 可达）' : ''));
  console.log(`[SSO] 安装完成：${isSetupDone()}`);
  if (gate.normPrefix(process.env.ACCESS_PREFIX)) console.log('[SSO] 访问前缀门已开启（人机界面需经保密前缀进入）');
  console.log(`[SSO] JWT_EXPIRES_IN="${process.env.JWT_EXPIRES_IN || '7d（默认）'}"`);
  console.log(`[SSO] JWT_SECRET 已设置：${!!process.env.JWT_SECRET}`);
});
