/**
 * 数据库层 - better-sqlite3
 * 所有数据持久化到 data/sso.db
 */
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// index.js 的 loadEnvFromDb() 一直是认 DB_PATH 的，这里以前写死成 data/sso.db，
// 导致一旦配置了 DB_PATH，两边会读写不同的库文件。统一以 DB_PATH 为准。
const DB_FILE  = process.env.DB_PATH || path.join(__dirname, '../data/sso.db');
const DATA_DIR = path.dirname(DB_FILE);
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// v3.5.101：待恢复文件（管理端「导入全站数据」写下的 <库>.pending-restore）——在打开数据库之前，
// 用它替换现有库文件。交换发生在库尚未被 better-sqlite3 打开时，跨平台安全（Windows 下也不受文件占用影响）。
let _restoreApplied = false;   // 本次启动是否真的换了库（供 reseedEnvAfterRestore 判断）
(function applyPendingRestore() {
  try {
    const pending = DB_FILE + '.pending-restore';
    if (!fs.existsSync(pending)) return;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    // 先把当前库另存一份，恢复出错也能回头
    if (fs.existsSync(DB_FILE)) { try { fs.copyFileSync(DB_FILE, DB_FILE + '.pre-restore-' + stamp); } catch (_) {} }
    // 清掉旧的 WAL / SHM，避免把旧日志套到新库上
    for (const ext of ['-wal', '-shm']) { try { if (fs.existsSync(DB_FILE + ext)) fs.unlinkSync(DB_FILE + ext); } catch (_) {} }
    fs.renameSync(pending, DB_FILE);
    _restoreApplied = true;
    console.log('[RESTORE] 已用待恢复文件替换数据库，现库已备份为 pre-restore-' + stamp);
  } catch (e) {
    console.error('[RESTORE] 待恢复文件应用失败：', e.message);
  }
})();

const db = new Database(DB_FILE);

// WAL 模式提升并发性能
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ⚠️ 字段迁移（ALTER TABLE）统一放在建表之后，见本文件下方「迁移」区块。
// 不要往这里加 ALTER —— 此处表还没建，ALTER 会被 catch 静默吞掉。

