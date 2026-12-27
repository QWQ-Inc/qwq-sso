/*!
 * QWQ SSO 嵌入式登录组件（v3.5.164）
 * 用法一（零 JS，整页跳转）：
 *   <script src="https://你的SSO域名/embed.js"></script>
 *   <div data-qwq-login data-client-id="app_xxx" data-redirect-uri="https://app.example.com/sso/callback"></div>
 * 用法二（弹窗，不离开本页；拿到授权码回调给你的后端换令牌）：
 *   QWQLogin.mount('#login', {
 *     clientId: 'app_xxx',
 *     redirectUri: 'https://app.example.com/sso/callback',
 *     mode: 'popup',
 *     onSuccess: function (r) { // r.code / r.state；把 code 发给你的后端，用 client_secret 调 /oauth/token
 *       fetch('/your-backend/sso/exchange', { method:'POST', body: JSON.stringify(r) });
 *     },
 *     onError: function (e) { console.warn('登录未完成', e); }
 *   });
 * 安全：登录与凭证输入始终发生在真实的 SSO 域（弹窗地址栏是 SSO，防钓鱼）；授权码只会 postMessage
 * 回传给应用在 SSO 登记的 redirect_uri 的来源，且该应用必须被管理员显式开启「嵌入登录」并把来源加入白名单。
 */
(function () {
  'use strict';
  var ME = document.currentScript;
  function scriptOrigin() {
    try { return new URL(ME && ME.src ? ME.src : location.href).origin; } catch (e) { return location.origin; }
  }
  var DEFAULT_BASE = scriptOrigin();
  var BRAND = '#5A8A00', BRAND_HOVER = '#4d7700';

  function buildAuthorizeUrl(opts, webMessage) {
    var cfg = opts._cfg || {};
    var ep = cfg.authorize_endpoint || (opts.base + '/oauth/authorize');
    var q = new URLSearchParams();
    q.set('client_id', opts.clientId || '');
    q.set('redirect_uri', opts.redirectUri || '');
    q.set('response_type', 'code');
    q.set('scope', opts.scope || 'openid profile');
    if (opts.state) q.set('state', opts.state);
    if (opts.nonce) q.set('nonce', opts.nonce);
    if (opts.prompt) q.set('prompt', opts.prompt);
    if (opts.codeChallenge) {
      q.set('code_challenge', opts.codeChallenge);
      q.set('code_challenge_method', opts.codeChallengeMethod || 'S256');
    }
    if (webMessage) q.set('response_mode', 'web_message');
    return ep + '?' + q.toString();
  }

  function openPopup(opts) {
    var base = opts.base || DEFAULT_BASE;
    var baseOrigin; try { baseOrigin = new URL(base).origin; } catch (e) { baseOrigin = DEFAULT_BASE; }
    var url = buildAuthorizeUrl(opts, true);
    var w = 480, h = 640;
    var x = Math.max(0, (screen.width - w) / 2), y = Math.max(0, (screen.height - h) / 2);
    var popup = window.open(url, 'qwq_login', 'width=' + w + ',height=' + h + ',left=' + x + ',top=' + y);
    if (!popup) { if (opts.onError) opts.onError({ error: 'popup_blocked', error_description: '弹窗被浏览器拦截' }); return; }
    var done = false;
    function cleanup() { window.removeEventListener('message', onMsg); clearInterval(timer); }
    function onMsg(ev) {
      if (ev.origin !== baseOrigin) return;            // 只认来自 SSO 域的消息
      var d = ev.data || {};
      if (d.type !== 'qwq_auth_response') return;
      done = true; cleanup();
      try { popup.close(); } catch (e) {}
      if (d.error) { if (opts.onError) opts.onError(d); }
      else if (opts.onSuccess) opts.onSuccess({ code: d.code, state: d.state });
    }
    window.addEventListener('message', onMsg);
    var timer = setInterval(function () {
      if (popup.closed) { cleanup(); if (!done && opts.onError) opts.onError({ error: 'popup_closed', error_description: '用户关闭了登录窗口' }); }
    }, 500);
  }

  function openRedirect(opts) { location.href = buildAuthorizeUrl(opts, false); }

  function open(opts) {
    opts = opts || {};
    opts.base = opts.base || DEFAULT_BASE;
    if (!opts.clientId || !opts.redirectUri) { if (opts.onError) opts.onError({ error: 'invalid_config', error_description: '缺少 clientId 或 redirectUri' }); return; }
    if ((opts.mode || 'popup') === 'redirect') return openRedirect(opts);
    return openPopup(opts);
  }

  function makeButton(opts, appName) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qwq-login-btn';
    btn.textContent = opts.text || (appName ? ('使用 ' + appName + ' 账号登录') : '使用 QWQ SSO 登录');
    btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;' +
      'font:600 14px system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;background:' + BRAND +
      ';border:none;border-radius:6px;padding:10px 18px;transition:background .15s;';
    btn.addEventListener('mouseenter', function () { btn.style.background = BRAND_HOVER; });
    btn.addEventListener('mouseleave', function () { btn.style.background = BRAND; });
    btn.addEventListener('click', function () { open(opts); });
    return btn;
  }

  function mount(target, opts) {
    opts = opts || {};
    opts.base = opts.base || DEFAULT_BASE;
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) { console.error('[QWQLogin] 找不到挂载目标:', target); return; }
    el.innerHTML = '';
    var btn = makeButton(opts, null);       // 先渲染按钮，即时可点
    el.appendChild(btn);
    // 拉配置：既是「是否允许本页嵌入」的闸门，也用来丰富品牌文案（真正的安全闸门在服务端）
    fetch(opts.base + '/oauth/widget-config?client_id=' + encodeURIComponent(opts.clientId || ''))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }, function () { return { ok: r.ok, j: null }; }); })
      .then(function (res) {
        if (!res.ok || !res.j || !res.j.ok) {
          el.innerHTML = '<div style="font:13px system-ui;color:#c0392b">嵌入登录未开启，或当前网页来源未被该应用允许</div>';
          return;
        }
        opts._cfg = res.j;
        if (!opts.text && res.j.app && res.j.app.name) btn.textContent = '使用 ' + res.j.app.name + ' 账号登录';
      })
      .catch(function () { /* 网络错误时按钮仍可点，服务端仍会按白名单放行/拒绝 */ });
    return btn;
  }

  window.QWQLogin = { mount: mount, open: open, version: '3.5.164' };

  // 自动挂载：<div data-qwq-login ...>。默认整页跳转（零 JS 可用）；data-mode="popup" 时成功/失败派发 DOM 事件。
  function autoMount() {
    var nodes = document.querySelectorAll('[data-qwq-login]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.__qwqMounted) continue;
      n.__qwqMounted = true;
      (function (node) {
        mount(node, {
          clientId: node.getAttribute('data-client-id'),
          redirectUri: node.getAttribute('data-redirect-uri'),
          scope: node.getAttribute('data-scope') || undefined,
          mode: node.getAttribute('data-mode') || 'redirect',
          state: node.getAttribute('data-state') || undefined,
          text: node.getAttribute('data-text') || undefined,
          onSuccess: function (r) { node.dispatchEvent(new CustomEvent('qwq:login', { detail: r, bubbles: true })); },
          onError: function (e) { node.dispatchEvent(new CustomEvent('qwq:error', { detail: e, bubbles: true })); },
        });
      })(n);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount);
  else autoMount();
})();