// 服务商调用计数表（用于轮询）
try {
  db.exec(`CREATE TABLE IF NOT EXISTS provider_stats (
    provider  TEXT PRIMARY KEY,
    call_count INTEGER NOT NULL DEFAULT 0,
    fail_count INTEGER NOT NULL DEFAULT 0,
    last_used  TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
} catch(_) {}

// API 调用日志表（入站+出站）
try {
  db.exec(`CREATE TABLE IF NOT EXISTS api_call_logs (
    id          TEXT PRIMARY KEY,
    direction   TEXT NOT NULL DEFAULT 'inbound',
    method      TEXT, path TEXT, provider TEXT,
    status      INTEGER, success INTEGER NOT NULL DEFAULT 1,
    error_msg   TEXT, duration_ms INTEGER, ip TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
} catch(_) {}

// 轮询策略配置
try {
  db.exec(`INSERT OR IGNORE INTO shop_config(key_name,value) VALUES
    ('sms_poll_strategy','least'),
    ('email_poll_strategy','least'),
    ('kyc_poll_strategy','least')`
  );
} catch(_) {}

// ──────────────────────────────────────────
// 建表
// ──────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id          TEXT PRIMARY KEY,
    uid_seq     INTEGER UNIQUE,          -- 自增友好编号 00001
    name        TEXT NOT NULL DEFAULT '',
    email       TEXT UNIQUE,
    phone       TEXT UNIQUE,
    avatar      TEXT,
    password_hash TEXT,
    role        TEXT NOT NULL DEFAULT 'user',   -- user | admin
    admin_level INTEGER,                         -- 管理员: 1/2/3
    user_level  INTEGER NOT NULL DEFAULT 4,      -- 普通用户: 1~5
    status      TEXT NOT NULL DEFAULT 'active',  -- active | disabled
    kyc_verified INTEGER NOT NULL DEFAULT 0,
    kyc_name    TEXT,
    kyc_id_tail TEXT,
    kyc_provider TEXT,
    kyc_verified_at TEXT,
    points      INTEGER NOT NULL DEFAULT 0,
    checkin_streak INTEGER NOT NULL DEFAULT 0,
    last_checkin TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS user_oauth (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider    TEXT NOT NULL,   -- wechat | wecom | feishu | dingtalk
    open_id     TEXT NOT NULL,
    union_id    TEXT,
    bound_at    TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(provider, open_id)
  );

  CREATE TABLE IF NOT EXISTS otp_store (
    key_name    TEXT PRIMARY KEY,
    code        TEXT NOT NULL,
    expire_at   INTEGER NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS oauth_states (
    state       TEXT PRIMARY KEY,
    provider    TEXT NOT NULL,
    expire_at   INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS login_logs (
    id          TEXT PRIMARY KEY,
    user_id     TEXT,
    user_name   TEXT,
    uid_seq     TEXT,
    method      TEXT NOT NULL,
    app_name    TEXT NOT NULL DEFAULT '本系统',
    ip          TEXT,
    user_agent  TEXT,
    status      TEXT NOT NULL DEFAULT 'success',  -- success | failed | disabled
    fail_reason TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS apps (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    icon        TEXT NOT NULL DEFAULT '📦',
    icon_bg     TEXT NOT NULL DEFAULT '#F0F0F0',
    description TEXT NOT NULL DEFAULT '',
    client_id   TEXT UNIQUE NOT NULL,
    client_secret TEXT NOT NULL,
    callback_url TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',  -- enabled | disabled | pending
    visible     INTEGER NOT NULL DEFAULT 0,        -- 用户端市场是否可见
    auth_users  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS user_app_auth (
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_id      TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    authed_at   TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, app_id)
  );

  -- ── QWQ SSO 作为身份提供方（OIDC Provider）── --
  -- 授权码：单次使用、10 分钟过期，绑定 client_id + redirect_uri + PKCE
  CREATE TABLE IF NOT EXISTS oauth_auth_codes (
    code            TEXT PRIMARY KEY,
    app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redirect_uri    TEXT NOT NULL,
    scope           TEXT NOT NULL DEFAULT 'openid',
    nonce           TEXT,
    code_challenge  TEXT,
    challenge_method TEXT,
    used            INTEGER NOT NULL DEFAULT 0,
    expires_at      INTEGER NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- 访问令牌：不存明文，只存 sha256
  CREATE TABLE IF NOT EXISTS oauth_access_tokens (
    token_hash  TEXT PRIMARY KEY,
    app_id      TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope       TEXT NOT NULL DEFAULT 'openid',
    expires_at  INTEGER NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS api_keys (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    token_hash  TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    scopes      TEXT NOT NULL DEFAULT '[]',        -- JSON array
    status      TEXT NOT NULL DEFAULT 'active',    -- active | revoked
    last_used_at TEXT,
    created_by  TEXT REFERENCES users(id),
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS env_config (
    key_name    TEXT PRIMARY KEY,
    value       TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS points_log (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta       INTEGER NOT NULL,
    reason      TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS uid_seq (
    id INTEGER PRIMARY KEY AUTOINCREMENT
  );
`);

// ──────────────────────────────────────────
// 迁移：给已存在的表补字段（已存在则被 catch 跳过）
//
// ⚠️ 必须放在上面的建表语句「之后」。
// 历史上这一整块被放在建表之前，导致全新数据库首次启动时所有 ALTER
// 都因「表不存在」而静默失败，字段要等到第二次启动才补上——
// 表现为首次安装后功能残缺、重启一次又莫名其妙好了。新增字段请加在本区块内。
// ──────────────────────────────────────────
try { db.exec('ALTER TABLE users ADD COLUMN can_rename INTEGER NOT NULL DEFAULT 1'); } catch(_) {}
try { db.exec('ALTER TABLE users ADD COLUMN can_change_email INTEGER NOT NULL DEFAULT 1'); } catch(_) {}
try { db.exec('ALTER TABLE users ADD COLUMN can_change_phone INTEGER NOT NULL DEFAULT 1'); } catch(_) {}
try { db.exec("ALTER TABLE users ADD COLUMN timezone TEXT NOT NULL DEFAULT 'auto'"); } catch(_) {}
// 记录用户对某个应用实际授权了哪些 scope（老数据默认给最小集）
try { db.exec("ALTER TABLE user_app_auth ADD COLUMN scope TEXT NOT NULL DEFAULT 'openid profile'"); } catch(_) {}
// 2FA（TOTP 二次验证）
try { db.exec('ALTER TABLE users ADD COLUMN twofa_enabled INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE users ADD COLUMN twofa_secret TEXT'); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS twofa_recovery_codes (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, code_hash TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 登录跳转策略（v3.5.142）：第三方「用 QWQ SSO 登录」校验后怎么跳回（direct/countdown/consent/reauth），按应用 / 主体 / 场景 / 凭证分类匹配
try { db.exec(`CREATE TABLE IF NOT EXISTS redirect_policies (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 100,
  match_app TEXT, match_subject TEXT, match_scenario TEXT NOT NULL DEFAULT 'any', match_auth TEXT NOT NULL DEFAULT 'any',
  mode TEXT NOT NULL DEFAULT 'consent', countdown INTEGER NOT NULL DEFAULT 3, reauth_methods TEXT NOT NULL DEFAULT 'password',
  note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// Passkey（WebAuthn 凭据）
try { db.exec(`CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, cred_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports TEXT,
  name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), last_used_at TEXT
)`); } catch(_) {}
// Passkey 的一次性 challenge（v3.5.139）：以前存在 express-session 里，恢复/重启/换 SESSION_SECRET/多实例时会丢，
// 导致「Unexpected authentication response challenge」。改存库（和 oauth_states / otp_store 同款短时令牌），彻底无状态依赖。
try { db.exec(`CREATE TABLE IF NOT EXISTS webauthn_challenges (
  challenge  TEXT PRIMARY KEY,                      -- base64url challenge（options 下发的那串）
  kind       TEXT NOT NULL,                         -- 'reg'（绑定，须带 user_id）| 'auth'（登录）
  user_id    TEXT,                                  -- 绑定时所属用户；登录为 NULL
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 公告系统
try { db.exec(`CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'info',              -- info | warn | urgent
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))  -- 内容更新会刷新，用于"更新后重弹"
)`); } catch(_) {}
// 用户对公告的已读状态：记录已读时公告的 updated_at，之后公告再更新则重弹
try { db.exec(`CREATE TABLE IF NOT EXISTS announcement_reads (
  user_id TEXT NOT NULL, announcement_id TEXT NOT NULL,
  read_version TEXT NOT NULL,                       -- 已读时公告的 updated_at
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, announcement_id)
)`); } catch(_) {}
// 站点法律文档（服务条款 / 隐私政策），富文本 HTML，管理端可编辑
try { db.exec(`CREATE TABLE IF NOT EXISTS site_documents (
  doc_key TEXT PRIMARY KEY,                          -- terms | privacy
  title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec("ALTER TABLE site_documents ADD COLUMN link TEXT NOT NULL DEFAULT ''"); } catch(_) {}   // 可选外部链接，填了则点击跳外链
// 公告：富文本内容 + 可选外部链接
try { db.exec("ALTER TABLE announcements ADD COLUMN link TEXT NOT NULL DEFAULT ''"); } catch(_) {}
// 用户可自定义 UID（uid_seq 仍是内部自增整数，uid_code 是对外展示/登录用的字符串）
try { db.exec('ALTER TABLE users ADD COLUMN uid_code TEXT'); } catch(_) {}
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_uid_code ON users(uid_code) WHERE uid_code IS NOT NULL'); } catch(_) {}
// 用户分组（互斥，一人一个）与标签（可叠加，一人多个）——与等级 U/A 无关
try { db.exec('ALTER TABLE users ADD COLUMN group_id TEXT'); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS user_groups (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#888',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS user_tags (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#888',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS user_tag_map (
  user_id TEXT NOT NULL, tag_id TEXT NOT NULL, PRIMARY KEY (user_id, tag_id)
)`); } catch(_) {}
// 公共账号（共享账号）：本身是一条 users 行，is_public=1，owner_group_id 指向所属分组。
// 仅保留基础功能（禁商城/转账），只能被授权成员「切换」使用，不能自己密码登录。
try { db.exec('ALTER TABLE users ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE users ADD COLUMN owner_group_id TEXT'); } catch(_) {}
// 哪些真实用户被授权使用某个公共账号（管理员指定，且需在该分组内）
try { db.exec(`CREATE TABLE IF NOT EXISTS public_account_members (
  public_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (public_id, user_id)
)`); } catch(_) {}
// 分组管理员：真实用户被指定为某分组的管理员（与系统管理员并存、互不影响）
try { db.exec(`CREATE TABLE IF NOT EXISTS group_admins (
  group_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (group_id, user_id)
)`); } catch(_) {}
// KYC 假名化标识 + 姓名/证件号哈希（S-08 去重、S-02 姓名比对）——只存 HMAC，绝不存原文
try { db.exec('ALTER TABLE users ADD COLUMN kyc_pseudonym TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE users ADD COLUMN kyc_name_hash TEXT'); } catch(_) {}
// v3.5.41：同一人多个账号合并后，被合并的账号停用并记下并入了谁（不删行：登录日志等历史还挂在它上面）
try { db.exec('ALTER TABLE users ADD COLUMN merged_into TEXT'); } catch(_) {}
// App 审批式 2FA（v3.5.94）：开启后登录二段可在手机 App 上「批准/拒绝」；要求已开 TOTP 作兜底（TOTP 码+恢复码永远可用，防锁死）。
try { db.exec('ALTER TABLE users ADD COLUMN app_2fa_enabled INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 登录审批请求：登录进二段时若用户开了 App 审批，建一条 pending，App 轮询展示并批准；登录页轮询结果换正式 token。
try { db.exec(`CREATE TABLE IF NOT EXISTS login_approvals (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | denied | expired
  method      TEXT,                              -- 登录方式文案（账号密码/第三方…）
  ip          TEXT,
  ua          TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL,
  decided_at  TEXT
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_login_appr_user ON login_approvals(user_id, status)'); } catch(_) {}
// App 实时确认码（v3.5.103）：服务器实时下发的滚动验证码，只在已登录 App 的「实时确认」面板显示；
// 用户读出后在验证点（本站登录二段 / 第三方应用·门户经开放 API）输入校验。与 TOTP 区别：服务端实时生成校验、
// 需活跃 App 会话才能看到、可即时轮换/消费。要求已开 TOTP 作兜底（防没手机时锁死）。
try { db.exec('ALTER TABLE users ADD COLUMN app_realtime_enabled INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 自动签到：用户级关闭开关（v3.5.156）。0=跟随系统（默认，自动签到生效）；1=本人关闭（即便系统开也不自动签）。
// 存量用户默认 0 = 不变当前（自动签到）行为。
try { db.exec('ALTER TABLE users ADD COLUMN auto_checkin_off INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS realtime_codes (
  user_id    TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,                     -- sha256(code)，不存明文
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at INTEGER NOT NULL,                  -- epoch ms
  attempts   INTEGER NOT NULL DEFAULT 0         -- 校验尝试次数，超限即作废
)`); } catch(_) {}
// 应用内 TOTP 保管库（v3.5.95，端到端口令加密）：服务器只存密文,永远拿不到明文种子/口令。
// vault 元数据:kdf_salt(口令派生盐) + verifier(用派生密钥加密的已知串,用于校验口令是否正确)。
try { db.exec(`CREATE TABLE IF NOT EXISTS totp_vault (
  user_id    TEXT PRIMARY KEY,
  kdf_salt   TEXT NOT NULL,
  verifier   TEXT NOT NULL,
  kdf_iter   INTEGER NOT NULL DEFAULT 210000,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 每条 2FA:label/issuer 明文(供列表显示),enc=端到端加密的种子/参数(iv:密文:tag,base64)。
try { db.exec(`CREATE TABLE IF NOT EXISTS totp_vault_items (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  label      TEXT,
  issuer     TEXT,
  enc        TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_totp_vault_items_user ON totp_vault_items(user_id)'); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS printer_config (
  device_id     TEXT PRIMARY KEY,           -- devices.id (kind='printer')
  transport     TEXT NOT NULL DEFAULT 'agent', -- 'agent' | 'ipp'
  agent_id      TEXT,                         -- transport=agent：负责的 print_agent 设备 id
  queue_name    TEXT,                         -- 代理机上的系统打印队列名
  ipp_url       TEXT,                         -- transport=ipp：ipp://host:631/ipp/print（Phase 2 实现）
  color         INTEGER NOT NULL DEFAULT 1,
  duplex        INTEGER NOT NULL DEFAULT 0,
  default_media TEXT DEFAULT 'A4'
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS print_jobs (
  id         TEXT PRIMARY KEY,
  printer_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  subject_id TEXT,
  file_name  TEXT, mime TEXT, size INTEGER, data BLOB,
  copies     INTEGER NOT NULL DEFAULT 1,
  duplex     INTEGER NOT NULL DEFAULT 0,
  color      INTEGER NOT NULL DEFAULT 1,
  media      TEXT DEFAULT 'A4',
  status     TEXT NOT NULL DEFAULT 'pending',  -- pending|printing|done|failed|canceled
  result     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_print_jobs_printer ON print_jobs(printer_id, status)'); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_print_jobs_user ON print_jobs(user_id)'); } catch(_) {}
// 打印治理层（v3.5.98，Phase 2a）：打印触发规则(类别→水印/审批) + 审批流 + 配额(组织每日页数 + 平台总量) + 水印烧录
try { db.exec('ALTER TABLE print_jobs ADD COLUMN category TEXT'); } catch(_) {}            // 文档类别 key
try { db.exec('ALTER TABLE print_jobs ADD COLUMN pages INTEGER NOT NULL DEFAULT 1'); } catch(_) {} // 估算页数×份数(配额用)
try { db.exec('ALTER TABLE print_jobs ADD COLUMN watermark INTEGER NOT NULL DEFAULT 0'); } catch(_) {} // 下发时是否烧身份水印+追踪码
try { db.exec('ALTER TABLE print_jobs ADD COLUMN approver TEXT'); } catch(_) {}             // 审批人 uid
try { db.exec('ALTER TABLE print_jobs ADD COLUMN decided_at TEXT'); } catch(_) {}
// status 增 pending_approval（等组织管理员审批；批准后转 pending 进代理队列）
try { db.exec(`CREATE TABLE IF NOT EXISTS print_rules (
  id          TEXT PRIMARY KEY,
  subject_id  TEXT NOT NULL,                 -- 组织(登录主体)
  category    TEXT NOT NULL,                 -- 类别 key(组织内唯一)
  label       TEXT NOT NULL,                 -- 显示名(普通/合同/机密…)
  watermark   INTEGER NOT NULL DEFAULT 0,    -- 该类别是否烧身份水印+追踪码
  approval    INTEGER NOT NULL DEFAULT 0,    -- 该类别是否需组织管理员审批
  is_default  INTEGER NOT NULL DEFAULT 0,    -- 是否默认类别
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_print_rules_subject ON print_rules(subject_id)'); } catch(_) {}
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_print_rules_cat ON print_rules(subject_id, category)'); } catch(_) {}
try { db.exec("ALTER TABLE shop_goods ADD COLUMN redeem_mode TEXT NOT NULL DEFAULT 'code'"); } catch(_) {}
try { db.exec('ALTER TABLE shop_goods ADD COLUMN allow_instant INTEGER NOT NULL DEFAULT 1'); } catch(_) {}
try { db.exec('ALTER TABLE shop_goods ADD COLUMN redirect_url TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE shop_goods ADD COLUMN allow_transfer INTEGER NOT NULL DEFAULT 1'); } catch(_) {}
try { db.exec('ALTER TABLE shop_goods ADD COLUMN transfer_fee INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec("ALTER TABLE api_keys ADD COLUMN key_type TEXT NOT NULL DEFAULT 'live'"); } catch(_) {}
try { db.exec("ALTER TABLE api_keys ADD COLUMN trusted_ips TEXT"); } catch(_) {}
try { db.exec("ALTER TABLE api_keys ADD COLUMN token_plain TEXT"); } catch(_) {} // 仅测试密钥明文保存，供随时查看
// 凭据轮换策略（v3.5.143）：rotate_days=轮换周期天数(0=不要求)；rotate_enforce=到期后拒绝调用(0=仅提醒)；rotated_from=上一把 key id（轮换链）
try { db.exec('ALTER TABLE api_keys ADD COLUMN rotate_days INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE api_keys ADD COLUMN rotate_enforce INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE api_keys ADD COLUMN rotated_from TEXT'); } catch(_) {}
// 签名调用（v3.5.144）：sign_mode 0=仅 Bearer（默认）| 1=允许签名 | 2=强制签名（不收 Bearer）。
// sign_secret 是用于 HMAC 签名的密钥（服务端必须留存才能校验，故可恢复；开启签名时生成，轮换 / 重设时更换）。
try { db.exec('ALTER TABLE api_keys ADD COLUMN sign_mode INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE api_keys ADD COLUMN sign_secret TEXT'); } catch(_) {}
// 签名调用的一次性 nonce（防重放）：PK = '<keyId>:<nonce>'，expire_at 过了就清。
try { db.exec('CREATE TABLE IF NOT EXISTS apikey_sig_nonces (nonce TEXT PRIMARY KEY, expire_at INTEGER NOT NULL)'); } catch(_) {}
// SCIM 2.0 服务器（v3.5.145）：外部 IdP / HR 系统用标准协议把用户 / 组同步进来。
// externalId 是对接方那边的主键（用于「按 externalId 找同一人」），单独存，不影响本系统 uid。
try { db.exec('ALTER TABLE users ADD COLUMN scim_external_id TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE user_tags ADD COLUMN scim_external_id TEXT'); } catch(_) {}
// SCIM 连接器令牌（Bearer）：sha256 哈希存库，与开放 API 密钥分开；仅超管可建 / 撤销。
try { db.exec(`CREATE TABLE IF NOT EXISTS scim_tokens (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL, token_prefix TEXT,
  status TEXT NOT NULL DEFAULT 'active', created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), last_used_at TEXT
)`); } catch(_) {}
try { db.exec('ALTER TABLE shop_goods ADD COLUMN is_blind_box INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE shop_goods ADD COLUMN open_instantly INTEGER NOT NULL DEFAULT 1'); } catch(_) {}
try { db.exec('ALTER TABLE shop_goods ADD COLUMN category TEXT'); } catch(_) {}   // 商品分类（v3.4.43）
try { db.exec("ALTER TABLE apps ADD COLUMN status TEXT NOT NULL DEFAULT 'enabled'"); } catch(_) {}
// 应用「发起地址」：用户在控制台点「打开」时跳转的地址（应用自己的登录入口/主页）。
// 留空则由 SSO 用应用登记的 callback_url 直接拼授权链接跳转（IdP 发起式）。
try { db.exec("ALTER TABLE apps ADD COLUMN launch_url TEXT"); } catch(_) {}
// 应用「必传字段」：授权时用户不可取消的 scope（空格分隔，如 'profile email'）。
// openid 天然必传；这里配的会强制包含进 id_token/userinfo，避免应用端映射失败。
try { db.exec("ALTER TABLE apps ADD COLUMN required_scopes TEXT"); } catch(_) {}
try { db.exec("ALTER TABLE apps ADD COLUMN category TEXT"); } catch(_) {}   // 应用分类（v3.4.44）
try { db.exec("ALTER TABLE apps ADD COLUMN deprovision_url TEXT"); } catch(_) {}   // 账号撤销回调（v3.5.11，SSO 主动推送停用/删除事件）
try { db.exec("ALTER TABLE apps ADD COLUMN backchannel_logout_uri TEXT"); } catch(_) {}
try { db.exec("ALTER TABLE apps ADD COLUMN id_token_alg TEXT NOT NULL DEFAULT 'HS256'"); } catch(_) {}   // id_token / logout_token 签名算法（v3.5.107：HS256 用 client_secret | RS256 用平台私钥，公钥经 JWKS）
// 应用图片图标（v3.5.28）：图片本体放独立表 app_icons（别塞进 apps——到处都 SELECT * FROM apps 下发，BLOB 会被序列化进 JSON）；
// apps.icon_url 只存公开地址（带版本参数防缓存），有值则前端/App 显示图片，否则回退 emoji icon。
try { db.exec("ALTER TABLE apps ADD COLUMN icon_url TEXT"); } catch(_) {}
// 嵌入式登录组件（v3.5.164）：显式开关 + 允许嵌入的网页来源白名单。
// embed_enabled=1 且 allowed_origins 含该来源时，第三方页面才能用 embed.js 组件 + 弹窗(web_message)登录。
try { db.exec("ALTER TABLE apps ADD COLUMN embed_enabled INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE apps ADD COLUMN allowed_origins TEXT"); } catch(_) {}   // 逗号分隔的网页来源，如 https://app.example.com
try { db.exec(`CREATE TABLE IF NOT EXISTS app_icons (
  app_id     TEXT PRIMARY KEY,
  mime       TEXT NOT NULL,
  data       BLOB NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 用户自己的应用文件夹（v3.5.28，类似手机桌面文件夹；纯个人整理，不影响可见性/授权）。一个应用对一个用户只在一个文件夹里。
try { db.exec(`CREATE TABLE IF NOT EXISTS app_folders (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort_weight INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS app_folder_items (
  user_id   TEXT NOT NULL,
  app_id    TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  PRIMARY KEY (user_id, app_id)
)`); } catch(_) {}   // OIDC Back-Channel Logout（v3.5.13，SSO 主动通知应用登出）
// 三方登录「多主体」：一个渠道（如微信）可挂多套登录凭证（多组织/多架构）。
// 环境变量里配的那套仍是各平台的「默认凭证」（provider=平台名，零迁移）；
// oauth_providers 这张表存的是额外「凭证」，provider=平台名:凭证id。config 是凭证 JSON（含 secret）。
try { db.exec(`CREATE TABLE IF NOT EXISTS oauth_providers (
  id          TEXT PRIMARY KEY,
  platform    TEXT NOT NULL,                 -- wechat | wecom | feishu | ...
  label       TEXT NOT NULL DEFAULT '',      -- 凭证名，如「A公司微信」，展示用
  config      TEXT NOT NULL DEFAULT '{}',    -- JSON：该凭证（键名与该平台环境变量同名）
  enabled     INTEGER NOT NULL DEFAULT 1,
  sort_weight INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 「主体」（组织）：一个主体可挂多套登录凭证。同一主体下不同凭证登录进来的用户【同人识别合并】
// （按 unionid / 邮箱匹配为同一账号）。默认每套凭证各自独立成一个主体（互不合并）。
try { db.exec(`CREATE TABLE IF NOT EXISTS oauth_subjects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL DEFAULT '',
  enabled     INTEGER NOT NULL DEFAULT 1,
  sort_weight INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN print_daily_pages INTEGER NOT NULL DEFAULT 0'); } catch(_) {} // 组织每日页数上限,0=不限
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN print_windows TEXT'); } catch(_) {} // v3.5.100 允许打印的时段(JSON 数组 [{wd,s,e}]),空=24/7
try { db.exec('ALTER TABLE oauth_providers ADD COLUMN subject_id TEXT'); } catch(_) {}
// 组织成员（组织=主体）：显式的「用户 ∈ 组织」关系 + 组织内标识 org_uid（自定义/导入，仅组织内身份辨认+必要认证）。
try { db.exec(`CREATE TABLE IF NOT EXISTS org_members (
  subject_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  org_uid    TEXT,
  source     TEXT NOT NULL DEFAULT 'manual',   -- manual | import | auto
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (subject_id, user_id)
)`); } catch(_) {}
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_org_uid ON org_members(subject_id, org_uid) WHERE org_uid IS NOT NULL'); } catch(_) {}
// 组织自有密码（v3.5.20）：组织给该成员设的、独立于平台密码的组织内登录密码（bcrypt）。空=无组织密码。
try { db.exec('ALTER TABLE org_members ADD COLUMN password_hash TEXT'); } catch(_) {}
// 成员所属部门（v3.5.67）：组织内手动分部门（自由文本，如「技术部/后端组」）。通讯录同步也会回填。空=未分配。
try { db.exec('ALTER TABLE org_members ADD COLUMN dept TEXT'); } catch(_) {}
// 正式树状部门（v3.5.68）：org_departments 树 + org_members.dept_id 归属（替换上面的自由文本 dept）
try { db.exec(`CREATE TABLE IF NOT EXISTS org_departments (
  id         TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,                       -- 所属组织
  name       TEXT NOT NULL,                       -- 部门名
  parent_id  TEXT,                                -- 父部门 id（树），NULL=顶级
  source     TEXT NOT NULL DEFAULT 'manual',       -- manual | wecom | feishu
  ext_id     TEXT,                                -- 外部部门 id（通讯录同步 upsert 匹配用），手动为空
  source_id  TEXT,                                -- v3.5.72 所属通讯录连接（dir_sync_sources.id），manual=空
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('ALTER TABLE org_departments ADD COLUMN source_id TEXT'); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_org_depts_subject ON org_departments(subject_id)'); } catch(_) {}
// v3.5.72：部门按通讯录连接隔离（每连接一套独立部门树），upsert 唯一键从 (subject_id, source, ext_id) 改为 (source_id, ext_id)
try { db.exec('DROP INDEX IF EXISTS idx_org_depts_ext'); } catch(_) {}
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_org_depts_ext ON org_departments(source_id, ext_id) WHERE ext_id IS NOT NULL'); } catch(_) {}
try { db.exec('ALTER TABLE org_members ADD COLUMN dept_id TEXT'); } catch(_) {}
// 待分配标记（v3.5.75）：0=正常，1=待分配（在同步源的「待分配部门」里，等人分配），2=挂起（暂不分配）
try { db.exec('ALTER TABLE org_members ADD COLUMN pending INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 组织内 org_uid 自动生成规则 + per-组织自增计数（挂在主体上）
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN uid_prefix TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN uid_len INTEGER NOT NULL DEFAULT 4'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN uid_seq INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 每登录主体的小管理体系（v3.4.32）：强制两步验证 / 登录 IP 白名单(CIDR,逗号) / 登录时段(HH:MM)
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN require_2fa INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN ip_allow TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN login_start TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN login_end TEXT'); } catch(_) {}
// 组织专属凭证（v3.5.15+）：短信/邮件(msg_config) 与 实名(kyc_config) 覆盖，JSON；空=回退全局 env。
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN msg_config TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN kyc_config TEXT'); } catch(_) {}
// 按组织覆盖的功能配置（v3.5.89）：MDM 厂商凭据 / Wallet / 水印 / 门禁策略 的 env 覆盖，JSON；空=回退全局 env
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN feature_config TEXT'); } catch(_) {}
// 允许在登录页「直接登录到该组织」（v3.5.17 用）
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN allow_direct_login INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 成员开放：允许其他组织的管理员查看并复用本组织成员（v3.5.18）
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN members_open INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 独立安全（v3.5.20）：开启后本组织运行自己的安全策略（组织自有密码 + 独立 2FA/IP/时段），org-scoped 登录不可切换到平台或其他组织
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN independent_security INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 组织附加管控（v3.5.27）：独立安全≠只许密码。组织在平台主策略之上可再叠加的登录管控，默认都不开：
//   require_org_password：成员必须用组织密码（不回退平台密码）；deny_code_login：禁止「登录到组织」走验证码。
// ⚠️ 一次性迁移：v3.5.20~26 的独立安全组织原本隐含「必须组织密码」，新列首次建出时为它们置 1 保持原行为
//   （UPDATE 跟在 ALTER 后面——列已存在时 ALTER 抛错，UPDATE 不会重复执行）。
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN require_org_password INTEGER NOT NULL DEFAULT 0');
      db.exec('UPDATE oauth_subjects SET require_org_password=1 WHERE independent_security=1'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN deny_code_login INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 组织登录可见性（v3.5.18）：org_code=组织码（不显性组织靠它在登录页搜索）；direct_listed=是否在登录页下拉列出（显性）
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN org_code TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN direct_listed INTEGER NOT NULL DEFAULT 1'); } catch(_) {}
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_oauth_subjects_org_code ON oauth_subjects(org_code) WHERE org_code IS NOT NULL'); } catch(_) {}
// 成员多联系方式上限（v3.5.63）：按组织覆盖；0=回退全局 MEMBER_MAX_PHONES / MEMBER_MAX_EMAILS
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN max_phones INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN max_emails INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// 手机号带国家码（v3.5.71）：裸 11 位（中国大陆）补 +86 前缀；幂等（带 + 的不动）
try {
  const need = db.prepare("SELECT COUNT(*) n FROM users WHERE phone IS NOT NULL AND phone != '' AND phone NOT LIKE '+%' AND length(phone)=11").get().n;
  if (need > 0) db.exec("UPDATE users SET phone = '+86' || phone WHERE phone IS NOT NULL AND phone != '' AND phone NOT LIKE '+%' AND length(phone)=11");
} catch(_) {}
// 组织可覆盖某区号的短信凭证（v3.5.71）：JSON { "+86": {QWQ_MESSAGE_URL/KEY/SMS_GROUP...} }，空=回退全局
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN sms_channels TEXT'); } catch(_) {}
// 组织独立站点域名（v3.5.77）：每个组织一个独立访问域名（如 a.qwqsso.com），空=无独立站点；配合 MULTITENANT_BASE_DOMAIN 子域通配
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN domain TEXT'); } catch(_) {}
// 全局「区号 → 短信通道」配置（v3.5.71）：country_code 唯一（+86/+1/+852…），config=QWQ Message 凭证 JSON
try { db.exec(`CREATE TABLE IF NOT EXISTS sms_channels (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL UNIQUE,
  label        TEXT NOT NULL DEFAULT '',
  config       TEXT,
  enabled      INTEGER NOT NULL DEFAULT 1,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 外部通讯录同步（v3.5.35，先做企业微信）：dir_sync=配置 JSON（含通讯录 secret），dir_sync_state=上次同步结果 JSON
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN dir_sync TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN dir_sync_state TEXT'); } catch(_) {}
// v3.5.40：域名验证文件——企业微信「可信域名」等要求把验证文件放在域名根目录（/WW_verify_xxx.txt），到期自动删除
try { db.exec(`CREATE TABLE IF NOT EXISTS site_verify_files (
  name        TEXT PRIMARY KEY,
  content     TEXT NOT NULL,
  expires_at  TEXT,
  note        TEXT,
  created_by  TEXT,
  created_at  TEXT DEFAULT (datetime('now')),
  updated_at  TEXT DEFAULT (datetime('now'))
)`); } catch(_) {}
// v3.5.38：组织文件夹——管理端把组织归类（一级，不嵌套；一个组织最多在一个文件夹，NULL = 未归类）
try { db.exec(`CREATE TABLE IF NOT EXISTS org_folders (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  sort_weight INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('ALTER TABLE oauth_subjects ADD COLUMN folder_id TEXT'); } catch(_) {}
// v3.5.47：登录凭证也可以放在文件夹上（folder_id 有值、subject_id 为空），文件夹里的组织共用
try { db.exec('ALTER TABLE oauth_providers ADD COLUMN folder_id TEXT'); } catch(_) {}
// 外部身份 ↔ 本系统用户的稳定映射（企业微信 UserId 不一定带邮箱/手机，靠它保证每次同步落到同一账号）
try { db.exec(`CREATE TABLE IF NOT EXISTS dir_sync_links (
  subject_id TEXT NOT NULL,
  ext_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  depts      TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (subject_id, ext_id)
)`); } catch(_) {}
// v3.5.36：一个组织可以有多个通讯录同步源（多个企业微信 / 以后飞书、钉钉），像登录凭证一样逐个启停。
// dir_sync_sources 一行 = 一个同步源；映射表按「同步源」隔离（不同企业的 UserId 可能重名）。
try { db.exec(`CREATE TABLE IF NOT EXISTS dir_sync_sources (
  id         TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,
  type       TEXT NOT NULL DEFAULT 'wecom',
  label      TEXT,
  config     TEXT,
  enabled    INTEGER NOT NULL DEFAULT 1,
  state      TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
)`); } catch(_) {}
// v3.5.72：把升级前按 (subject_id, source, ext_id) 建出来的同步部门回填 source_id（每个组织每类型取第一个连接；多连接/文件夹套用有歧义时先取第一个，可重新同步修正）
try { db.exec(`UPDATE org_departments SET source_id = (
  SELECT d.id FROM dir_sync_sources d
  WHERE d.subject_id = org_departments.subject_id AND d.type = org_departments.source
  ORDER BY d.created_at LIMIT 1
) WHERE source != 'manual' AND (source_id IS NULL OR source_id = '')`); } catch(_) {}
// v3.5.39：接收事件服务器（企业微信通讯录变更回调）最近一次事件的状态
try { db.exec('ALTER TABLE dir_sync_sources ADD COLUMN event_state TEXT'); } catch(_) {}
// v3.5.47：通讯录统一归到文件夹——文件夹上放一份「通讯录连接」（folder_id 有值、subject_id=''：企业 ID / Secret / 回调 Token…），
// 文件夹里的各组织「套用」它（parent_id = 那份连接，各自选部门、绑定方式、默认密码…）。parent_id 为空 = 组织自己单独配的。
try { db.exec('ALTER TABLE dir_sync_sources ADD COLUMN folder_id TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE dir_sync_sources ADD COLUMN parent_id TEXT'); } catch(_) {}
// v3.5.51：文件夹上的登录凭证不再自动给文件夹里所有组织用——哪些组织使用由组织 / 系统管理员设定（folder_cred_orgs）。
// 一次性迁移：表第一次建时，把已有文件夹凭证绑给当时在该文件夹里的所有组织（保持 v3.5.47~50 的现状）
try {
  const had = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='folder_cred_orgs'").get();
  db.exec(`CREATE TABLE IF NOT EXISTS folder_cred_orgs (
    provider_id TEXT NOT NULL,
    subject_id  TEXT NOT NULL,
    created_at  TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (provider_id, subject_id)
  )`);
  if (!had) db.exec(`INSERT OR IGNORE INTO folder_cred_orgs (provider_id, subject_id)
    SELECT p.id, s.id FROM oauth_providers p JOIN oauth_subjects s ON s.folder_id=p.folder_id
    WHERE p.folder_id IS NOT NULL AND p.folder_id<>''`);
} catch(_) {}
// v3.5.51：同步源交给文件夹时并进了已有的通讯录连接，原同步源删掉——它的旧回调地址转到那份连接
try { db.exec(`CREATE TABLE IF NOT EXISTS dir_source_alias (
  old_id  TEXT PRIMARY KEY,
  conn_id TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS dir_source_links (
  source_id  TEXT NOT NULL,
  ext_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  depts      TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (source_id, ext_id)
)`); } catch(_) {}
// v3.5.43：管理权限授权——超级管理员把「清除实名」「删除账号」等高危权限授给某人，限定在某组织 / 分组 / 标签 / 组织文件夹（或全部）
try { db.exec(`CREATE TABLE IF NOT EXISTS admin_grants (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  perm       TEXT NOT NULL,                 -- kyc.clear | user.delete
  scope_type TEXT NOT NULL DEFAULT 'all',   -- all | org | group | tag | folder
  scope_id   TEXT,
  granted_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// v3.5.74：临时 / 限权管理员——从管理员等级派生，限定应用范围 + 组织/分组范围 + 生效时段，到期自动失效
try { db.exec(`CREATE TABLE IF NOT EXISTS limited_admins (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  apps       TEXT,                           -- JSON 数组 app id；空/[] = 不限应用
  scope_type TEXT NOT NULL DEFAULT 'all',    -- all | org | group
  scope_id   TEXT,
  valid_from TEXT,                           -- ISO 时间；空 = 无起始限制
  valid_to   TEXT,                           -- ISO 时间；空 = 无截止
  note       TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// v3.5.46：数据备份目标（本地目录 / Cloudflare R2，可多个、同时开启）
try { db.exec(`CREATE TABLE IF NOT EXISTS backup_targets (
  id             TEXT PRIMARY KEY,
  type           TEXT NOT NULL,                 -- local | r2
  label          TEXT NOT NULL,
  config         TEXT NOT NULL DEFAULT '{}',    -- local: {dir}；r2: {account_id,bucket,access_key_id,secret_access_key,prefix,endpoint}；共有 {passphrase}
  enabled        INTEGER NOT NULL DEFAULT 1,
  interval_hours INTEGER NOT NULL DEFAULT 24,   -- 0 = 只手动
  keep           INTEGER NOT NULL DEFAULT 7,    -- 保留最近几份（0 = 不自动清理）
  state          TEXT,                          -- 最近一次结果 JSON
  last_run_at    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// v3.5.44：账号注销 / 删除生命周期
//   users.deletion_state：NULL | pending（申请中：冷静期 / 等交接 / 等审批，账号照常可用）| deleted（已删除：停用，保留期内可恢复）
//   保留期满（purge_at）后彻底清除，账号行与个人数据一并删除。
for (const col of ['deletion_state TEXT', 'deleted_at TEXT', 'purge_at TEXT']) {
  try { db.exec('ALTER TABLE users ADD COLUMN ' + col); } catch(_) {}
}
try { db.exec(`CREATE TABLE IF NOT EXISTS account_deletions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,                 -- self（本人注销）| admin（管理员删除）
  requested_by TEXT,
  reason       TEXT,
  status       TEXT NOT NULL,                 -- pending（等冷静期 / 交接 / 审批）| done | cancelled | rejected | restored
  needs_approval INTEGER NOT NULL DEFAULT 0,  -- 发起人权限不足：等上级审批，或等待期满自动执行
  approved_by  TEXT,
  checklist    TEXT,                          -- JSON [{key,label,done,done_by,done_at}]：重要应用交接，全部完成才执行
  execute_at   TEXT NOT NULL,                 -- 最早执行时间（冷静期 / 等待期满）
  executed_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// v3.5.62：疑似重复账号里被标记「不是同一人」的两两组合（a < b），以后不再分到一组
try { db.exec(`CREATE TABLE IF NOT EXISTS merge_ignore_pairs (
  a TEXT NOT NULL, b TEXT NOT NULL, created_by TEXT, created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (a, b))`); } catch (_) {}
// v3.5.48：账号合并可撤销——合并记录 + 合并时数据库每一行改动的日志（撤销时按日志倒放）。
// 撤销窗口 MERGE_UNDO_DAYS（默认 30 天），过期日志清掉（里面有被删账号的完整数据）。
try { db.exec(`CREATE TABLE IF NOT EXISTS merge_records (
  id         TEXT PRIMARY KEY,
  target_id  TEXT NOT NULL,
  target     TEXT,                            -- JSON 快照 {name, uid}
  sources    TEXT,                            -- JSON [{id,uid_seq,uid_code,name,email,phone}]
  via        TEXT,
  actor      TEXT,                            -- 操作人（审计格式 admin:<uid> / user:<uid> …）
  actor_uid  TEXT,
  journal    INTEGER NOT NULL DEFAULT 0,      -- 1 = 有改动日志、可撤销；0 = 日志已过期清掉
  undone_at  TEXT,
  undone_by  TEXT,
  undo_note  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS merge_journal (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT,
  merge_id TEXT NOT NULL,
  tbl      TEXT NOT NULL,
  op       TEXT NOT NULL,                     -- I / U / D
  rid      INTEGER,
  old_row  TEXT,
  new_row  TEXT
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_merge_journal ON merge_journal(merge_id, seq)'); } catch(_) {}
// v3.5.49：账号删除执行时，三方登录绑定 / 外部通讯录映射从账号上摘掉（快照存在申请里，恢复时放回），
// 并把这些外部身份封存：保留期内不能再用它登录，同步也不会给它重新建号 / 关联。彻底清除时随账号一起删掉。
try { db.exec('ALTER TABLE account_deletions ADD COLUMN ext_snapshot TEXT'); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS identity_blocks (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,                 -- 被删除的账号（彻底清除时随之删除）
  deletion_id TEXT,
  kind        TEXT NOT NULL,                 -- oauth（三方登录身份）/ dir（通讯录成员）
  provider    TEXT,                          -- oauth：provider key
  conn_id     TEXT,                          -- dir：通讯录连接（文件夹连接或组织自己的同步源）
  ext_id      TEXT NOT NULL,                 -- open_id / UserId
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_identity_blocks ON identity_blocks(kind, ext_id)'); } catch(_) {}
// 应用是否「重要、注销前须交接」（v3.5.44）
try { db.exec('ALTER TABLE apps ADD COLUMN handover_required INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
// v3.5.43：外部系统里的姓名（「应用内姓名」，不可靠，只展示；真实姓名以实名认证为准）
try { db.exec('ALTER TABLE dir_source_links ADD COLUMN ext_name TEXT'); } catch(_) {}
// 飞书成员的 union_id（同一企业的各个应用共用，open_id 则每个应用一份；v3.5.59）
try { db.exec('ALTER TABLE dir_source_links ADD COLUMN ext_union TEXT'); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_dir_links_union ON dir_source_links(ext_union) WHERE ext_union IS NOT NULL'); } catch(_) {}
// v3.5.37：同步给成员设过什么（kind=bind/key=provider/value=UserId；kind=pw/key=''/value=密码哈希）。
// 当前值 ≠ 记录值 = 被人单独改过 → 普通同步不覆盖，只有强确认的「全部覆盖同步」才覆盖。
try { db.exec(`CREATE TABLE IF NOT EXISTS dir_sync_applied (
  source_id  TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  kind       TEXT NOT NULL,
  key        TEXT NOT NULL DEFAULT '',
  value      TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (source_id, user_id, kind, key)
)`); } catch(_) {}
// 一次性迁移 v3.5.35 的「每组织单个配置」→ 同步源（迁完把 dir_sync 置空，所以重启不会重复迁）
try {
  const rows = db.prepare("SELECT id, dir_sync, dir_sync_state FROM oauth_subjects WHERE dir_sync IS NOT NULL AND dir_sync<>''").all();
  for (const r of rows) {
    let cfg = {}; try { cfg = JSON.parse(r.dir_sync); } catch (_) {}
    const sid = require('crypto').randomUUID();
    db.transaction(() => {
      db.prepare('INSERT INTO dir_sync_sources (id,subject_id,type,label,config,enabled,state) VALUES (?,?,?,?,?,?,?)')
        .run(sid, r.id, 'wecom', '企业微信', JSON.stringify(cfg), cfg.enabled === false ? 0 : 1, r.dir_sync_state || null);
      db.prepare('INSERT OR IGNORE INTO dir_source_links (source_id,ext_id,user_id,depts,updated_at) SELECT ?, ext_id, user_id, depts, updated_at FROM dir_sync_links WHERE subject_id=?').run(sid, r.id);
      db.prepare('DELETE FROM dir_sync_links WHERE subject_id=?').run(r.id);
      db.prepare('UPDATE oauth_subjects SET dir_sync=NULL, dir_sync_state=NULL WHERE id=?').run(r.id);
    })();
  }
} catch (e) { console.warn('[迁移] 通讯录同步配置迁移失败：', e.message); }
// 应用按组织开放：一个应用可开放给若干组织；该应用在 app_orgs 里没有任何行 = 全局（通用）应用。
try { db.exec(`CREATE TABLE IF NOT EXISTS app_orgs (
  app_id     TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  PRIMARY KEY (app_id, subject_id)
)`); } catch(_) {}
// 备忘录（v3.4.21）：个人备忘录，可打标签、转交给某用户、带图片/文件/链接附件。
try { db.exec(`CREATE TABLE IF NOT EXISTS memos (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  tags       TEXT NOT NULL DEFAULT '',          -- 逗号分隔
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_memos_owner ON memos(owner_id, updated_at)'); } catch(_) {}
// 备忘录附件：kind=image|file 用 data BLOB；kind=link 用 url。图片/文件只存白名单类型（后端 magic bytes 校验）。
try { db.exec(`CREATE TABLE IF NOT EXISTS memo_attachments (
  id         TEXT PRIMARY KEY,
  memo_id    TEXT NOT NULL,
  kind       TEXT NOT NULL,                      -- image | file | link
  filename   TEXT,
  mime       TEXT,
  size       INTEGER NOT NULL DEFAULT 0,
  url        TEXT,
  data       BLOB,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_memo_att ON memo_attachments(memo_id)'); } catch(_) {}
// 迁移：v3.4.14 里每套凭证各自独立——给无主体的凭证各建一个「同 id」主体（保持互不合并的现状）
try {
  const orphans = db.prepare("SELECT id,label FROM oauth_providers WHERE (subject_id IS NULL OR subject_id='') AND (folder_id IS NULL OR folder_id='')").all();
  const insS = db.prepare("INSERT OR IGNORE INTO oauth_subjects (id,name) VALUES (?,?)");
  const updP = db.prepare("UPDATE oauth_providers SET subject_id=? WHERE id=?");
  orphans.forEach(o => { insS.run(o.id, o.label || o.id); updP.run(o.id, o.id); });
} catch(_) {}

// 防篡改审计存证链（v3.4.17）：敏感/危险操作按发生顺序哈希链式存证，任何事后篡改都会断链被查出。
// row_hash = sha256(id\n event_type\n subject\n actor\n detail\n created_at\n prev_hash)，
// 首条 prev_hash = 64 个 0；逻辑与校验在 server/audit.js。
try { db.exec(`CREATE TABLE IF NOT EXISTS audit_chain (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  id         TEXT NOT NULL,
  event_type TEXT NOT NULL,
  subject    TEXT,
  actor      TEXT,
  detail     TEXT,
  created_at TEXT NOT NULL,
  prev_hash  TEXT NOT NULL,
  row_hash   TEXT NOT NULL
)`); } catch(_) {}

// 门禁（v3.5.0）：门/通道 + 授权规则（拒绝优先于允许）+ 通行记录 + 动态二维码一次性消费记录。
// 判定逻辑在 server/access.js；设备经开放 API /v1/access/* 接入。
try { db.exec(`CREATE TABLE IF NOT EXISTS access_doors (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  location    TEXT NOT NULL DEFAULT '',
  subject_id  TEXT,                               -- 归属组织（主体），可空=不归属任何组织
  status      TEXT NOT NULL DEFAULT 'enabled',    -- enabled | disabled
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 授权规则：grant_type = all(所有登录用户) | org | group | tag | level | user；effect=allow/deny（deny 优先）。
// weekdays 逗号分隔 0-6（0=周日），空=不限；time_start/time_end=HH:MM，空=不限。
try { db.exec(`CREATE TABLE IF NOT EXISTS access_rules (
  id          TEXT PRIMARY KEY,
  door_id     TEXT NOT NULL,
  grant_type  TEXT NOT NULL,
  grant_value TEXT NOT NULL DEFAULT '',
  effect      TEXT NOT NULL DEFAULT 'allow',
  weekdays    TEXT NOT NULL DEFAULT '',
  time_start  TEXT NOT NULL DEFAULT '',
  time_end    TEXT NOT NULL DEFAULT '',
  label       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_access_rules_door ON access_rules(door_id)'); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS access_logs (
  id          TEXT PRIMARY KEY,
  door_id     TEXT,
  door_name   TEXT,
  user_id     TEXT,
  user_name   TEXT,
  uid_seq     INTEGER,
  method      TEXT,                               -- qr | card | face | remote
  result      TEXT,                               -- allow | deny
  reason      TEXT,
  ip          TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_access_logs_door ON access_logs(door_id, created_at)'); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_access_logs_user ON access_logs(user_id, created_at)'); } catch(_) {}
// 动态二维码一次性消费：jti 用过即记，防截图重放（expire_at 为秒级 Unix，过期清理）。
try { db.exec(`CREATE TABLE IF NOT EXISTS access_qr_used (
  jti        TEXT PRIMARY KEY,
  expire_at  INTEGER NOT NULL
)`); } catch(_) {}
// 实体卡 / NFC（v3.5.2）：卡号↔用户绑定，门禁机读到卡号 → /v1/access/check 解析为用户再判定。
try { db.exec(`CREATE TABLE IF NOT EXISTS access_cards (
  id         TEXT PRIMARY KEY,
  card_no    TEXT NOT NULL UNIQUE,
  user_id    TEXT NOT NULL,
  label      TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'active',   -- active | disabled
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_access_cards_user ON access_cards(user_id)'); } catch(_) {}
// 人脸录入（v3.5.3）：独立于 KYC 的自愿人脸库。系统只存+下发，1:N 比对在门禁人脸一体机本地做。
// 一人一张；data 存 BLOB（随 data/sso.db 持久）。敏感 PII——录入/删除进审计，仅本人或管理员可管。
try { db.exec(`CREATE TABLE IF NOT EXISTS access_faces (
  user_id    TEXT PRIMARY KEY,
  mime       TEXT,
  size       INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'active',   -- active | disabled
  data       BLOB,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 授权规则加「生效日期区间」（v3.5.4，活动期间整体开放：YYYY-MM-DD，空=不限）
try { db.exec("ALTER TABLE access_rules ADD COLUMN valid_from TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE access_rules ADD COLUMN valid_to TEXT NOT NULL DEFAULT ''"); } catch(_) {}
// 访客通行码（v3.5.4）：时限 + 指定门 + 使用次数的临时凭证，可发给无账号访客；记录签发人（主人邀请可追溯）。
try { db.exec(`CREATE TABLE IF NOT EXISTS visitor_passes (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  visitor_name  TEXT NOT NULL DEFAULT '',
  visitor_phone TEXT NOT NULL DEFAULT '',
  door_ids      TEXT NOT NULL DEFAULT '',        -- 逗号分隔门 id
  issued_by     TEXT,                            -- 签发人 user_id（可追溯）
  issued_by_name TEXT,
  valid_from    TEXT NOT NULL DEFAULT '',        -- datetime，空=不限
  valid_to      TEXT NOT NULL DEFAULT '',
  max_uses      INTEGER NOT NULL DEFAULT 0,       -- 0=不限次
  used_count    INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',   -- active | revoked
  note          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 门禁子码 / 禁入时段 / 陪同带入（v3.5.29）
//   门：code_mode=any（主码/子码都认）| sub_only（只认本门子码）；sub_ttl=本门子码有效秒（0=跟随全局）；
//       escort_required=访客须陪同人扫码带入；blackout=禁入时段 JSON [{wd:[0-6],s:'HH:MM',e:'HH:MM',from:'YYYY-MM-DD',to:'YYYY-MM-DD'}]（对所有人生效，含访客/跨域）。
//   访客码：escort_user_id=指定陪同人（空则由签发人陪同）；blackout=该访客码自己的禁入时段。
try { db.exec("ALTER TABLE access_doors ADD COLUMN code_mode TEXT NOT NULL DEFAULT 'any'"); } catch(_) {}
try { db.exec("ALTER TABLE access_doors ADD COLUMN sub_ttl INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE access_doors ADD COLUMN escort_required INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE access_doors ADD COLUMN blackout TEXT NOT NULL DEFAULT ''"); } catch(_) {}
// 电子门（v3.5.105）：kind=physical（实体门，默认）| virtual（电子门/线上）。
//   电子门没有物理扫码终端，只用门禁规则做「线上校验某人是否有权访问」——隐藏于扫码「我能通行的门」、
//   在扫码/刷卡/人脸终端一律拒（reason virtual_door），改走线上门禁接口（/user/access/gate、/v1/access/gate）。
try { db.exec("ALTER TABLE access_doors ADD COLUMN kind TEXT NOT NULL DEFAULT 'physical'"); } catch(_) {}
try { db.exec("ALTER TABLE visitor_passes ADD COLUMN escort_user_id TEXT"); } catch(_) {}
try { db.exec("ALTER TABLE visitor_passes ADD COLUMN blackout TEXT NOT NULL DEFAULT ''"); } catch(_) {}
// 待陪同：访客在门口验码通过后挂一条，陪同人在有效期内到同一扇门扫自己的码即双双放行
try { db.exec(`CREATE TABLE IF NOT EXISTS access_escort_pending (
  id             TEXT PRIMARY KEY,
  door_id        TEXT NOT NULL,
  pass_id        TEXT NOT NULL,
  escort_user_id TEXT NOT NULL,
  visitor_name   TEXT NOT NULL DEFAULT '',
  expire_at      INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 跨系统联邦伙伴（v3.5.5）：共享密钥 + peer_code 配对。door_ids/app_ids = 本系统开放给该伙伴的门/应用。
// 作为被访问方(host)：用 secret 验对方跨域码、用 door_ids 判门；作为签发方：用 peer_code+secret 签跨域码。
try { db.exec(`CREATE TABLE IF NOT EXISTS federation_peers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  peer_code   TEXT NOT NULL UNIQUE,              -- 跨域码里的 iss，配对标识
  secret      TEXT NOT NULL,                     -- 共享密钥（明文存，像 OIDC client_secret）
  base_url    TEXT NOT NULL DEFAULT '',          -- 伙伴域地址（展示/参考）
  door_ids    TEXT NOT NULL DEFAULT '',          -- 本系统开放给该伙伴的门 id（逗号）
  app_ids     TEXT NOT NULL DEFAULT '',          -- 本系统开放给该伙伴的应用 id（逗号，应用跨域登录后续版本）
  valid_until TEXT NOT NULL DEFAULT '',          -- 合作到期（datetime，空=不限）
  status      TEXT NOT NULL DEFAULT 'active',    -- active | disabled
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 跨域应用登录（v3.5.7）：联邦访客的 OIDC 授权码/令牌——不绑 users 行（身份来自伙伴断言），故独立表（不受 users FK 约束）。
try { db.exec(`CREATE TABLE IF NOT EXISTS fed_oidc_codes (
  code            TEXT PRIMARY KEY,
  app_id          TEXT NOT NULL,
  peer_id         TEXT,
  claims          TEXT NOT NULL,                 -- 已按 scope 裁剪好的 claims JSON（sub/name/email/from_peer…）
  redirect_uri    TEXT NOT NULL,
  scope           TEXT NOT NULL DEFAULT 'openid',
  nonce           TEXT,
  code_challenge  TEXT,
  challenge_method TEXT,
  used            INTEGER NOT NULL DEFAULT 0,
  expires_at      INTEGER NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS fed_oidc_tokens (
  token_hash  TEXT PRIMARY KEY,
  app_id      TEXT NOT NULL,
  claims      TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT 'openid',
  expires_at  INTEGER NOT NULL
)`); } catch(_) {}
// B 侧：伙伴(A)开放给我们的应用登记，供本域用户一键跳转登录
try { db.exec(`CREATE TABLE IF NOT EXISTS fed_apps (
  id            TEXT PRIMARY KEY,
  peer_id       TEXT NOT NULL,                   -- 对应 federation_peers.id（用它的 secret 签 launch token）
  a_base_url    TEXT NOT NULL,                   -- 伙伴域地址
  app_client_id TEXT NOT NULL,
  app_name      TEXT NOT NULL DEFAULT '',
  callback_url  TEXT NOT NULL,
  scope         TEXT NOT NULL DEFAULT 'openid profile email',
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 组织管理员（v3.5.8）：套用分组管理员的概念——登录主体(组织)可指定成员为管理员，代管成员/签发访客码。
try { db.exec(`CREATE TABLE IF NOT EXISTS oauth_subject_admins (
  subject_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  PRIMARY KEY (subject_id, user_id)
)`); } catch(_) {}
// 身份核验（v3.5.12）：核验员扫码查对方脱敏身份卡。
// 自定义核验字段（管理员可增删）+ 每用户字段值 + 核验员授权（长期/限期，可限定组织）。
try { db.exec(`CREATE TABLE IF NOT EXISTS verify_fields (
  id         TEXT PRIMARY KEY,
  field_key  TEXT NOT NULL UNIQUE,
  label      TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'text',      -- text | date(展示到年月)
  masked     INTEGER NOT NULL DEFAULT 0,         -- 1=值脱敏展示
  sort_order INTEGER NOT NULL DEFAULT 0,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS user_verify_values (
  user_id  TEXT NOT NULL,
  field_id TEXT NOT NULL,
  value    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, field_id)
)`); } catch(_) {}
try { db.exec(`CREATE TABLE IF NOT EXISTS access_verifiers (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  subject_id TEXT,                               -- 限定只核验该组织成员；空=任何人
  valid_from TEXT NOT NULL DEFAULT '',           -- 空=长期
  valid_to   TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_verifiers_user ON access_verifiers(user_id)'); } catch(_) {}

// 设备管理（v3.5.21）：登记 + 台账。kind=apple|google|microsoft|access_controller|card_reader。
// 归属：owner_user_id（绑用户）/ subject_id（归属组织）；门禁机/读卡器可 door_id 关联现有 access_doors。
try { db.exec(`CREATE TABLE IF NOT EXISTS devices (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL DEFAULT 'apple',
  serial        TEXT NOT NULL DEFAULT '',
  owner_user_id TEXT,
  subject_id    TEXT,                               -- 归属组织（登录主体）；空=不归属组织
  door_id       TEXT,                               -- 门禁机/读卡器关联的门；空=不关联
  status        TEXT NOT NULL DEFAULT 'active',     -- active | disabled | lost
  tags          TEXT NOT NULL DEFAULT '',           -- 逗号分隔
  note          TEXT NOT NULL DEFAULT '',
  last_seen     TEXT,                               -- 心跳上报时间
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_devices_subject ON devices(subject_id)'); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices(owner_user_id)'); } catch(_) {}
// ⚠️ 设备补列必须在建表之后（全新数据库首次启动时表还不存在，ALTER 会被静默吞掉，之后 prepare 引用新列即崩溃）
// MDM 纳管（v3.5.82）：设备补列——纳管状态 / agent 鉴权密钥哈希 / 系统版本 / 型号 / 锁定态 / 下发时间
try { db.exec("ALTER TABLE devices ADD COLUMN enroll_status TEXT NOT NULL DEFAULT 'unenrolled'"); } catch(_) {}  // unenrolled|pending|enrolled|retired
try { db.exec('ALTER TABLE devices ADD COLUMN enroll_hash TEXT'); } catch(_) {}       // agent check-in 用的 enroll secret 的 sha256
try { db.exec('ALTER TABLE devices ADD COLUMN os_version TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE devices ADD COLUMN model TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE devices ADD COLUMN supervised INTEGER NOT NULL DEFAULT 0'); } catch(_) {}
try { db.exec('ALTER TABLE devices ADD COLUMN lock_state TEXT'); } catch(_) {}          // null|locked（agent 回报）
try { db.exec('ALTER TABLE devices ADD COLUMN last_command_at TEXT'); } catch(_) {}
// MDM 多传输（v3.5.84）：pull_agent（电脑跑 agent.js）/ apple_mdm / google_chrome / android_mgmt
try { db.exec("ALTER TABLE devices ADD COLUMN transport TEXT NOT NULL DEFAULT 'pull_agent'"); } catch(_) {}
try { db.exec('ALTER TABLE devices ADD COLUMN ext_device_id TEXT'); } catch(_) {}   // 厂商侧设备 id（Android resourceName / Chrome deviceId / Apple UDID）
// Apple MDM（v3.5.88）：设备 check-in(TokenUpdate) 时上报的 APNs 推送凭据
try { db.exec('ALTER TABLE devices ADD COLUMN mdm_push_token TEXT'); } catch(_) {}   // APNs device token（hex）
try { db.exec('ALTER TABLE devices ADD COLUMN mdm_push_magic TEXT'); } catch(_) {}
try { db.exec('ALTER TABLE devices ADD COLUMN mdm_unlock_token TEXT'); } catch(_) {} // ClearPasscode 用（base64）
// 设备认领（v3.5.96）：管理员下发 ≠ 直接生效,用户确认认领(或输领取码)后才放开使用。
// claim_status: claimed(已认领/可用) | pending(待用户确认) | unclaimed(有领取码,等人用码认领)。存量设备默认 claimed(不打断)。
try { db.exec("ALTER TABLE devices ADD COLUMN claim_status TEXT NOT NULL DEFAULT 'claimed'"); } catch(_) {}
try { db.exec('ALTER TABLE devices ADD COLUMN claim_code TEXT'); } catch(_) {}
// 打印接入（v3.5.97，Phase 1）：打印机作设备一种(kind=printer),打印代理机 kind=print_agent(复用 enroll_hash 鉴权)。
try { db.exec('ALTER TABLE devices ADD COLUMN print_queues TEXT'); } catch(_) {}   // print_agent 上报的可见系统打印队列(JSON),供管理端映射

// ── MDM 设备管理纳管（v3.5.82）──
// 真实厂商协议（Apple MDM over APNs / Android Management API / Windows MDM）需要厂商证书，本机无法联调、
// 作为「传输适配器」gated（见 server/mdm.js）。核心是「拉取式设备代理」：设备 agent 用 enroll secret 轮询
// check-in 拉取待执行命令、回报结果——传输无关、可单测。device_commands 是命令队列，mdm_profiles 是配置描述文件。
try { db.exec(`CREATE TABLE IF NOT EXISTS device_commands (
  id          TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL,
  type        TEXT NOT NULL,                      -- lock|unlock|restart|clear_passcode|locate|wipe|retire|push_profile|remove_profile|custom
  payload     TEXT NOT NULL DEFAULT '{}',         -- JSON：锁屏留言/PIN、push_profile 的 profile_id 等
  status      TEXT NOT NULL DEFAULT 'pending',    -- pending|sent|acked|failed|canceled
  result      TEXT NOT NULL DEFAULT '',           -- agent 回报（JSON/文本）
  issued_by   TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at     TEXT,
  acked_at    TEXT
)`); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_devcmd_device ON device_commands(device_id, status)'); } catch(_) {}
// 配置描述文件（WiFi/限制/证书…以 JSON payload 描述）；push_profile 命令引用它
try { db.exec(`CREATE TABLE IF NOT EXISTS mdm_profiles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'apple',      -- apple|google|microsoft|generic
  payload     TEXT NOT NULL DEFAULT '{}',         -- JSON 配置载荷
  subject_id  TEXT,                               -- 归属组织（空=全局）
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
// 设备已装描述文件（push_profile acked 后写入；remove_profile 后删）
try { db.exec(`CREATE TABLE IF NOT EXISTS device_profiles (
  device_id    TEXT NOT NULL,
  profile_id   TEXT NOT NULL,
  state        TEXT NOT NULL DEFAULT 'installed', -- installed|pending|failed
  installed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_id, profile_id)
)`); } catch(_) {}

// 成员多联系方式（v3.5.63）：一个成员可挂多个手机/邮箱（上限按组织/全局可配）。
// 企业微信登录把成员的 mobile/email/biz_mail 作初始数据灌进来（source=wecom*），之后管理端/用户端可增删。
// ⚠️ 额外联系方式只作资料，不用作登录标识符；登录仍只认 users.email/users.phone（is_primary=1 的那条镜像到主字段）。
try { db.exec(`CREATE TABLE IF NOT EXISTS user_contacts (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  kind       TEXT NOT NULL,                        -- 'phone' | 'email'
  value      TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'manual',        -- manual | wecom | wecom_biz ...
  is_primary INTEGER NOT NULL DEFAULT 0,            -- 是否主联系方式（镜像到 users.email/phone）
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`); } catch(_) {}
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_user_contacts_uniq ON user_contacts(user_id, kind, value)'); } catch(_) {}
try { db.exec('CREATE INDEX IF NOT EXISTS idx_user_contacts_user ON user_contacts(user_id)'); } catch(_) {}

// 注：这里曾有一行 UPDATE api_keys SET status='revoked' WHERE status='active'，
// 注释标称「一次性历史迁移」，实际没有任何条件保护，等于每次服务启动都作废全部密钥
// （Zeabur 每次部署都重启 → 每次发版第三方密钥集体失效）。v3.3.0 已删除。
// 若将来真需要一次性迁移，请用带版本标记的方式，不要写成无条件语句。

// ──────────────────────────────────────────
// 辅助：生成 uid_seq
// ──────────────────────────────────────────
function nextUidSeq() {
  const r = db.prepare('INSERT INTO uid_seq DEFAULT VALUES').run();
  return r.lastInsertRowid;
}

// ──────────────────────────────────────────
// UID 生成（对外展示/登录用的 uid_code）
//   UID_MODE   = sequential（默认，按 uid_seq 补零）| random（随机数字）
//   UID_PREFIX = 前缀，如 QWQ-（默认空）
//   UID_LENGTH = 数字位数（默认 5，夹在 1~24）
// uid_seq 仍是内部自增整数，永不改；uid_code 才是自定义的那个。
// ──────────────────────────────────────────
function genUidCode(seq) {
  const prefix = String(process.env.UID_PREFIX || '');
  const len    = Math.max(1, Math.min(24, parseInt(process.env.UID_LENGTH, 10) || 5));
  const mode   = String(process.env.UID_MODE || 'sequential').trim().toLowerCase();
  const findByCode = db.prepare('SELECT 1 FROM users WHERE uid_code = ?');
  if (mode === 'random') {
    for (let t = 0; t < 60; t++) {
      let n = '';
      for (let i = 0; i < len; i++) n += Math.floor(Math.random() * 10);
      const code = prefix + n;
      if (!findByCode.get(code)) return code;    // 撞号重试
    }
    // 兜底：随机多次都撞号，退回顺序
  }
  return prefix + String(seq).padStart(len, '0');
}

const _insertUser = db.prepare(`INSERT INTO users
  (id,uid_seq,uid_code,name,email,phone,password_hash,role,admin_level,user_level,status,group_id,is_public,owner_group_id)
  VALUES (@id,@uid_seq,@uid_code,@name,@email,@phone,@password_hash,@role,@admin_level,@user_level,@status,@group_id,@is_public,@owner_group_id)`);

/** 统一的用户创建入口：自动分配 uid_seq + 按规则生成 uid_code。所有建号处都走这里。 */
function createUser(f = {}) {
  const { randomUUID } = require('crypto');
  const uid_seq  = nextUidSeq();
  const id       = f.id || randomUUID();
  const uid_code = genUidCode(uid_seq);
  _insertUser.run({
    id, uid_seq, uid_code,
    name: f.name || '',
    email: f.email ?? null,
    phone: f.phone ?? null,
    password_hash: f.password_hash ?? null,
    role: f.role || 'user',
    admin_level: f.admin_level ?? null,
    user_level: f.user_level ?? 4,
    status: f.status || 'active',
    group_id: f.group_id ?? null,
    is_public: f.is_public ? 1 : 0,
    owner_group_id: f.owner_group_id ?? null,
  });
  return db.prepare('SELECT * FROM users WHERE id=?').get(id);
}

// ──────────────────────────────────────────
// 用户
// ──────────────────────────────────────────
const userStmts = {
  findById:      db.prepare('SELECT * FROM users WHERE id = ?'),
  findByEmail:   db.prepare('SELECT * FROM users WHERE email = ?'),
  findByPhone:   db.prepare('SELECT * FROM users WHERE phone = ?'),
  findByUidSeq:  db.prepare('SELECT * FROM users WHERE uid_seq = ?'),
  findByUidCode: db.prepare('SELECT * FROM users WHERE uid_code = ?'),   // 自定义 UID 登录用
  findByName:    db.prepare('SELECT * FROM users WHERE name = ?'),   // 用户名可能重名，用 .all()
  create:        createUser,
  // 公共账号（is_public=1）不进普通用户列表 / 统计
  findAll:       db.prepare('SELECT * FROM users WHERE is_public=0 ORDER BY uid_seq ASC'),
  findByStatus:  db.prepare('SELECT * FROM users WHERE status = ? AND is_public=0 ORDER BY uid_seq ASC'),
  countAll:      db.prepare('SELECT COUNT(*) as n FROM users WHERE is_public=0'),
  countVerified: db.prepare('SELECT COUNT(*) as n FROM users WHERE kyc_verified = 1 AND is_public=0'),
  countActive:   db.prepare("SELECT COUNT(*) as n FROM users WHERE status='active' AND is_public=0 AND date(last_checkin)=date('now')"),

  insert: db.prepare(`INSERT INTO users
    (id,uid_seq,name,email,phone,password_hash,role,admin_level,user_level,status)
    VALUES (@id,@uid_seq,@name,@email,@phone,@password_hash,@role,@admin_level,@user_level,@status)`),

  update: db.prepare(`UPDATE users SET
    name=@name, email=@email, phone=@phone, avatar=@avatar,
    status=@status, user_level=@user_level, admin_level=@admin_level,
    updated_at=datetime('now') WHERE id=@id`),

  updatePassword: db.prepare(`UPDATE users SET password_hash=?, updated_at=datetime('now') WHERE id=?`),

  setKyc: db.prepare(`UPDATE users SET
    kyc_verified=1, kyc_name=@name, kyc_id_tail=@id_tail,
    kyc_provider=@provider, kyc_verified_at=datetime('now'), updated_at=datetime('now')
    WHERE id=@user_id`),

  clearKyc: db.prepare(`UPDATE users SET
    kyc_verified=0, kyc_name=NULL, kyc_id_tail=NULL,
    kyc_provider=NULL, kyc_verified_at=NULL, updated_at=datetime('now')
    WHERE id=?`),

  addPoints: db.prepare('UPDATE users SET points = points + ?, updated_at=datetime(\'now\') WHERE id=?'),
  checkin:   db.prepare(`UPDATE users SET
    checkin_streak = checkin_streak + 1,
    last_checkin = date('now'),
    updated_at = datetime('now')
    WHERE id=?`),
  resetStreak: db.prepare(`UPDATE users SET checkin_streak=1, last_checkin=date('now'), updated_at=datetime('now') WHERE id=?`),

  // 2FA
  set2fa:     db.prepare("UPDATE users SET twofa_enabled=?, twofa_secret=?, updated_at=datetime('now') WHERE id=?"),
  setAppTwofa:db.prepare("UPDATE users SET app_2fa_enabled=?, updated_at=datetime('now') WHERE id=?"),
  setAppRealtime:db.prepare("UPDATE users SET app_realtime_enabled=?, updated_at=datetime('now') WHERE id=?"),
  setAutoCheckinOff:db.prepare("UPDATE users SET auto_checkin_off=?, updated_at=datetime('now') WHERE id=?"),  // v3.5.156 用户级自动签到开关
};

// ──────────────────────────────────────────
// 2FA 恢复码 / Passkey 凭据
// ──────────────────────────────────────────
const twofaStmts = {
  insertCode:  db.prepare('INSERT INTO twofa_recovery_codes (id,user_id,code_hash) VALUES (?,?,?)'),
  listCodes:   db.prepare('SELECT * FROM twofa_recovery_codes WHERE user_id=? AND used=0'),
  findCode:    db.prepare('SELECT * FROM twofa_recovery_codes WHERE user_id=? AND code_hash=? AND used=0'),
  useCode:     db.prepare('UPDATE twofa_recovery_codes SET used=1 WHERE id=?'),
  clearCodes:  db.prepare('DELETE FROM twofa_recovery_codes WHERE user_id=?'),
  countCodes:  db.prepare('SELECT COUNT(*) AS n FROM twofa_recovery_codes WHERE user_id=? AND used=0'),
};

// 打印接入（v3.5.97）
const printerStmts = {
  cfgGet:    db.prepare('SELECT * FROM printer_config WHERE device_id=?'),
  cfgUpsert: db.prepare(`INSERT INTO printer_config (device_id,transport,agent_id,queue_name,ipp_url,color,duplex,default_media)
                         VALUES (@device_id,@transport,@agent_id,@queue_name,@ipp_url,@color,@duplex,@default_media)
                         ON CONFLICT(device_id) DO UPDATE SET transport=@transport,agent_id=@agent_id,queue_name=@queue_name,ipp_url=@ipp_url,color=@color,duplex=@duplex,default_media=@default_media`),
  cfgRemove: db.prepare('DELETE FROM printer_config WHERE device_id=?'),
  setQueues: db.prepare("UPDATE devices SET print_queues=?, last_seen=datetime('now'), updated_at=datetime('now') WHERE id=?"),
};
const printJobStmts = {
  insert:    db.prepare(`INSERT INTO print_jobs (id,printer_id,user_id,subject_id,file_name,mime,size,data,copies,duplex,color,media,category,pages,watermark,status)
                         VALUES (@id,@printer_id,@user_id,@subject_id,@file_name,@mime,@size,@data,@copies,@duplex,@color,@media,@category,@pages,@watermark,@status)`),
  get:       db.prepare('SELECT id,printer_id,user_id,subject_id,file_name,mime,size,copies,duplex,color,media,category,pages,watermark,status,result,created_at FROM print_jobs WHERE id=?'),
  fileOf:    db.prepare('SELECT data,mime,file_name,printer_id,status,user_id,subject_id,watermark FROM print_jobs WHERE id=?'),
  byUser:    db.prepare('SELECT j.id,j.printer_id,j.file_name,j.copies,j.category,j.pages,j.watermark,j.status,j.result,j.created_at,d.name AS printer_name FROM print_jobs j LEFT JOIN devices d ON d.id=j.printer_id WHERE j.user_id=? ORDER BY j.created_at DESC LIMIT 100'),
  byPrinter: db.prepare('SELECT id,user_id,file_name,copies,category,pages,watermark,status,result,created_at FROM print_jobs WHERE printer_id=? ORDER BY created_at DESC LIMIT 200'),
  // 某代理机负责的所有打印机的待打印任务（只取 pending；pending_approval 要先审批）
  pendingForAgent: db.prepare(`SELECT j.id,j.file_name,j.mime,j.copies,j.duplex,j.color,j.media,pc.queue_name
    FROM print_jobs j JOIN printer_config pc ON pc.device_id=j.printer_id
    WHERE pc.agent_id=? AND pc.transport='agent' AND j.status='pending' ORDER BY j.created_at LIMIT 20`),
  // 打印审计看板（v3.5.100）：某组织一段时间内的打印任务（带发起人/打印机名）
  auditByOrg: db.prepare(`SELECT j.id,j.printer_id,j.user_id,j.file_name,j.copies,j.category,j.pages,j.watermark,j.status,j.result,j.created_at,
      d.name AS printer_name, u.name AS user_name, u.uid_seq AS user_uid
    FROM print_jobs j LEFT JOIN devices d ON d.id=j.printer_id LEFT JOIN users u ON u.id=j.user_id
    WHERE j.subject_id=? AND j.created_at>=? ORDER BY j.created_at DESC LIMIT 500`),
  // 直连 IPP 的待打印任务（v3.5.99，服务端 worker 拉取直发）
  pendingIpp: db.prepare(`SELECT j.id,j.file_name,j.mime,j.copies,j.duplex,j.color,j.media,j.watermark,j.user_id,j.subject_id,pc.ipp_url
    FROM print_jobs j JOIN printer_config pc ON pc.device_id=j.printer_id
    WHERE pc.transport='ipp' AND pc.ipp_url IS NOT NULL AND pc.ipp_url!='' AND j.status='pending' ORDER BY j.created_at LIMIT 5`),
  // 组织的待审批任务（跨该组织所有打印机）
  pendingApprovalsForOrg: db.prepare(`SELECT j.id,j.printer_id,j.user_id,j.file_name,j.copies,j.category,j.pages,j.watermark,j.created_at,
      d.name AS printer_name, u.name AS user_name, u.uid_seq AS user_uid
    FROM print_jobs j LEFT JOIN devices d ON d.id=j.printer_id LEFT JOIN users u ON u.id=j.user_id
    WHERE j.subject_id=? AND j.status='pending_approval' ORDER BY j.created_at`),
  setStatus: db.prepare("UPDATE print_jobs SET status=?, result=COALESCE(?,result), updated_at=datetime('now') WHERE id=?"),
  approve:   db.prepare("UPDATE print_jobs SET status='pending', approver=?, decided_at=datetime('now'), updated_at=datetime('now') WHERE id=? AND status='pending_approval'"),
  deny:      db.prepare("UPDATE print_jobs SET status='failed', result=?, approver=?, decided_at=datetime('now'), data=NULL, updated_at=datetime('now') WHERE id=? AND status='pending_approval'"),
  clearData: db.prepare("UPDATE print_jobs SET data=NULL WHERE id=?"),
  cancel:    db.prepare("UPDATE print_jobs SET status='canceled', data=NULL, updated_at=datetime('now') WHERE id=? AND user_id=? AND status IN ('pending','pending_approval')"),
  countUserDay: db.prepare("SELECT COUNT(*) n FROM print_jobs WHERE user_id=? AND created_at >= datetime('now','-1 day')"),
  // 配额：当日已占用页数（排除已取消/被拒的任务）
  pagesUserDay:     db.prepare("SELECT COALESCE(SUM(pages),0) n FROM print_jobs WHERE user_id=? AND created_at >= datetime('now','-1 day') AND status NOT IN ('canceled','failed')"),
  pagesOrgDay:      db.prepare("SELECT COALESCE(SUM(pages),0) n FROM print_jobs WHERE subject_id=? AND created_at >= datetime('now','-1 day') AND status NOT IN ('canceled','failed')"),
  pagesPlatformDay: db.prepare("SELECT COALESCE(SUM(pages),0) n FROM print_jobs WHERE created_at >= datetime('now','-1 day') AND status NOT IN ('canceled','failed')"),
  removeByPrinter: db.prepare('DELETE FROM print_jobs WHERE printer_id=?'),
  purgeOld:  db.prepare("UPDATE print_jobs SET data=NULL WHERE data IS NOT NULL AND created_at < datetime('now', ?)"),
};
// 打印触发规则（v3.5.98）：组织管理员设定「文档类别 → 水印/审批」
const printRuleStmts = {
  bySubject: db.prepare('SELECT * FROM print_rules WHERE subject_id=? ORDER BY sort_order, created_at'),
  get:       db.prepare('SELECT * FROM print_rules WHERE id=?'),
  getCat:    db.prepare('SELECT * FROM print_rules WHERE subject_id=? AND category=?'),
  defaultOf: db.prepare('SELECT * FROM print_rules WHERE subject_id=? AND is_default=1 LIMIT 1'),
  insert:    db.prepare('INSERT INTO print_rules (id,subject_id,category,label,watermark,approval,is_default,sort_order) VALUES (@id,@subject_id,@category,@label,@watermark,@approval,@is_default,@sort_order)'),
  update:    db.prepare('UPDATE print_rules SET label=@label,watermark=@watermark,approval=@approval,is_default=@is_default,sort_order=@sort_order WHERE id=@id'),
  clearDefault: db.prepare('UPDATE print_rules SET is_default=0 WHERE subject_id=? AND id!=?'),
  remove:    db.prepare('DELETE FROM print_rules WHERE id=?'),
  removeBySubject: db.prepare('DELETE FROM print_rules WHERE subject_id=?'),
};

// 应用内 TOTP 保管库（v3.5.95）：服务器只存密文
const totpVaultStmts = {
  get:        db.prepare('SELECT * FROM totp_vault WHERE user_id=?'),
  init:       db.prepare("INSERT INTO totp_vault (user_id,kdf_salt,verifier,kdf_iter) VALUES (@user_id,@kdf_salt,@verifier,@kdf_iter)"),
  reset:      db.prepare("UPDATE totp_vault SET kdf_salt=@kdf_salt,verifier=@verifier,kdf_iter=@kdf_iter,updated_at=datetime('now') WHERE user_id=@user_id"),
  drop:       db.prepare('DELETE FROM totp_vault WHERE user_id=?'),
  items:      db.prepare('SELECT * FROM totp_vault_items WHERE user_id=? ORDER BY sort_order, created_at'),
  itemGet:    db.prepare('SELECT * FROM totp_vault_items WHERE id=? AND user_id=?'),
  itemInsert: db.prepare("INSERT INTO totp_vault_items (id,user_id,label,issuer,enc,sort_order) VALUES (@id,@user_id,@label,@issuer,@enc,@sort_order)"),
  itemUpdate: db.prepare("UPDATE totp_vault_items SET label=@label, issuer=@issuer WHERE id=@id AND user_id=@user_id"),
  itemDelete: db.prepare('DELETE FROM totp_vault_items WHERE id=? AND user_id=?'),
  itemsDrop:  db.prepare('DELETE FROM totp_vault_items WHERE user_id=?'),
  itemCount:  db.prepare('SELECT COUNT(*) AS n FROM totp_vault_items WHERE user_id=?'),
};

// App 审批式 2FA（v3.5.94）：登录审批请求
const loginApprovalStmts = {
  insert:       db.prepare("INSERT INTO login_approvals (id,user_id,status,method,ip,ua,expires_at) VALUES (@id,@user_id,'pending',@method,@ip,@ua,@expires_at)"),
  get:          db.prepare('SELECT * FROM login_approvals WHERE id=?'),
  pendingByUser:db.prepare("SELECT * FROM login_approvals WHERE user_id=? AND status='pending' AND expires_at > datetime('now') ORDER BY created_at DESC"),
  setStatus:    db.prepare("UPDATE login_approvals SET status=?, decided_at=datetime('now') WHERE id=? AND status='pending'"),
  purgeOld:     db.prepare("DELETE FROM login_approvals WHERE expires_at < datetime('now','-1 day')"),
};

// App 实时确认码（v3.5.103）：每用户一条当前有效码（upsert 覆盖，消费/超限即删）
const realtimeCodeStmts = {
  set:        db.prepare(`INSERT INTO realtime_codes (user_id,code_hash,expires_at,attempts,created_at) VALUES (?,?,?,0,datetime('now'))
                          ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0, created_at=datetime('now')`),
  get:        db.prepare('SELECT * FROM realtime_codes WHERE user_id=?'),
  clear:      db.prepare('DELETE FROM realtime_codes WHERE user_id=?'),
  bumpAttempt:db.prepare('UPDATE realtime_codes SET attempts=attempts+1 WHERE user_id=?'),
  purgeOld:   db.prepare('DELETE FROM realtime_codes WHERE expires_at < ?'),
};

const webauthnStmts = {
  insert:      db.prepare(`INSERT INTO webauthn_credentials (id,user_id,cred_id,public_key,counter,transports,name)
    VALUES (@id,@user_id,@cred_id,@public_key,@counter,@transports,@name)`),
  listByUser:  db.prepare('SELECT * FROM webauthn_credentials WHERE user_id=? ORDER BY created_at DESC'),
  findByCredId:db.prepare('SELECT * FROM webauthn_credentials WHERE cred_id=?'),
  updateCounter: db.prepare("UPDATE webauthn_credentials SET counter=?, last_used_at=datetime('now') WHERE id=?"),
  rename:      db.prepare('UPDATE webauthn_credentials SET name=? WHERE id=? AND user_id=?'),
  remove:      db.prepare('DELETE FROM webauthn_credentials WHERE id=? AND user_id=?'),
  countByUser: db.prepare('SELECT COUNT(*) AS n FROM webauthn_credentials WHERE user_id=?'),
};

// Passkey 一次性 challenge（v3.5.139）
const webauthnChallengeStmts = {
  insert: db.prepare("INSERT OR REPLACE INTO webauthn_challenges (challenge,kind,user_id,created_at) VALUES (?,?,?,datetime('now'))"),
  get:    db.prepare('SELECT * FROM webauthn_challenges WHERE challenge=? AND kind=?'),
  del:    db.prepare('DELETE FROM webauthn_challenges WHERE challenge=?'),
  purge:  db.prepare("DELETE FROM webauthn_challenges WHERE created_at < datetime('now','-10 minutes')"),
};

// ──────────────────────────────────────────
// 公告
// ──────────────────────────────────────────
const announcementStmts = {
  findAll:    db.prepare('SELECT * FROM announcements ORDER BY created_at DESC'),
  findActive: db.prepare("SELECT * FROM announcements WHERE active=1 ORDER BY (level='urgent') DESC, created_at DESC"),
  findById:   db.prepare('SELECT * FROM announcements WHERE id=?'),
  // updated_at 用毫秒精度（strftime %f），避免"同一秒内更新+已读"导致重弹漏判
  insert:     db.prepare("INSERT INTO announcements (id,title,content,level,active,link,updated_at) VALUES (@id,@title,@content,@level,@active,@link,strftime('%Y-%m-%d %H:%M:%f','now'))"),
  update:     db.prepare("UPDATE announcements SET title=@title, content=@content, level=@level, active=@active, link=@link, updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=@id"),
  setActive:  db.prepare("UPDATE announcements SET active=?, updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?"),
  remove:     db.prepare('DELETE FROM announcements WHERE id=?'),
  // 已读状态
  getRead:    db.prepare('SELECT read_version FROM announcement_reads WHERE user_id=? AND announcement_id=?'),
  markRead:   db.prepare(`INSERT INTO announcement_reads (user_id,announcement_id,read_version) VALUES (?,?,?)
    ON CONFLICT(user_id,announcement_id) DO UPDATE SET read_version=excluded.read_version, read_at=datetime('now')`),
  clearReads: db.prepare('DELETE FROM announcement_reads WHERE announcement_id=?'),
};

// ──────────────────────────────────────────
// 用户分组 / 标签
// ──────────────────────────────────────────
const groupStmts = {
  all:    db.prepare('SELECT g.*, (SELECT COUNT(*) FROM users u WHERE u.group_id=g.id AND u.is_public=0) AS user_count FROM user_groups g ORDER BY g.created_at ASC'),
  get:    db.prepare('SELECT * FROM user_groups WHERE id=?'),
  insert: db.prepare('INSERT INTO user_groups (id,name,color) VALUES (?,?,?)'),
  update: db.prepare('UPDATE user_groups SET name=?, color=? WHERE id=?'),
  remove: db.prepare('DELETE FROM user_groups WHERE id=?'),
  clearFromUsers: db.prepare('UPDATE users SET group_id=NULL WHERE group_id=?'),
  setUser: db.prepare("UPDATE users SET group_id=?, updated_at=datetime('now') WHERE id=?"),
  membersOf: db.prepare("SELECT * FROM users WHERE group_id=? AND is_public=0 ORDER BY uid_seq ASC"),
  // 分组管理员
  admins:       db.prepare('SELECT user_id FROM group_admins WHERE group_id=?'),
  isAdmin:      db.prepare('SELECT 1 FROM group_admins WHERE group_id=? AND user_id=?'),
  clearAdmins:  db.prepare('DELETE FROM group_admins WHERE group_id=?'),
  addAdmin:     db.prepare('INSERT OR IGNORE INTO group_admins (group_id,user_id) VALUES (?,?)'),
  removeAdminEverywhere: db.prepare('DELETE FROM group_admins WHERE user_id=?'),
  // 我管理的分组（真实用户视角）
  managedBy:    db.prepare(`SELECT g.* FROM user_groups g JOIN group_admins ga ON ga.group_id=g.id
    WHERE ga.user_id=? ORDER BY g.created_at ASC`),
};
const tagStmts = {
  all:    db.prepare('SELECT t.*, (SELECT COUNT(*) FROM user_tag_map m WHERE m.tag_id=t.id) AS user_count FROM user_tags t ORDER BY t.created_at ASC'),
  get:    db.prepare('SELECT * FROM user_tags WHERE id=?'),
  insert: db.prepare('INSERT INTO user_tags (id,name,color) VALUES (?,?,?)'),
  update: db.prepare('UPDATE user_tags SET name=?, color=? WHERE id=?'),
  remove: db.prepare('DELETE FROM user_tags WHERE id=?'),
  removeMap: db.prepare('DELETE FROM user_tag_map WHERE tag_id=?'),
  ofUser:   db.prepare('SELECT t.* FROM user_tags t JOIN user_tag_map m ON t.id=m.tag_id WHERE m.user_id=? ORDER BY t.created_at ASC'),
  clearUser:db.prepare('DELETE FROM user_tag_map WHERE user_id=?'),
  addToUser:db.prepare('INSERT OR IGNORE INTO user_tag_map (user_id,tag_id) VALUES (?,?)'),
};

// ──────────────────────────────────────────
// 公共账号（共享账号）
// ──────────────────────────────────────────
const publicAcctStmts = {
  // 某分组下的所有公共账号（带授权成员数）
  byGroup: db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM public_account_members m WHERE m.public_id=u.id) AS member_count
    FROM users u WHERE u.is_public=1 AND u.owner_group_id=? ORDER BY u.created_at ASC`),
  get:     db.prepare('SELECT * FROM users WHERE id=? AND is_public=1'),
  remove:  db.prepare('DELETE FROM users WHERE id=? AND is_public=1'),
  // 授权成员
  members:    db.prepare('SELECT user_id FROM public_account_members WHERE public_id=?'),
  clearMembers: db.prepare('DELETE FROM public_account_members WHERE public_id=?'),
  addMember:  db.prepare('INSERT OR IGNORE INTO public_account_members (public_id,user_id) VALUES (?,?)'),
  isMember:   db.prepare('SELECT 1 FROM public_account_members WHERE public_id=? AND user_id=?'),
  // 某真实用户可切换的公共账号：被授权 + 该用户当前仍在公共账号所属分组内
  availableFor: db.prepare(`SELECT p.id, p.name, p.uid_code, p.uid_seq, p.owner_group_id, g.name AS group_name, g.color AS group_color
    FROM public_account_members m
    JOIN users p ON p.id=m.public_id AND p.is_public=1
    JOIN users u ON u.id=m.user_id
    LEFT JOIN user_groups g ON g.id=p.owner_group_id
    WHERE m.user_id=? AND u.group_id=p.owner_group_id
    ORDER BY p.created_at ASC`),
};

// ──────────────────────────────────────────
// 站点法律文档
// ──────────────────────────────────────────
const documentStmts = {
  get:    db.prepare('SELECT * FROM site_documents WHERE doc_key=?'),
  upsert: db.prepare(`INSERT INTO site_documents (doc_key,title,content,link,updated_at) VALUES (?,?,?,?,datetime('now'))
    ON CONFLICT(doc_key) DO UPDATE SET title=excluded.title, content=excluded.content, link=excluded.link, updated_at=datetime('now')`),
};

// ──────────────────────────────────────────
// OAuth 绑定
// ──────────────────────────────────────────
const oauthStmts = {
  findByProvider: db.prepare('SELECT u.* FROM users u JOIN user_oauth o ON u.id=o.user_id WHERE o.provider=? AND o.open_id=?'),
  findByUser:     db.prepare('SELECT * FROM user_oauth WHERE user_id=?'),
  bind:   db.prepare('INSERT OR REPLACE INTO user_oauth (id,user_id,provider,open_id,union_id) VALUES (?,?,?,?,?)'),
  unbind: db.prepare('DELETE FROM user_oauth WHERE user_id=? AND provider=?'),
};

// ──────────────────────────────────────────
// 三方登录「多主体」实例（额外主体；默认主体仍走环境变量）
// ──────────────────────────────────────────
const oauthProviderStmts = {
  all:          db.prepare('SELECT * FROM oauth_providers ORDER BY platform, sort_weight, created_at'),
  byPlatform:   db.prepare('SELECT * FROM oauth_providers WHERE platform=? ORDER BY sort_weight, created_at'),
  // 登录页可用凭证：凭证启用 且 所属主体启用
  // 文件夹凭证（v3.5.47）没有主体，只要凭证启用且文件夹还在
  enabledByPlatform: db.prepare(`SELECT p.*, f.name AS folder_name FROM oauth_providers p
    LEFT JOIN oauth_subjects s ON p.subject_id=s.id
    LEFT JOIN org_folders f ON p.folder_id=f.id
    WHERE p.platform=? AND p.enabled=1 AND COALESCE(s.enabled,1)=1
      AND (p.folder_id IS NULL OR p.folder_id='' OR f.id IS NOT NULL)
    ORDER BY p.sort_weight, p.created_at`),
  bySubject:    db.prepare('SELECT * FROM oauth_providers WHERE subject_id=? ORDER BY platform, sort_weight, created_at'),
  get:          db.prepare('SELECT * FROM oauth_providers WHERE id=?'),
  insert:       db.prepare('INSERT INTO oauth_providers (id,subject_id,platform,label,config,enabled,sort_weight) VALUES (?,?,?,?,?,?,?)'),
  update:       db.prepare('UPDATE oauth_providers SET label=?, config=?, enabled=?, sort_weight=? WHERE id=?'),
  setSubject:   db.prepare('UPDATE oauth_providers SET subject_id=? WHERE id=?'),
  remove:       db.prepare('DELETE FROM oauth_providers WHERE id=?'),
  removeBySubject: db.prepare('DELETE FROM oauth_providers WHERE subject_id=?'),
  byFolder:     db.prepare('SELECT * FROM oauth_providers WHERE folder_id=? ORDER BY platform, sort_weight, created_at'),
  insertFolder: db.prepare('INSERT INTO oauth_providers (id,subject_id,folder_id,platform,label,config,enabled,sort_weight) VALUES (?,NULL,?,?,?,?,?,?)'),
  moveToFolder: db.prepare('UPDATE oauth_providers SET folder_id=?, subject_id=NULL WHERE id=?'),
  // v3.5.51：文件夹凭证由哪些组织使用
  orgsUsing:    db.prepare('SELECT subject_id FROM folder_cred_orgs WHERE provider_id=?'),
  usedBy:       db.prepare(`SELECT p.* FROM folder_cred_orgs u JOIN oauth_providers p ON p.id=u.provider_id WHERE u.subject_id=? ORDER BY p.platform, p.sort_weight, p.created_at`),
  setUse:       db.prepare('INSERT OR IGNORE INTO folder_cred_orgs (provider_id, subject_id) VALUES (?,?)'),
  unsetUse:     db.prepare('DELETE FROM folder_cred_orgs WHERE provider_id=? AND subject_id=?'),
  clearUsesOf:  db.prepare('DELETE FROM folder_cred_orgs WHERE provider_id=?'),
  clearUsesBy:  db.prepare('DELETE FROM folder_cred_orgs WHERE subject_id=?'),
};

// 「主体」（组织）CRUD + 同人合并查询
const oauthSubjectStmts = {
  all:    db.prepare('SELECT * FROM oauth_subjects ORDER BY sort_weight, created_at'),
  get:    db.prepare('SELECT * FROM oauth_subjects WHERE id=?'),
  insert: db.prepare('INSERT INTO oauth_subjects (id,name,enabled,sort_weight) VALUES (?,?,?,?)'),
  update: db.prepare('UPDATE oauth_subjects SET name=?, enabled=?, sort_weight=? WHERE id=?'),
  setPolicy: db.prepare('UPDATE oauth_subjects SET require_2fa=?, ip_allow=?, login_start=?, login_end=? WHERE id=?'),
  remove: db.prepare('DELETE FROM oauth_subjects WHERE id=?'),
  setUidRule: db.prepare('UPDATE oauth_subjects SET uid_prefix=?, uid_len=? WHERE id=?'),
  bumpUidSeq: db.prepare('UPDATE oauth_subjects SET uid_seq=uid_seq+1 WHERE id=?'),
  setMsgConfig: db.prepare('UPDATE oauth_subjects SET msg_config=? WHERE id=?'),
  setKycConfig: db.prepare('UPDATE oauth_subjects SET kyc_config=? WHERE id=?'),
  setFeatureConfig: db.prepare('UPDATE oauth_subjects SET feature_config=? WHERE id=?'),   // v3.5.89
  setDirectLogin: db.prepare('UPDATE oauth_subjects SET allow_direct_login=? WHERE id=?'),
  setMembersOpen: db.prepare('UPDATE oauth_subjects SET members_open=? WHERE id=?'),
  setIndependentSecurity: db.prepare('UPDATE oauth_subjects SET independent_security=? WHERE id=?'),
  setOrgControls: db.prepare('UPDATE oauth_subjects SET require_org_password=?, deny_code_login=? WHERE id=?'),

  setDirectListed: db.prepare('UPDATE oauth_subjects SET direct_listed=? WHERE id=?'),
  setOrgCode: db.prepare('UPDATE oauth_subjects SET org_code=? WHERE id=?'),
  setContactLimits: db.prepare('UPDATE oauth_subjects SET max_phones=?, max_emails=? WHERE id=?'),
  setPrintDailyPages: db.prepare('UPDATE oauth_subjects SET print_daily_pages=? WHERE id=?'),   // v3.5.98 组织每日打印页数上限
  setPrintWindows: db.prepare('UPDATE oauth_subjects SET print_windows=? WHERE id=?'),          // v3.5.100 组织允许打印时段
  setSmsChannels: db.prepare('UPDATE oauth_subjects SET sms_channels=? WHERE id=?'),   // v3.5.71 组织覆盖某区号短信凭证
  setDomain: db.prepare('UPDATE oauth_subjects SET domain=? WHERE id=?'),             // v3.5.77 组织独立站点域名
  byOrgCode: db.prepare('SELECT * FROM oauth_subjects WHERE org_code=?'),
  byDomain: db.prepare('SELECT * FROM oauth_subjects WHERE domain=?'),               // v3.5.77 按独立域名找组织
  // 组织管理员（v3.5.8，套用分组管理员的概念）
  admins:       db.prepare('SELECT user_id FROM oauth_subject_admins WHERE subject_id=?'),
  isAdmin:      db.prepare('SELECT 1 FROM oauth_subject_admins WHERE subject_id=? AND user_id=?'),
  clearAdmins:  db.prepare('DELETE FROM oauth_subject_admins WHERE subject_id=?'),
  addAdmin:     db.prepare('INSERT OR IGNORE INTO oauth_subject_admins (subject_id,user_id) VALUES (?,?)'),
  removeAdminEverywhere: db.prepare('DELETE FROM oauth_subject_admins WHERE user_id=?'),
  // 我管理的组织（真实用户视角）
  managedBy:    db.prepare(`SELECT s.* FROM oauth_subjects s JOIN oauth_subject_admins sa ON sa.subject_id=s.id
    WHERE sa.user_id=? ORDER BY s.sort_weight, s.created_at`),
};

// 组织成员（org=主体）
const orgMemberStmts = {
  listBySubject: db.prepare(`SELECT m.subject_id, m.user_id, m.org_uid, m.source, m.created_at, m.dept_id, m.pending,
      d.name AS dept_name,
      (m.password_hash IS NOT NULL) AS has_pw,
      u.name, u.email, u.uid_seq, u.uid_code, u.status, u.role
    FROM org_members m JOIN users u ON m.user_id=u.id
    LEFT JOIN org_departments d ON d.id=m.dept_id
    WHERE m.subject_id=? AND u.is_public=0 ORDER BY m.created_at`),
  pendingMembers: db.prepare(`SELECT m.subject_id, m.user_id, m.org_uid, m.source, m.created_at, m.dept_id,
      d.name AS dept_name, u.name, u.email, u.uid_seq, u.uid_code
    FROM org_members m JOIN users u ON m.user_id=u.id
    LEFT JOIN org_departments d ON d.id=m.dept_id
    WHERE m.subject_id=? AND m.pending=1 AND u.is_public=0 ORDER BY m.created_at`),
  get:        db.prepare('SELECT * FROM org_members WHERE subject_id=? AND user_id=?'),
  add:        db.prepare('INSERT OR IGNORE INTO org_members (subject_id,user_id,org_uid,source) VALUES (?,?,?,?)'),
  remove:     db.prepare('DELETE FROM org_members WHERE subject_id=? AND user_id=?'),
  removeBySubject: db.prepare('DELETE FROM org_members WHERE subject_id=?'),
  removeUser: db.prepare('DELETE FROM org_members WHERE user_id=?'),
  setOrgUid:  db.prepare('UPDATE org_members SET org_uid=? WHERE subject_id=? AND user_id=?'),
  setPassword: db.prepare('UPDATE org_members SET password_hash=? WHERE subject_id=? AND user_id=?'),  // v3.5.20 组织自有密码
  setDeptId:  db.prepare('UPDATE org_members SET dept_id=? WHERE subject_id=? AND user_id=?'),           // v3.5.68 成员归属部门
  setPending: db.prepare('UPDATE org_members SET pending=? WHERE subject_id=? AND user_id=?'),             // v3.5.75 待分配标记
  deptOfUser: db.prepare('SELECT dept_id FROM org_members WHERE user_id=? AND dept_id IS NOT NULL'),      // 门禁 dept 判定用
  countBySubject: db.prepare('SELECT COUNT(*) n FROM org_members m JOIN users u ON m.user_id=u.id WHERE m.subject_id=? AND u.is_public=0'),
  orgUidTaken: db.prepare('SELECT 1 FROM org_members WHERE subject_id=? AND org_uid=? AND user_id<>?'),
  // 某用户所属的（启用中的）组织 + 其组织内 uid
  ofUser: db.prepare(`SELECT s.id, s.name, m.org_uid FROM org_members m
    JOIN oauth_subjects s ON m.subject_id=s.id
    WHERE m.user_id=? AND s.enabled=1 ORDER BY s.sort_weight, s.created_at`),
  subjectIdsOfUser: db.prepare('SELECT subject_id FROM org_members WHERE user_id=?'),
  // 可复用成员池（v3.5.18）：其他「成员开放」且启用的组织里的成员，排除本组织已有成员与公共账号。
  // 按自然人去重，附带来源组织名（逗号拼接）。上限 200，再在 api 层按关键词过滤。
  shareableFor: db.prepare(`SELECT u.id, u.name, u.email, u.phone, u.uid_seq, u.uid_code,
      GROUP_CONCAT(DISTINCT s.name) AS from_orgs
    FROM org_members m
    JOIN oauth_subjects s ON m.subject_id=s.id
    JOIN users u ON m.user_id=u.id
    WHERE s.members_open=1 AND s.enabled=1 AND s.id<>? AND u.is_public=0
      AND u.id NOT IN (SELECT user_id FROM org_members WHERE subject_id=?)
    GROUP BY u.id ORDER BY u.name LIMIT 200`),
};

// 应用对某用户是否可见/可登：全局应用(无 app_orgs 行)对所有人可见；受限应用仅其开放组织的成员可见
function appVisibleToUser(appId, userId) {
  if (!appOrgStmts.isRestricted.get(appId)) return true;      // 全局（通用）应用
  return !!appOrgStmts.openToAnyOfUser.get(appId, userId);    // 受限：需为某开放组织的成员
}

// 会话感知的可见性（v3.5.26）：org-scoped 会话（独立安全组织登录）只能用「全局应用 + 该组织开放的应用」，
// 且须仍是该组织成员；普通会话同 appVisibleToUser。scopedOrg = token 里的 org（仅 org_scoped 时传）。
function appVisibleInSession(appId, userId, scopedOrg) {
  if (!scopedOrg) return appVisibleToUser(appId, userId);
  if (!appOrgStmts.isRestricted.get(appId)) return true;
  return !!appOrgStmts.openToSubject.get(appId, scopedOrg) && !!orgMemberStmts.get.get(scopedOrg, userId);
}

// 应用图片图标 + 用户应用文件夹（v3.5.28）
const appIconStmts = {
  get:    db.prepare('SELECT mime, data, updated_at FROM app_icons WHERE app_id=?'),
  upsert: db.prepare(`INSERT INTO app_icons (app_id,mime,data,updated_at) VALUES (?,?,?,datetime('now'))
                      ON CONFLICT(app_id) DO UPDATE SET mime=excluded.mime, data=excluded.data, updated_at=excluded.updated_at`),
  remove: db.prepare('DELETE FROM app_icons WHERE app_id=?'),
  setUrl: db.prepare('UPDATE apps SET icon_url=? WHERE id=?'),
};
const appFolderStmts = {
  list:      db.prepare('SELECT id, name, sort_weight FROM app_folders WHERE user_id=? ORDER BY sort_weight DESC, created_at'),
  get:       db.prepare('SELECT * FROM app_folders WHERE id=? AND user_id=?'),
  insert:    db.prepare('INSERT INTO app_folders (id,user_id,name,sort_weight) VALUES (?,?,?,?)'),
  rename:    db.prepare('UPDATE app_folders SET name=? WHERE id=? AND user_id=?'),
  remove:    db.prepare('DELETE FROM app_folders WHERE id=? AND user_id=?'),
  items:     db.prepare('SELECT app_id, folder_id FROM app_folder_items WHERE user_id=?'),
  clearFolder: db.prepare('DELETE FROM app_folder_items WHERE folder_id=? AND user_id=?'),
  assign:    db.prepare(`INSERT INTO app_folder_items (user_id,app_id,folder_id) VALUES (?,?,?)
                         ON CONFLICT(user_id,app_id) DO UPDATE SET folder_id=excluded.folder_id`),
  unassign:  db.prepare('DELETE FROM app_folder_items WHERE user_id=? AND app_id=?'),
  removeApp: db.prepare('DELETE FROM app_folder_items WHERE app_id=?'),
};

// 应用↔组织开放关系（app_orgs 无行 = 全局应用）
const appOrgStmts = {
  forApp:     db.prepare('SELECT subject_id FROM app_orgs WHERE app_id=?'),
  clearApp:   db.prepare('DELETE FROM app_orgs WHERE app_id=?'),
  add:        db.prepare('INSERT OR IGNORE INTO app_orgs (app_id,subject_id) VALUES (?,?)'),
  removeBySubject: db.prepare('DELETE FROM app_orgs WHERE subject_id=?'),
  isRestricted: db.prepare('SELECT 1 FROM app_orgs WHERE app_id=? LIMIT 1'),
  openToSubject: db.prepare('SELECT 1 FROM app_orgs WHERE app_id=? AND subject_id=? LIMIT 1'),
  removeOne:  db.prepare('DELETE FROM app_orgs WHERE app_id=? AND subject_id=?'),
  countBySubject: db.prepare('SELECT COUNT(*) n FROM app_orgs WHERE subject_id=?'),
  openToAnyOfUser: db.prepare(`SELECT 1 FROM app_orgs ao
    JOIN org_members m ON ao.subject_id=m.subject_id
    WHERE ao.app_id=? AND m.user_id=? LIMIT 1`),
};

// ──────────────────────────────────────────
// 备忘录
// ──────────────────────────────────────────
const memoStmts = {
  get:        db.prepare('SELECT * FROM memos WHERE id=?'),
  byOwner:    db.prepare('SELECT * FROM memos WHERE owner_id=? ORDER BY updated_at DESC, created_at DESC LIMIT 500'),
  all:        db.prepare(`SELECT m.*, u.name AS owner_name, u.uid_seq AS owner_uid_seq
                          FROM memos m LEFT JOIN users u ON m.owner_id=u.id
                          ORDER BY m.updated_at DESC LIMIT 500`),
  insert:     db.prepare('INSERT INTO memos (id,owner_id,title,body,tags) VALUES (?,?,?,?,?)'),
  update:     db.prepare("UPDATE memos SET title=?, body=?, tags=?, updated_at=datetime('now') WHERE id=?"),
  setOwner:   db.prepare("UPDATE memos SET owner_id=?, updated_at=datetime('now') WHERE id=?"),
  remove:     db.prepare('DELETE FROM memos WHERE id=?'),
  removeByOwner: db.prepare('DELETE FROM memos WHERE owner_id=?'),
};
const memoAttStmts = {
  byMemo:  db.prepare('SELECT id,memo_id,kind,filename,mime,size,url,created_at FROM memo_attachments WHERE memo_id=? ORDER BY created_at'),
  get:     db.prepare('SELECT * FROM memo_attachments WHERE id=? AND memo_id=?'),
  insert:  db.prepare('INSERT INTO memo_attachments (id,memo_id,kind,filename,mime,size,url,data) VALUES (?,?,?,?,?,?,?,?)'),
  remove:  db.prepare('DELETE FROM memo_attachments WHERE id=? AND memo_id=?'),
  removeByMemo: db.prepare('DELETE FROM memo_attachments WHERE memo_id=?'),
  countByMemo: db.prepare('SELECT COUNT(*) n FROM memo_attachments WHERE memo_id=?'),
};

// ──────────────────────────────────────────
// 门禁（v3.5.0）
// ──────────────────────────────────────────
const accessStmts = {
  // 门 / 通道
  allDoors:     db.prepare('SELECT * FROM access_doors ORDER BY created_at ASC'),
  doorById:     db.prepare('SELECT * FROM access_doors WHERE id=?'),
  enabledDoors: db.prepare("SELECT * FROM access_doors WHERE status='enabled' ORDER BY created_at ASC"),
  insertDoor:   db.prepare('INSERT INTO access_doors (id,name,location,subject_id,status,note,kind) VALUES (@id,@name,@location,@subject_id,@status,@note,@kind)'),
  updateDoor:   db.prepare("UPDATE access_doors SET name=@name,location=@location,subject_id=@subject_id,status=@status,note=@note,kind=@kind,updated_at=datetime('now') WHERE id=@id"),
  removeDoor:   db.prepare('DELETE FROM access_doors WHERE id=?'),
  setDoorPolicy:db.prepare('UPDATE access_doors SET code_mode=@code_mode, sub_ttl=@sub_ttl, escort_required=@escort_required, blackout=@blackout WHERE id=@id'),
  // 授权规则（deny 优先，故 ORDER BY effect DESC 让 deny 排前）
  rulesByDoor:  db.prepare("SELECT * FROM access_rules WHERE door_id=? ORDER BY effect DESC, created_at ASC"),
  insertRule:   db.prepare('INSERT INTO access_rules (id,door_id,grant_type,grant_value,effect,weekdays,time_start,time_end,valid_from,valid_to,label) VALUES (@id,@door_id,@grant_type,@grant_value,@effect,@weekdays,@time_start,@time_end,@valid_from,@valid_to,@label)'),
  removeRule:   db.prepare('DELETE FROM access_rules WHERE id=? AND door_id=?'),
  removeRulesByDoor: db.prepare('DELETE FROM access_rules WHERE door_id=?'),
  countRulesByDoor:  db.prepare('SELECT COUNT(*) n FROM access_rules WHERE door_id=?'),
  // 通行记录
  insertLog:    db.prepare('INSERT INTO access_logs (id,door_id,door_name,user_id,user_name,uid_seq,method,result,reason,ip) VALUES (@id,@door_id,@door_name,@user_id,@user_name,@uid_seq,@method,@result,@reason,@ip)'),
  logsAll:      db.prepare('SELECT * FROM access_logs ORDER BY created_at DESC LIMIT ?'),
  logsByDoor:   db.prepare('SELECT * FROM access_logs WHERE door_id=? ORDER BY created_at DESC LIMIT ?'),
  logsByUser:   db.prepare('SELECT * FROM access_logs WHERE user_id=? ORDER BY created_at DESC LIMIT ?'),
  // 动态二维码一次性消费
  qrUsed:       db.prepare('SELECT 1 FROM access_qr_used WHERE jti=?'),
  qrUse:        db.prepare('INSERT OR IGNORE INTO access_qr_used (jti,expire_at) VALUES (?,?)'),
  qrClean:      db.prepare('DELETE FROM access_qr_used WHERE expire_at < ?'),
  // 实体卡 / NFC
  cardByNo:     db.prepare('SELECT * FROM access_cards WHERE card_no=?'),
  cardsByUser:  db.prepare('SELECT * FROM access_cards WHERE user_id=? ORDER BY created_at'),
  allCards:     db.prepare(`SELECT c.*, u.name AS user_name, u.uid_seq AS user_uid_seq, u.uid_code AS user_uid_code
                            FROM access_cards c LEFT JOIN users u ON c.user_id=u.id ORDER BY c.created_at DESC`),
  cardsByOrg:   db.prepare(`SELECT c.*, u.name AS user_name, u.uid_seq AS user_uid_seq, u.uid_code AS user_uid_code
                            FROM access_cards c LEFT JOIN users u ON c.user_id=u.id
                            JOIN org_members m ON m.user_id=c.user_id AND m.subject_id=?
                            ORDER BY c.created_at DESC`),
  insertCard:   db.prepare('INSERT INTO access_cards (id,card_no,user_id,label,status) VALUES (@id,@card_no,@user_id,@label,@status)'),
  setCardStatus:db.prepare('UPDATE access_cards SET status=? WHERE id=?'),
  removeCard:   db.prepare('DELETE FROM access_cards WHERE id=?'),
  // 人脸录入
  faceGet:      db.prepare('SELECT * FROM access_faces WHERE user_id=?'),
  faceMeta:     db.prepare('SELECT user_id,mime,size,status,updated_at FROM access_faces WHERE user_id=?'),
  faceUpsert:   db.prepare(`INSERT INTO access_faces (user_id,mime,size,status,data,updated_at)
                            VALUES (@user_id,@mime,@size,'active',@data,datetime('now'))
                            ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime,size=excluded.size,status='active',data=excluded.data,updated_at=datetime('now')`),
  faceSetStatus:db.prepare('UPDATE access_faces SET status=?, updated_at=datetime(\'now\') WHERE user_id=?'),
  faceDelete:   db.prepare('DELETE FROM access_faces WHERE user_id=?'),
  // 管理端列表（不带 BLOB）
  facesAll:     db.prepare(`SELECT f.user_id, f.mime, f.size, f.status, f.updated_at,
                              u.name AS user_name, u.uid_seq AS user_uid_seq, u.uid_code AS user_uid_code
                            FROM access_faces f LEFT JOIN users u ON f.user_id=u.id ORDER BY f.updated_at DESC`),
  facesByOrg:   db.prepare(`SELECT f.user_id, f.mime, f.size, f.status, f.updated_at,
                              u.name AS user_name, u.uid_seq AS user_uid_seq, u.uid_code AS user_uid_code
                            FROM access_faces f LEFT JOIN users u ON f.user_id=u.id
                            JOIN org_members m ON m.user_id=f.user_id AND m.subject_id=?
                            ORDER BY f.updated_at DESC`),
  // 设备同步用（仅 active，带用户标识，不带 BLOB——图片走单独接口拉）
  facesActive:  db.prepare(`SELECT f.user_id, f.updated_at, u.uid_seq AS user_uid_seq, u.uid_code AS user_uid_code, u.name AS user_name
                            FROM access_faces f JOIN users u ON f.user_id=u.id WHERE f.status='active' ORDER BY f.updated_at`),
  // 访客通行码
  passByCode:   db.prepare('SELECT * FROM visitor_passes WHERE code=?'),
  passById:     db.prepare('SELECT * FROM visitor_passes WHERE id=?'),
  passAll:      db.prepare('SELECT * FROM visitor_passes ORDER BY created_at DESC LIMIT 500'),
  passByIssuer: db.prepare('SELECT * FROM visitor_passes WHERE issued_by=? ORDER BY created_at DESC LIMIT 500'),
  insertPass:   db.prepare(`INSERT INTO visitor_passes (id,code,visitor_name,visitor_phone,door_ids,issued_by,issued_by_name,valid_from,valid_to,max_uses,note)
                            VALUES (@id,@code,@visitor_name,@visitor_phone,@door_ids,@issued_by,@issued_by_name,@valid_from,@valid_to,@max_uses,@note)`),
  revokePass:   db.prepare("UPDATE visitor_passes SET status='revoked' WHERE id=?"),
  bumpPassUse:  db.prepare('UPDATE visitor_passes SET used_count=used_count+1 WHERE id=?'),
  setPassExtra: db.prepare('UPDATE visitor_passes SET escort_user_id=?, blackout=? WHERE id=?'),
  // 待陪同（v3.5.29）
  escortInsert: db.prepare('INSERT INTO access_escort_pending (id,door_id,pass_id,escort_user_id,visitor_name,expire_at) VALUES (@id,@door_id,@pass_id,@escort_user_id,@visitor_name,@expire_at)'),
  escortFor:    db.prepare('SELECT * FROM access_escort_pending WHERE door_id=? AND escort_user_id=? AND expire_at>=?'),
  escortDel:    db.prepare('DELETE FROM access_escort_pending WHERE id=?'),
  escortDelPass:db.prepare('DELETE FROM access_escort_pending WHERE pass_id=? AND door_id=?'),
  escortClean:  db.prepare('DELETE FROM access_escort_pending WHERE expire_at < ?'),
  // 跨系统联邦伙伴
  fedByCode:    db.prepare('SELECT * FROM federation_peers WHERE peer_code=?'),
  fedById:      db.prepare('SELECT * FROM federation_peers WHERE id=?'),
  fedAll:       db.prepare('SELECT * FROM federation_peers ORDER BY created_at DESC'),
  insertFed:    db.prepare(`INSERT INTO federation_peers (id,name,peer_code,secret,base_url,door_ids,app_ids,valid_until,status,note)
                            VALUES (@id,@name,@peer_code,@secret,@base_url,@door_ids,@app_ids,@valid_until,'active',@note)`),
  updateFed:    db.prepare(`UPDATE federation_peers SET name=@name,base_url=@base_url,door_ids=@door_ids,app_ids=@app_ids,valid_until=@valid_until,status=@status,note=@note WHERE id=@id`),
  removeFed:    db.prepare('DELETE FROM federation_peers WHERE id=?'),
  // 跨域应用登录：联邦 OIDC 授权码 / 令牌（不绑 users）
  fedCodeInsert: db.prepare(`INSERT INTO fed_oidc_codes (code,app_id,peer_id,claims,redirect_uri,scope,nonce,code_challenge,challenge_method,expires_at)
                             VALUES (@code,@app_id,@peer_id,@claims,@redirect_uri,@scope,@nonce,@code_challenge,@challenge_method,@expires_at)`),
  fedCodeGet:    db.prepare('SELECT * FROM fed_oidc_codes WHERE code=?'),
  fedCodeUse:    db.prepare('UPDATE fed_oidc_codes SET used=1 WHERE code=?'),
  fedTokenInsert:db.prepare('INSERT INTO fed_oidc_tokens (token_hash,app_id,claims,scope,expires_at) VALUES (?,?,?,?,?)'),
  fedTokenGet:   db.prepare('SELECT * FROM fed_oidc_tokens WHERE token_hash=?'),
  fedTokenClean: db.prepare('DELETE FROM fed_oidc_tokens WHERE expires_at < ?'),
  // B 侧：伙伴开放给我们的应用
  fedAppInsert:  db.prepare('INSERT INTO fed_apps (id,peer_id,a_base_url,app_client_id,app_name,callback_url,scope) VALUES (@id,@peer_id,@a_base_url,@app_client_id,@app_name,@callback_url,@scope)'),
  fedAppById:    db.prepare('SELECT * FROM fed_apps WHERE id=?'),
  fedAppsAll:    db.prepare(`SELECT fa.*, p.name AS peer_name FROM fed_apps fa LEFT JOIN federation_peers p ON fa.peer_id=p.id ORDER BY fa.created_at DESC`),
  fedAppRemove:  db.prepare('DELETE FROM fed_apps WHERE id=?'),
};

// ──────────────────────────────────────────
// OTP
// ──────────────────────────────────────────
const otpStmts = {
  get:    db.prepare('SELECT * FROM otp_store WHERE key_name=?'),
  set:    db.prepare('INSERT OR REPLACE INTO otp_store (key_name,code,expire_at,attempts) VALUES (?,?,?,0)'),
  incAtt: db.prepare('UPDATE otp_store SET attempts=attempts+1 WHERE key_name=?'),
  del:    db.prepare('DELETE FROM otp_store WHERE key_name=?'),
  clean:  db.prepare('DELETE FROM otp_store WHERE expire_at < ?'),
};

// ──────────────────────────────────────────
// OAuth State
// ──────────────────────────────────────────
const stateStmts = {
  get:   db.prepare('SELECT * FROM oauth_states WHERE state=?'),
  set:   db.prepare('INSERT OR REPLACE INTO oauth_states (state,provider,expire_at) VALUES (?,?,?)'),
  del:   db.prepare('DELETE FROM oauth_states WHERE state=?'),
  clean: db.prepare('DELETE FROM oauth_states WHERE expire_at < ?'),
};

// ──────────────────────────────────────────
// 登录日志
// ──────────────────────────────────────────
const logStmts = {
  insert: db.prepare(`INSERT INTO login_logs (id,user_id,user_name,uid_seq,method,app_name,ip,user_agent,status,fail_reason)
    VALUES (@id,@user_id,@user_name,@uid_seq,@method,@app_name,@ip,@user_agent,@status,@fail_reason)`),
  findByUser:  db.prepare('SELECT * FROM login_logs WHERE user_id=? ORDER BY created_at DESC LIMIT ?'),
  findAll:     db.prepare('SELECT * FROM login_logs ORDER BY created_at DESC LIMIT 200'),
  findRecent:  db.prepare("SELECT * FROM login_logs WHERE date(created_at) >= date('now',?) ORDER BY created_at DESC"),
  // 用户自己在指定天数窗口内的登录记录（用户端展示 + 导出）
  findByUserRecent: db.prepare("SELECT * FROM login_logs WHERE user_id=? AND date(created_at) >= date('now',?) ORDER BY created_at DESC LIMIT 2000"),
};

// ──────────────────────────────────────────
// 应用
// ──────────────────────────────────────────
const appStmts = {
  findAll:     db.prepare('SELECT * FROM apps ORDER BY created_at ASC'),
  findById:    db.prepare('SELECT * FROM apps WHERE id=?'),
  findEnabled: db.prepare("SELECT * FROM apps WHERE status='enabled' AND visible=1 ORDER BY created_at ASC"),
  insert: db.prepare(`INSERT INTO apps (id,name,icon,icon_bg,description,client_id,client_secret,callback_url,launch_url,required_scopes,status,visible)
    VALUES (@id,@name,@icon,@icon_bg,@description,@client_id,@client_secret,@callback_url,@launch_url,@required_scopes,@status,@visible)`),
  update: db.prepare(`UPDATE apps SET name=@name,icon=@icon,icon_bg=@icon_bg,description=@description,
    callback_url=@callback_url,launch_url=@launch_url,required_scopes=@required_scopes,status=@status,visible=@visible,updated_at=datetime('now') WHERE id=@id`),
  approve: db.prepare("UPDATE apps SET status='enabled',visible=1,updated_at=datetime('now') WHERE id=?"),
  isAuthed:    db.prepare('SELECT 1 FROM user_app_auth WHERE user_id=? AND app_id=?'),
  authUser:    db.prepare('INSERT OR IGNORE INTO user_app_auth (user_id,app_id) VALUES (?,?)'),
  revokeAuth:  db.prepare('DELETE FROM user_app_auth WHERE user_id=? AND app_id=?'),
  getUserApps: db.prepare(`SELECT a.*, ua.scope AS granted_scope, ua.authed_at
    FROM apps a JOIN user_app_auth ua ON a.id=ua.app_id WHERE ua.user_id=?`),
  incAuthUsers: db.prepare('UPDATE apps SET auth_users=auth_users+1 WHERE id=?'),
  decAuthUsers: db.prepare('UPDATE apps SET auth_users=MAX(0,auth_users-1) WHERE id=?'),
};

// ──────────────────────────────────────────
// OIDC Provider（本系统作为身份提供方）
// ──────────────────────────────────────────
const idpStmts = {
  findAppByClientId: db.prepare('SELECT * FROM apps WHERE client_id=?'),
  grantedScope:      db.prepare('SELECT scope FROM user_app_auth WHERE user_id=? AND app_id=?'),
  upsertGrant:       db.prepare(`INSERT INTO user_app_auth (user_id,app_id,scope) VALUES (?,?,?)
    ON CONFLICT(user_id,app_id) DO UPDATE SET scope=excluded.scope`),

  insertCode: db.prepare(`INSERT INTO oauth_auth_codes
    (code,app_id,user_id,redirect_uri,scope,nonce,code_challenge,challenge_method,expires_at)
    VALUES (@code,@app_id,@user_id,@redirect_uri,@scope,@nonce,@code_challenge,@challenge_method,@expires_at)`),
  findCode:   db.prepare('SELECT * FROM oauth_auth_codes WHERE code=?'),
  useCode:    db.prepare('UPDATE oauth_auth_codes SET used=1 WHERE code=?'),
  // 同一应用+用户的其余未用码一并作废（防止授权码囤积）
  killCodes:  db.prepare('UPDATE oauth_auth_codes SET used=1 WHERE app_id=? AND user_id=? AND used=0'),
  cleanCodes: db.prepare('DELETE FROM oauth_auth_codes WHERE expires_at < ?'),

  insertToken: db.prepare(`INSERT INTO oauth_access_tokens (token_hash,app_id,user_id,scope,expires_at)
    VALUES (?,?,?,?,?)`),
  findToken:   db.prepare('SELECT * FROM oauth_access_tokens WHERE token_hash=?'),
  cleanTokens: db.prepare('DELETE FROM oauth_access_tokens WHERE expires_at < ?'),
  // 用户撤销授权时，连带吊销该应用已发出的令牌
  killTokens:  db.prepare('DELETE FROM oauth_access_tokens WHERE app_id=? AND user_id=?'),
};

// ──────────────────────────────────────────
// 登录跳转策略（v3.5.142）
// ──────────────────────────────────────────
const redirectPolicyStmts = {
  all:        db.prepare('SELECT * FROM redirect_policies ORDER BY priority ASC, created_at ASC'),
  enabledAll: db.prepare('SELECT * FROM redirect_policies WHERE enabled=1 ORDER BY priority ASC, created_at ASC'),
  get:        db.prepare('SELECT * FROM redirect_policies WHERE id=?'),
  insert:     db.prepare(`INSERT INTO redirect_policies
    (id,name,enabled,priority,match_app,match_subject,match_scenario,match_auth,mode,countdown,reauth_methods,note)
    VALUES (@id,@name,@enabled,@priority,@match_app,@match_subject,@match_scenario,@match_auth,@mode,@countdown,@reauth_methods,@note)`),
  update:     db.prepare(`UPDATE redirect_policies SET
    name=@name, enabled=@enabled, priority=@priority, match_app=@match_app, match_subject=@match_subject,
    match_scenario=@match_scenario, match_auth=@match_auth, mode=@mode, countdown=@countdown,
    reauth_methods=@reauth_methods, note=@note WHERE id=@id`),
  setEnabled: db.prepare('UPDATE redirect_policies SET enabled=? WHERE id=?'),
  remove:     db.prepare('DELETE FROM redirect_policies WHERE id=?'),
};

// ──────────────────────────────────────────
// API Keys
// ──────────────────────────────────────────
const apiKeyStmts = {
  findAll:    db.prepare('SELECT * FROM api_keys ORDER BY created_at DESC'),
  findByHash: db.prepare('SELECT * FROM api_keys WHERE token_hash=? AND status=?'),
  insert: db.prepare(`INSERT INTO api_keys (id,name,token_hash,token_prefix,scopes,status,created_by)
    VALUES (@id,@name,@token_hash,@token_prefix,@scopes,@status,@created_by)`),
  revoke: db.prepare("UPDATE api_keys SET status='revoked' WHERE id=?"),
  touch:  db.prepare("UPDATE api_keys SET last_used_at=datetime('now') WHERE id=?"),
  byId:   db.prepare('SELECT * FROM api_keys WHERE id=?'),   // 签名调用按公开 key id 查（v3.5.144）
};

// 签名调用 nonce（防重放，v3.5.144）
const apiKeySigNonceStmts = {
  seen:  db.prepare('INSERT OR IGNORE INTO apikey_sig_nonces (nonce, expire_at) VALUES (?, ?)'),  // changes=0 即已用过
  purge: db.prepare('DELETE FROM apikey_sig_nonces WHERE expire_at < ?'),
};

// SCIM 连接器令牌（v3.5.145）
const scimTokenStmts = {
  all:    db.prepare('SELECT id,name,token_prefix,status,created_by,created_at,last_used_at FROM scim_tokens ORDER BY created_at DESC'),
  byHash: db.prepare("SELECT * FROM scim_tokens WHERE token_hash=? AND status='active'"),
  get:    db.prepare('SELECT * FROM scim_tokens WHERE id=?'),
  insert: db.prepare('INSERT INTO scim_tokens (id,name,token_hash,token_prefix,status,created_by) VALUES (?,?,?,?,?,?)'),
  revoke: db.prepare("UPDATE scim_tokens SET status='revoked' WHERE id=?"),
  touch:  db.prepare("UPDATE scim_tokens SET last_used_at=datetime('now') WHERE id=?"),
};

// ──────────────────────────────────────────
// 环境变量配置
// ──────────────────────────────────────────
const envStmts = {
  get:    db.prepare('SELECT value FROM env_config WHERE key_name=?'),
  getAll: db.prepare('SELECT key_name, value FROM env_config'),
  set:    db.prepare('INSERT OR REPLACE INTO env_config (key_name,value,updated_at) VALUES (?,?,datetime(\'now\'))'),
};

// v3.5.139：恢复（导入全站数据）后，把【导入库】的 env_config 重新注入 process.env。
// 为什么必须在这里再注入一次：index.js 的 loadEnvFromDb 在本文件 applyPendingRestore 换库【之前】就跑完了，
// 它读到的是旧库 / 全新库的 env_config —— 导入库里的企业微信企业 ID、消息分发密钥、各三方 / 实名密钥
// 根本没进 process.env，于是「导入后企业微信登录说企业 ID 丢了、发短信走回只打印不发」的分支，要再重启一次才好。
// 规则（与 loadEnvFromDb「平台变量优先」一致）：
//   · 只在本次真的换过库时执行；
//   · 导入值覆盖「上一份库带进 process.env 的值」，但【绝不覆盖真·平台 / 容器环境变量】(__ssoPlatformEnvKeys)；
//   · 上一份库带进来、而导入库里没有的键，则从 process.env 删掉（恢复 = 以这份备份为准）。
// 7 个「恢复后配置复核」白名单键由紧随其后的 applyPostRestoreEnv 做最终覆盖，故那里优先级更高。
(function reseedEnvAfterRestore() {
  if (!_restoreApplied) return;
  const platform = global.__ssoPlatformEnvKeys || new Set();   // 真·平台 / 容器 env（loadEnvFromDb 之前就有的）
  const seeded   = global.__ssoDbSeededKeys   || new Set();     // loadEnvFromDb 从旧库补进 process.env 的键
  let applied = 0;
  try {
    const imported = new Set();
    for (const { key_name, value } of envStmts.getAll.all()) {   // 导入库（已换好、已打开）的全部 env_config
      imported.add(key_name);
      if (platform.has(key_name)) continue;                      // 平台 / 容器变量优先，不覆盖
      const v = value == null ? '' : String(value);
      if (process.env[key_name] !== v) { process.env[key_name] = v; applied++; }
    }
    // 旧库带进来、但导入库里没有的键 → 删掉（它们不是平台变量，是上一份数据带来的）
    for (const k of seeded) {
      if (!imported.has(k) && !platform.has(k) && process.env[k] !== undefined) { delete process.env[k]; applied++; }
    }
    if (applied) console.log(`[RESTORE] 已从导入库重新注入 ${applied} 项环境变量到本进程（无需再次重启）`);
  } catch (e) {
    console.error('[RESTORE] 恢复后环境变量重注入失败：', e.message);
  }
})();

// v3.5.132：恢复后配置复核。安装页「从备份恢复」时可顺手改几项配置，backup.stageRestoreEnv 把它们写进
// <库>.post-restore-env.json（和 pending-restore 一起留在库旁）。换库已在本文件顶部 applyPendingRestore 完成，
// 这里是开库后、env 可用时把那份一次性覆盖写进恢复后的库，再删标记。
// ⚠️ 白名单硬编码在此（与 backup.js 的 RESTORE_ENV_KEYS 同一份）：即便标记被伪造，也只放行这几项，绝不写别的键。
(function applyPostRestoreEnv() {
  const RESTORE_ENV_KEYS = ['BASE_URL', 'SITE_NAME', 'NODE_ENV', 'QWQ_MESSAGE_URL', 'QWQ_MESSAGE_KEY', 'QWQ_MESSAGE_SMS_GROUP', 'QWQ_MESSAGE_EMAIL_GROUP'];
  const marker = DB_FILE + '.post-restore-env.json';
  try {
    if (!fs.existsSync(marker)) return;
    let data = {};
    try { data = JSON.parse(fs.readFileSync(marker, 'utf8')) || {}; } catch (_) { data = {}; }
    let n = 0;
    for (const k of RESTORE_ENV_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
      const v = String(data[k]);
      envStmts.set.run(k, v);
      process.env[k] = v;   // 本进程即时生效（index.js 的 loadEnvFromDb 只填补空缺，不会覆盖）
      n++;
    }
    if (n) console.log(`[RESTORE] 已应用恢复后配置覆盖 ${n} 项`);
  } catch (e) {
    console.error('[RESTORE] 恢复后配置覆盖应用失败：', e.message);
  } finally {
    try { if (fs.existsSync(marker)) fs.unlinkSync(marker); } catch (_) {}
  }
})();

// v3.5.133：首次启动自动生成 JWT_SECRET / SESSION_SECRET（env 与库里都没有时），写进 env_config + process.env。
// 这样全新部署无需预设任何密钥环境变量即可启动（容器化面板直接导入 → 访问 /setup 即可）。
// ⚠️ 只在真正缺失时生成；env 或库里已有则绝不覆盖——防止覆盖平台面板里正确配置的值导致 token 集体失效
//    （与 index.js loadEnvFromDb「只填补空缺」同一原则）。本进程即时生效：env_config 有值但 process.env 没有时也载入。
(function ensureSecrets() {
  const crypto = require('crypto');
  for (const k of ['JWT_SECRET', 'SESSION_SECRET']) {
    if (process.env[k] && String(process.env[k]).trim()) continue;              // env 已有，用它
    let v = ''; try { const r = envStmts.get.get(k); v = r && r.value ? r.value : ''; } catch (_) {}
    if (v && String(v).trim()) { process.env[k] = v; continue; }                // 库里已有，载入本进程
    v = crypto.randomBytes(48).toString('base64url');                           // 都没有，生成强随机并持久化
    try { envStmts.set.run(k, v); } catch (_) {}
    process.env[k] = v;
    console.log(`[SECRET] 已自动生成 ${k}（首次启动，强随机 48 字节）`);
  }
})();

// ──────────────────────────────────────────
// 安装状态检测
// ──────────────────────────────────────────
function isSetupDone() {
  try {
    const row = envStmts.get.get('SETUP_DONE');
    return row?.value === '1';
  } catch (_) { return false; }
}

// ──────────────────────────────────────────
// 积分日志
// ──────────────────────────────────────────
const pointsStmts = {
  insert: db.prepare('INSERT INTO points_log (id,user_id,delta,reason) VALUES (?,?,?,?)'),
  findByUser: db.prepare('SELECT * FROM points_log WHERE user_id=? ORDER BY created_at DESC LIMIT 50'),
};

// ──────────────────────────────────────────
// 导出统一 store
// ──────────────────────────────────────────
// ──────────────────────────────────────────
// 身份核验（v3.5.12）
// ──────────────────────────────────────────
const verifyStmts = {
  // 字段定义
  fieldsAll:     db.prepare('SELECT * FROM verify_fields ORDER BY sort_order, created_at'),
  fieldsEnabled: db.prepare('SELECT * FROM verify_fields WHERE enabled=1 ORDER BY sort_order, created_at'),
  fieldGet:      db.prepare('SELECT * FROM verify_fields WHERE id=?'),
  fieldByKey:    db.prepare('SELECT * FROM verify_fields WHERE field_key=?'),
  insertField:   db.prepare('INSERT INTO verify_fields (id,field_key,label,kind,masked,sort_order,enabled) VALUES (@id,@field_key,@label,@kind,@masked,@sort_order,@enabled)'),
  updateField:   db.prepare('UPDATE verify_fields SET label=@label,kind=@kind,masked=@masked,sort_order=@sort_order,enabled=@enabled WHERE id=@id'),
  removeField:   db.prepare('DELETE FROM verify_fields WHERE id=?'),
  // 用户字段值
  valuesOfUser:  db.prepare('SELECT field_id,value FROM user_verify_values WHERE user_id=?'),
  setValue:      db.prepare(`INSERT INTO user_verify_values (user_id,field_id,value) VALUES (?,?,?)
                             ON CONFLICT(user_id,field_id) DO UPDATE SET value=excluded.value`),
  delValue:      db.prepare('DELETE FROM user_verify_values WHERE user_id=? AND field_id=?'),
  removeValuesByField: db.prepare('DELETE FROM user_verify_values WHERE field_id=?'),
  removeValuesByUser:  db.prepare('DELETE FROM user_verify_values WHERE user_id=?'),
  // 核验员授权
  verifiersAll:  db.prepare(`SELECT v.*, u.name AS user_name, u.uid_seq AS user_uid_seq, u.uid_code AS user_uid_code,
                               s.name AS subject_name
                             FROM access_verifiers v LEFT JOIN users u ON v.user_id=u.id
                             LEFT JOIN oauth_subjects s ON v.subject_id=s.id ORDER BY v.created_at DESC`),
  verifiersOfUser: db.prepare('SELECT * FROM access_verifiers WHERE user_id=?'),
  verifierById:  db.prepare('SELECT * FROM access_verifiers WHERE id=?'),
  insertVerifier:db.prepare('INSERT INTO access_verifiers (id,user_id,subject_id,valid_from,valid_to,note) VALUES (@id,@user_id,@subject_id,@valid_from,@valid_to,@note)'),
  removeVerifier:db.prepare('DELETE FROM access_verifiers WHERE id=?'),
};

// 设备管理（v3.5.21）
const deviceStmts = {
  all: db.prepare(`SELECT d.*, u.name AS owner_name, u.uid_seq AS owner_uid_seq, s.name AS subject_name, dr.name AS door_name
    FROM devices d LEFT JOIN users u ON d.owner_user_id=u.id
    LEFT JOIN oauth_subjects s ON d.subject_id=s.id
    LEFT JOIN access_doors dr ON d.door_id=dr.id ORDER BY d.created_at DESC`),
  bySubjects: db.prepare(`SELECT d.*, u.name AS owner_name, u.uid_seq AS owner_uid_seq, s.name AS subject_name, dr.name AS door_name
    FROM devices d LEFT JOIN users u ON d.owner_user_id=u.id
    LEFT JOIN oauth_subjects s ON d.subject_id=s.id
    LEFT JOIN access_doors dr ON d.door_id=dr.id
    WHERE d.subject_id IN (SELECT value FROM json_each(?)) ORDER BY d.created_at DESC`),
  get: db.prepare('SELECT * FROM devices WHERE id=?'),
  byOwner: db.prepare(`SELECT d.*, s.name AS subject_name FROM devices d
    LEFT JOIN oauth_subjects s ON d.subject_id=s.id
    WHERE d.owner_user_id=? ORDER BY d.created_at DESC`),   // v3.5.85 用户端「我的设备」
  insert: db.prepare(`INSERT INTO devices (id,name,kind,serial,owner_user_id,subject_id,door_id,status,tags,note)
                      VALUES (@id,@name,@kind,@serial,@owner_user_id,@subject_id,@door_id,@status,@tags,@note)`),
  update: db.prepare(`UPDATE devices SET name=@name,kind=@kind,serial=@serial,owner_user_id=@owner_user_id,
                      subject_id=@subject_id,door_id=@door_id,status=@status,tags=@tags,note=@note,
                      updated_at=datetime('now') WHERE id=@id`),
  setStatus: db.prepare("UPDATE devices SET status=?, updated_at=datetime('now') WHERE id=?"),
  touch: db.prepare("UPDATE devices SET last_seen=datetime('now') WHERE id=?"),
  remove: db.prepare('DELETE FROM devices WHERE id=?'),
  // 认领（v3.5.96）
  setClaim:     db.prepare("UPDATE devices SET claim_status=?, updated_at=datetime('now') WHERE id=?"),
  setClaimCode: db.prepare("UPDATE devices SET claim_code=?, claim_status='unclaimed', owner_user_id=NULL, updated_at=datetime('now') WHERE id=?"),
  byClaimCode:  db.prepare("SELECT * FROM devices WHERE claim_code=? AND claim_status='unclaimed'"),
  confirmClaim: db.prepare("UPDATE devices SET claim_status='claimed', updated_at=datetime('now') WHERE id=? AND owner_user_id=? AND claim_status='pending'"),
  claimByCode:  db.prepare("UPDATE devices SET owner_user_id=?, claim_status='claimed', claim_code=NULL, updated_at=datetime('now') WHERE id=? AND claim_status='unclaimed' AND claim_code=?"),
  // MDM（v3.5.82）
  setEnroll:   db.prepare("UPDATE devices SET enroll_status=?, enroll_hash=?, updated_at=datetime('now') WHERE id=?"),
  setEnrollStatus: db.prepare("UPDATE devices SET enroll_status=?, updated_at=datetime('now') WHERE id=?"),
  byEnrollHash: db.prepare('SELECT * FROM devices WHERE enroll_hash=?'),
  checkin:     db.prepare("UPDATE devices SET last_seen=datetime('now'), enroll_status='enrolled', os_version=COALESCE(?,os_version), model=COALESCE(?,model) WHERE id=?"),
  setLock:     db.prepare("UPDATE devices SET lock_state=?, updated_at=datetime('now') WHERE id=?"),
  markPushed:  db.prepare("UPDATE devices SET last_command_at=datetime('now') WHERE id=?"),
  setTransport: db.prepare("UPDATE devices SET transport=?, ext_device_id=?, updated_at=datetime('now') WHERE id=?"),   // v3.5.84
  // Apple MDM（v3.5.88）：check-in TokenUpdate 回填 APNs 凭据 + UDID；check-in Authenticate 置 pending；CheckOut 清
  setAppleTokens: db.prepare("UPDATE devices SET mdm_push_token=?, mdm_push_magic=?, mdm_unlock_token=COALESCE(?,mdm_unlock_token), ext_device_id=COALESCE(?,ext_device_id), enroll_status='enrolled', last_seen=datetime('now'), updated_at=datetime('now') WHERE id=?"),
  clearAppleTokens: db.prepare("UPDATE devices SET mdm_push_token=NULL, mdm_push_magic=NULL, mdm_unlock_token=NULL, enroll_status='unenrolled', updated_at=datetime('now') WHERE id=?"),
};

// MDM：设备命令队列 + 配置描述文件（v3.5.82）
const deviceCmdStmts = {
  insert:   db.prepare('INSERT INTO device_commands (id,device_id,type,payload,status,issued_by) VALUES (?,?,?,?,?,?)'),
  get:      db.prepare('SELECT * FROM device_commands WHERE id=?'),
  byDevice: db.prepare('SELECT * FROM device_commands WHERE device_id=? ORDER BY created_at DESC LIMIT 200'),
  pending:  db.prepare("SELECT * FROM device_commands WHERE device_id=? AND status='pending' ORDER BY created_at"),
  pendingCount: db.prepare("SELECT COUNT(*) n FROM device_commands WHERE device_id=? AND status='pending'"),
  markSent: db.prepare("UPDATE device_commands SET status='sent', sent_at=datetime('now') WHERE id=?"),
  ack:      db.prepare("UPDATE device_commands SET status=?, result=?, acked_at=datetime('now') WHERE id=?"),
  cancel:   db.prepare("UPDATE device_commands SET status='canceled' WHERE id=? AND status='pending'"),
  removeByDevice: db.prepare('DELETE FROM device_commands WHERE device_id=?'),
  lastAckedByType: db.prepare("SELECT result, acked_at FROM device_commands WHERE device_id=? AND type=? AND status='acked' ORDER BY acked_at DESC LIMIT 1"),   // v3.5.86 我的设备·最近定位
};
const mdmProfileStmts = {
  all:    db.prepare('SELECT * FROM mdm_profiles ORDER BY created_at DESC'),
  get:    db.prepare('SELECT * FROM mdm_profiles WHERE id=?'),
  insert: db.prepare('INSERT INTO mdm_profiles (id,name,kind,payload,subject_id,note) VALUES (?,?,?,?,?,?)'),
  update: db.prepare("UPDATE mdm_profiles SET name=?,kind=?,payload=?,subject_id=?,note=?,updated_at=datetime('now') WHERE id=?"),
  remove: db.prepare('DELETE FROM mdm_profiles WHERE id=?'),
};
const deviceProfileStmts = {
  byDevice: db.prepare(`SELECT dp.*, p.name AS profile_name, p.kind AS profile_kind FROM device_profiles dp
                        LEFT JOIN mdm_profiles p ON p.id=dp.profile_id WHERE dp.device_id=? ORDER BY dp.installed_at DESC`),
  put:      db.prepare("INSERT INTO device_profiles (device_id,profile_id,state,installed_at) VALUES (?,?,?,datetime('now')) ON CONFLICT(device_id,profile_id) DO UPDATE SET state=excluded.state, installed_at=datetime('now')"),
  remove:   db.prepare('DELETE FROM device_profiles WHERE device_id=? AND profile_id=?'),
  removeByDevice: db.prepare('DELETE FROM device_profiles WHERE device_id=?'),
  usingProfile: db.prepare('SELECT COUNT(*) n FROM device_profiles WHERE profile_id=?'),
};

// 成员多联系方式（v3.5.63）
const contactStmts = {
  byUser:     db.prepare('SELECT * FROM user_contacts WHERE user_id=? ORDER BY kind, is_primary DESC, created_at'),
  byUserKind: db.prepare('SELECT * FROM user_contacts WHERE user_id=? AND kind=? ORDER BY is_primary DESC, created_at'),
  countKind:  db.prepare('SELECT COUNT(*) n FROM user_contacts WHERE user_id=? AND kind=?'),
  exists:     db.prepare('SELECT 1 FROM user_contacts WHERE user_id=? AND kind=? AND value=?'),
  getOne:     db.prepare('SELECT * FROM user_contacts WHERE id=? AND user_id=?'),
  insert:     db.prepare('INSERT OR IGNORE INTO user_contacts (id,user_id,kind,value,source,is_primary) VALUES (?,?,?,?,?,?)'),
  updateValue:db.prepare('UPDATE user_contacts SET value=? WHERE id=? AND user_id=?'),
  remove:     db.prepare('DELETE FROM user_contacts WHERE id=? AND user_id=?'),
  removeByUser: db.prepare('DELETE FROM user_contacts WHERE user_id=?'),
  clearPrimary: db.prepare('UPDATE user_contacts SET is_primary=0 WHERE user_id=? AND kind=?'),
  setPrimary: db.prepare('UPDATE user_contacts SET is_primary=1 WHERE id=? AND user_id=?'),
};

// 组织树状部门（v3.5.68）：每组织一套，parent_id 自引用；source=manual|wecom|feishu，ext_id 供通讯录同步 upsert
const deptStmts = {
  bySubject: db.prepare('SELECT d.*, (SELECT COUNT(*) FROM org_members m WHERE m.subject_id=d.subject_id AND m.dept_id=d.id AND m.user_id NOT IN (SELECT id FROM users WHERE is_public=1)) AS member_count FROM org_departments d WHERE d.subject_id=? ORDER BY d.sort_order, d.created_at'),
  get:       db.prepare('SELECT * FROM org_departments WHERE id=?'),
  getByExt:  db.prepare('SELECT * FROM org_departments WHERE source_id=? AND ext_id=?'),
  insert:    db.prepare('INSERT INTO org_departments (id,name,subject_id,parent_id,source,ext_id,source_id,sort_order) VALUES (?,?,?,?,?,?,?,?)'),
  update:    db.prepare('UPDATE org_departments SET name=?, parent_id=? WHERE id=?'),
  remove:    db.prepare('DELETE FROM org_departments WHERE id=?'),
  childrenOf: db.prepare('SELECT id FROM org_departments WHERE parent_id=?'),
  clearMemberDeptByDept: db.prepare('UPDATE org_members SET dept_id=NULL WHERE dept_id=?'),
};

// 全局「区号 → 短信通道」（v3.5.71）：country_code 唯一（+86/+1/+852…），config=QWQ Message 凭证 JSON
const smsChannelStmts = {
  all:    db.prepare('SELECT * FROM sms_channels ORDER BY sort_order, created_at'),
  get:    db.prepare('SELECT * FROM sms_channels WHERE id=?'),
  byCc:   db.prepare('SELECT * FROM sms_channels WHERE country_code=?'),
  insert: db.prepare('INSERT INTO sms_channels (id,country_code,label,config,enabled,sort_order) VALUES (?,?,?,?,?,?)'),
  update: db.prepare('UPDATE sms_channels SET country_code=?, label=?, config=?, enabled=?, sort_order=? WHERE id=?'),
  remove: db.prepare('DELETE FROM sms_channels WHERE id=?'),
};

// 域名验证文件（v3.5.40）；expires_at 为 NULL = 永久
const verifyFileStmts = {
  all:    db.prepare('SELECT name, length(content) AS size, expires_at, note, created_by, created_at, updated_at FROM site_verify_files ORDER BY created_at DESC'),
  get:    db.prepare('SELECT * FROM site_verify_files WHERE name=?'),
  active: db.prepare("SELECT * FROM site_verify_files WHERE name=? AND (expires_at IS NULL OR expires_at > datetime('now'))"),
  upsert: db.prepare(`INSERT INTO site_verify_files (name, content, expires_at, note, created_by) VALUES (?,?,?,?,?)
    ON CONFLICT(name) DO UPDATE SET content=excluded.content, expires_at=excluded.expires_at, note=excluded.note, created_by=excluded.created_by, updated_at=datetime('now')`),
  setExpiry: db.prepare("UPDATE site_verify_files SET expires_at=?, updated_at=datetime('now') WHERE name=?"),
  remove: db.prepare('DELETE FROM site_verify_files WHERE name=?'),
  purgeExpired: db.prepare("DELETE FROM site_verify_files WHERE expires_at IS NOT NULL AND expires_at <= datetime('now')"),
};

// 组织文件夹（v3.5.38）
const orgFolderStmts = {
  all:    db.prepare(`SELECT f.*, (SELECT COUNT(*) FROM oauth_subjects s WHERE s.folder_id=f.id) AS org_count
    FROM org_folders f ORDER BY f.sort_weight, f.created_at`),
  get:    db.prepare('SELECT * FROM org_folders WHERE id=?'),
  insert: db.prepare('INSERT INTO org_folders (id,name,sort_weight) VALUES (?,?,?)'),
  update: db.prepare('UPDATE org_folders SET name=?, sort_weight=? WHERE id=?'),
  remove: db.prepare('DELETE FROM org_folders WHERE id=?'),
  unfileAll: db.prepare('UPDATE oauth_subjects SET folder_id=NULL WHERE folder_id=?'),   // 删文件夹 = 里面的组织回到未归类
  setSubject: db.prepare('UPDATE oauth_subjects SET folder_id=? WHERE id=?'),
};

// 通讯录同步源（v3.5.36）
const dirSourceStmts = {
  bySubject: db.prepare('SELECT * FROM dir_sync_sources WHERE subject_id=? ORDER BY created_at'),
  byFolder:  db.prepare("SELECT * FROM dir_sync_sources WHERE folder_id=? AND (parent_id IS NULL OR parent_id='') ORDER BY created_at"),
  children:  db.prepare('SELECT * FROM dir_sync_sources WHERE parent_id=? ORDER BY created_at'),
  insertFolder: db.prepare("INSERT INTO dir_sync_sources (id,subject_id,folder_id,type,label,config,enabled) VALUES (?,'',?,?,?,?,?)"),
  insertUse: db.prepare('INSERT INTO dir_sync_sources (id,subject_id,parent_id,type,label,config,enabled) VALUES (?,?,?,?,?,?,?)'),
  setParent: db.prepare("UPDATE dir_sync_sources SET parent_id=?, config=?, updated_at=datetime('now') WHERE id=?"),
  get:       db.prepare('SELECT * FROM dir_sync_sources WHERE id=?'),
  insert:    db.prepare('INSERT INTO dir_sync_sources (id,subject_id,type,label,config,enabled) VALUES (?,?,?,?,?,?)'),
  update:    db.prepare("UPDATE dir_sync_sources SET label=?, config=?, enabled=?, updated_at=datetime('now') WHERE id=?"),
  setState:  db.prepare('UPDATE dir_sync_sources SET state=? WHERE id=?'),
  setEventState: db.prepare('UPDATE dir_sync_sources SET event_state=? WHERE id=?'),
  remove:    db.prepare('DELETE FROM dir_sync_sources WHERE id=?'),
  removeBySubject: db.prepare('DELETE FROM dir_sync_sources WHERE subject_id=?'),
  dueList:   db.prepare(`SELECT d.* FROM dir_sync_sources d JOIN oauth_subjects s ON s.id=d.subject_id WHERE d.enabled=1 AND s.enabled=1`),
  removeLinks: db.prepare('DELETE FROM dir_source_links WHERE source_id=?'),
  removeApplied: db.prepare('DELETE FROM dir_sync_applied WHERE source_id=?'),
  removeAppliedBySubject: db.prepare('DELETE FROM dir_sync_applied WHERE source_id IN (SELECT id FROM dir_sync_sources WHERE subject_id=?)'),
  removeLinksBySubject: db.prepare('DELETE FROM dir_source_links WHERE source_id IN (SELECT id FROM dir_sync_sources WHERE subject_id=?)'),
  // v3.5.69 出站 provisioning：加成员建号后写映射 / 移出删号后清映射
  linkUpsert: db.prepare(`INSERT INTO dir_source_links (source_id,ext_id,user_id,depts,ext_name,updated_at) VALUES (?,?,?,?,?,datetime('now'))
    ON CONFLICT(source_id, ext_id) DO UPDATE SET user_id=excluded.user_id, depts=excluded.depts, ext_name=COALESCE(excluded.ext_name, ext_name), updated_at=datetime('now')`),
  linkDelete: db.prepare('DELETE FROM dir_source_links WHERE source_id=? AND ext_id=?'),
  linkByUserSource: db.prepare('SELECT * FROM dir_source_links WHERE source_id=? AND user_id=?'),
};

// 临时 / 限权管理员（v3.5.74）：应用范围 + 组织/分组范围 + 生效时段
const limitedAdminStmts = {
  all:       db.prepare(`SELECT g.*, u.name AS user_name, u.uid_seq, u.uid_code FROM limited_admins g LEFT JOIN users u ON u.id=g.user_id ORDER BY g.created_at DESC`),
  byUser:    db.prepare('SELECT * FROM limited_admins WHERE user_id=?'),
  get:       db.prepare('SELECT * FROM limited_admins WHERE id=?'),
  insert:    db.prepare('INSERT INTO limited_admins (id,user_id,apps,scope_type,scope_id,valid_from,valid_to,note,created_by) VALUES (?,?,?,?,?,?,?,?,?)'),
  remove:    db.prepare('DELETE FROM limited_admins WHERE id=?'),
};

// ── Schema 版本标记（v3.5.108）──
// 单调递增的库结构版本：每次新增表 / 列（上面的 CREATE / ALTER 迁移）时同步 +1。
// 写进 SQLite 的 PRAGMA user_version，导出备份时随库字节一起带走；导入时据此判断
// 备份相对当前代码是「更旧（升级/恢复，安全）/ 同版 / 更新（降级，新功能数据本版本用不上）」。
const SCHEMA_VERSION = 5;
try { db.pragma('user_version = ' + SCHEMA_VERSION); } catch (_) {}

// 当前运行库的表与列清单（导入时比对用：备份里有、当前 schema 没有的表/列 = 本版本认不得、用不上的数据）
function liveSchema() {
  const tables = {};
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
      try { tables[name] = db.prepare(`PRAGMA table_info(${name})`).all().map(c => c.name); } catch (_) { tables[name] = []; }
    }
  } catch (_) {}
  return { user_version: SCHEMA_VERSION, tables };
}

module.exports = {
  DB_FILE, DATA_DIR,
  db,
  SCHEMA_VERSION, liveSchema,
  nextUidSeq,
  isSetupDone,
  verify: verifyStmts,
  users: userStmts,
  oauth: oauthStmts,
  oauthProviders: oauthProviderStmts,
  oauthSubjects: oauthSubjectStmts,
  orgMembers: orgMemberStmts,
  dirSources: dirSourceStmts,
  orgFolders: orgFolderStmts,
  verifyFiles: verifyFileStmts,
  appOrgs: appOrgStmts,
  appIcons: appIconStmts,
  appFolders: appFolderStmts,
  appVisibleInSession,
  appVisibleToUser,
  memos: memoStmts,
  memoAtt: memoAttStmts,
  access: accessStmts,
  devices: deviceStmts,
  deviceCommands: deviceCmdStmts,
  mdmProfiles: mdmProfileStmts,
  deviceProfiles: deviceProfileStmts,
  contacts: contactStmts,
  departments: deptStmts,
  smsChannels: smsChannelStmts,
  otp: otpStmts,
  state: stateStmts,
  logs: logStmts,
  apps: appStmts,
  idp: idpStmts,
  redirectPolicies: redirectPolicyStmts,
  twofa: twofaStmts,
  loginApprovals: loginApprovalStmts,
  realtimeCodes: realtimeCodeStmts,
  totpVault: totpVaultStmts,
  printers: printerStmts,
  printJobs: printJobStmts,
  printRules: printRuleStmts,
  webauthn: webauthnStmts,
  webauthnChallenges: webauthnChallengeStmts,
  announcements: announcementStmts,
  documents: documentStmts,
  groups: groupStmts,
  tags: tagStmts,
  publicAccounts: publicAcctStmts,
  limitedAdmins: limitedAdminStmts,
  genUidCode,
  apiKeys: apiKeyStmts,
  apiKeySigNonces: apiKeySigNonceStmts,
  scimTokens: scimTokenStmts,
  env: envStmts,
  points: pointsStmts,
};
