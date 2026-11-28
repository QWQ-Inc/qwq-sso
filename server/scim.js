/**
 * SCIM 2.0 服务器（v3.5.145）
 *
 * 让 QWQ SSO 作为 SCIM 2.0「服务提供方」(Service Provider)：外部 IdP / HR 系统（Okta、Entra、
 * 自建身份源，或任何支持 SCIM 的产品）用标准协议把【用户】和【组】自动同步进来 ——
 * 新增/改资料/停用(deprovision)/分组成员，不用对接每家的私有通讯录 API。
 *
 * 对接方式：接入方在它那边填一个 Base URL = {BASE_URL}/scim/v2 + 一枚 Bearer Token（在控制台「SCIM 同步」里生成）。
 *
 * 映射：
 *   SCIM User  ↔ users 表（userName/emails↔email、phoneNumbers↔phone、name/displayName↔name、active↔status、externalId↔scim_external_id）
 *   SCIM Group ↔ user_tags（可叠加标签，天然多对多，正好匹配 SCIM 组的多成员语义；组成员 = 给用户打该标签）
 *
 * ⚠️ 安全取舍：
 *   · 认证走独立的 SCIM Token（sha256 哈希存库，和开放 API 密钥分开），管理端仅超管(A1)可建/撤销 —— SCIM 连接器能建/停任意账号，等同高权限。
 *   · DELETE /Users/:id = 停用(status='disabled')而非物理删除，与本系统「停用不删号」一致（账号与历史保留，可恢复）；SCIM 客户端收到 204 即视为成功。
 *   · 路径在 gate.EXEMPT（/scim/），访问前缀门开启时也放行（机器对接端点，否则同步会断）。
 *
 * 纯映射/解析逻辑抽成可单测的 helper（见底部 module.exports._test）。
 */
const express = require('express');
const crypto  = require('crypto');
const { randomUUID } = crypto;
const { db, users, tags, scimTokens } = require('./db');

let audit = () => {};
try { audit = require('./audit').audit; } catch (_) {}

const router = express.Router();

// ── SCIM 专用 body 解析：接入方发 application/scim+json，Express 全局 json 只认 application/json ──
router.use(express.json({ type: ['application/json', 'application/scim+json', 'application/*+json'], limit: '2mb' }));

// ── 预编译的 SCIM 专用查询 ──
const q = {
  userByExternal: db.prepare('SELECT * FROM users WHERE scim_external_id=? AND is_public=0'),
  userByEmail:    db.prepare('SELECT * FROM users WHERE email=? AND is_public=0'),
  userById:       db.prepare('SELECT * FROM users WHERE id=? AND is_public=0'),
  userList:       db.prepare('SELECT * FROM users WHERE is_public=0 ORDER BY uid_seq ASC LIMIT ? OFFSET ?'),
  userCount:      db.prepare('SELECT COUNT(*) n FROM users WHERE is_public=0'),
  setExternal:    db.prepare("UPDATE users SET scim_external_id=?, updated_at=datetime('now') WHERE id=?"),
  setFields:      db.prepare("UPDATE users SET name=?, email=?, phone=?, status=?, updated_at=datetime('now') WHERE id=?"),
  setStatus:      db.prepare("UPDATE users SET status=?, updated_at=datetime('now') WHERE id=?"),
  tagById:        db.prepare('SELECT * FROM user_tags WHERE id=?'),
  tagByExternal:  db.prepare('SELECT * FROM user_tags WHERE scim_external_id=?'),
  tagByName:      db.prepare('SELECT * FROM user_tags WHERE name=?'),
  tagList:        db.prepare('SELECT * FROM user_tags ORDER BY created_at ASC LIMIT ? OFFSET ?'),
  tagCount:       db.prepare('SELECT COUNT(*) n FROM user_tags'),
  tagSetExternal: db.prepare('UPDATE user_tags SET scim_external_id=? WHERE id=?'),
  tagSetName:     db.prepare('UPDATE user_tags SET name=? WHERE id=?'),
  tagMembers:     db.prepare('SELECT u.* FROM users u JOIN user_tag_map m ON m.user_id=u.id WHERE m.tag_id=? AND u.is_public=0 ORDER BY u.uid_seq ASC'),
  tagClearMembers:db.prepare('DELETE FROM user_tag_map WHERE tag_id=?'),
  tagDelMember:   db.prepare('DELETE FROM user_tag_map WHERE tag_id=? AND user_id=?'),
};

// ──────────────────────────────────────────
// 纯 helper（可单测）
// ──────────────────────────────────────────
const SCHEMA_USER  = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCHEMA_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const SCHEMA_LIST  = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const SCHEMA_ERR   = 'urn:ietf:params:scim:api:messages:2.0:Error';
const SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

function isEmail(s) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || '')); }
function scimBoolVal(v) {
  if (typeof v === 'boolean') return v;
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}
// SCIM filter（最小实现）：只需支持 IdP 常用的 `attr eq "value"` 与 `attr pr`
function parseScimFilter(filter) {
  if (!filter) return null;
  const f = String(filter).trim();
  let m = /^(\S+)\s+eq\s+"([^"]*)"$/i.exec(f) || /^(\S+)\s+eq\s+(\S+)$/i.exec(f);
  if (m) return { attr: m[1].toLowerCase(), op: 'eq', value: m[2] };
  m = /^(\S+)\s+pr$/i.exec(f);
  if (m) return { attr: m[1].toLowerCase(), op: 'pr', value: null };
  return { attr: '', op: 'unsupported', value: null };
}
// 从 PATCH 的 `members[value eq "x"]` 这种 path 里取出括号内的值
function filterPathValue(path) {
  const m = /\[\s*value\s+eq\s+"?([^"\]]+)"?\s*\]/i.exec(String(path || ''));
  return m ? m[1] : null;
}
// 多值属性里取主值：支持 [{value}] / {value} / "字符串" / null
function extractMultiVal(val) {
  if (val == null) return null;
  if (Array.isArray(val)) { const p = val.find(x => x && x.primary) || val[0]; return p && p.value != null ? String(p.value).trim() : null; }
  if (typeof val === 'object') return val.value != null ? String(val.value).trim() : null;
  return String(val).trim();
}

// 从创建 / PUT 的请求体解析出 QWQ 字段
function extractUserAttrs(body) {
  const b = body || {};
  const emails = Array.isArray(b.emails) ? b.emails : [];
  const pe = emails.find(e => e && e.primary) || emails[0];
  let email = pe && pe.value ? String(pe.value).trim() : '';
  if (!email && isEmail(b.userName)) email = String(b.userName).trim();
  const phones = Array.isArray(b.phoneNumbers) ? b.phoneNumbers : [];
  const phone = phones[0] && phones[0].value ? String(phones[0].value).replace(/\s+/g, '') : '';
  let name = '';
  if (b.name && typeof b.name === 'object') name = b.name.formatted || [b.name.givenName, b.name.familyName].filter(Boolean).join(' ');
  if (!name) name = b.displayName || b.userName || '';
  const active = b.active === undefined ? true : scimBoolVal(b.active);
  const externalId = b.externalId != null ? String(b.externalId) : null;
  return { email: email || null, phone: phone || null, name: String(name || '').trim(), active, externalId, userName: b.userName || '' };
}

// 把一组 PATCH 操作套到 { name,email,phone,active,externalId } 上，返回新对象
function applyUserPatch(cur, operations) {
  const out = Object.assign({}, cur);
  let given, family, formattedSet = false;
  const one = (op, path, val) => {
    const p = String(path || '').toLowerCase();
    if (p === 'active') out.active = scimBoolVal(val);
    else if (p === 'displayname' || p === 'name.formatted') { out.name = String(val == null ? '' : val); formattedSet = true; }
    else if (p === 'name.givenname') given = String(val == null ? '' : val);
    else if (p === 'name.familyname') family = String(val == null ? '' : val);
    else if (p === 'externalid') out.externalId = val == null ? null : String(val);
    else if (p === 'username') { if (isEmail(val)) out.email = String(val).trim(); }
    else if (p.startsWith('emails')) { out.email = op === 'remove' ? null : (extractMultiVal(val) || out.email); }
    else if (p.startsWith('phonenumbers')) { out.phone = op === 'remove' ? null : (extractMultiVal(val) || out.phone); }
  };
  for (const op of operations || []) {
    const o = String(op && op.op || '').toLowerCase();
    const path = op && op.path ? String(op.path) : '';
    const val = op ? op.value : undefined;
    if (!path && val && typeof val === 'object' && !Array.isArray(val)) {
      for (const [k, v] of Object.entries(val)) one(o, k, v);   // Entra 无 path 的 replace：value 是 {attr:val}
    } else {
      one(o, path, val);
    }
  }
  if (!formattedSet && (given !== undefined || family !== undefined)) {
    const n = [given || '', family || ''].join(' ').trim();
    if (n) out.name = n;
  }
  return out;
}

// users 行 → SCIM User 资源
function userToScim(u, tagList, base) {
  const r = {
    schemas: [SCHEMA_USER],
    id: u.id,
    userName: u.email || u.uid_code || u.id,
    name: { formatted: u.name || '' },
    displayName: u.name || '',
    active: u.status !== 'disabled',
    emails: u.email ? [{ value: u.email, primary: true, type: 'work' }] : [],
    phoneNumbers: u.phone ? [{ value: u.phone, type: 'work' }] : [],
    groups: (tagList || []).map(t => ({ value: t.id, display: t.name, $ref: base + '/Groups/' + t.id })),
    meta: {
      resourceType: 'User',
      created: u.created_at || undefined,
      lastModified: u.updated_at || u.created_at || undefined,
      location: base + '/Users/' + u.id,
      version: 'W/"' + crypto.createHash('sha1').update(String(u.updated_at || u.created_at || u.id)).digest('hex').slice(0, 12) + '"',
    },
  };
  if (u.scim_external_id) r.externalId = u.scim_external_id;
  return r;
}
// user_tags 行 → SCIM Group 资源
function groupToScim(t, members, base) {
  const r = {
    schemas: [SCHEMA_GROUP],
    id: t.id,
    displayName: t.name,
    members: (members || []).map(u => ({ value: u.id, display: u.name || '', $ref: base + '/Users/' + u.id })),
    meta: {
      resourceType: 'Group',
      created: t.created_at || undefined,
      lastModified: t.created_at || undefined,
      location: base + '/Groups/' + t.id,
    },
  };
  if (t.scim_external_id) r.externalId = t.scim_external_id;
  return r;
}

// ──────────────────────────────────────────
// 响应 / 工具
// ──────────────────────────────────────────
function sj(res, status, obj) { res.status(status).type('application/scim+json').send(JSON.stringify(obj)); }
function scimErr(res, status, detail, scimType) {
  const e = { schemas: [SCHEMA_ERR], status: String(status), detail: String(detail || '') };
  if (scimType) e.scimType = scimType;
  sj(res, status, e);
}
function scimBase(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const base = (process.env.BASE_URL && process.env.BASE_URL.replace(/\/$/, '')) || (proto + '://' + host);
  return base + '/scim/v2';
}
function hashToken(t) { return crypto.createHash('sha256').update(String(t)).digest('hex'); }
function pagination(req) {
  let start = parseInt(req.query.startIndex, 10); if (!Number.isFinite(start) || start < 1) start = 1;
  let count = parseInt(req.query.count, 10); if (!Number.isFinite(count) || count < 0) count = 100; count = Math.min(count, 200);
  return { start, count, offset: start - 1 };
}

// ── 认证中间件：Bearer SCIM Token ──
router.use((req, res, next) => {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  const token = m ? m[1].trim() : '';
  if (!token) { res.setHeader('WWW-Authenticate', 'Bearer realm="SCIM"'); return scimErr(res, 401, '缺少 Bearer 令牌'); }
  let row;
  try { row = scimTokens.byHash.get(hashToken(token)); } catch (_) {}
  if (!row) { res.setHeader('WWW-Authenticate', 'Bearer realm="SCIM"'); return scimErr(res, 401, '令牌无效或已撤销'); }
  try { scimTokens.touch.run(row.id); } catch (_) {}
  req.scimToken = row;
  next();
});

// ──────────────────────────────────────────
// 发现端点
// ──────────────────────────────────────────
router.get('/ServiceProviderConfig', (req, res) => {
  const base = scimBase(req);
  sj(res, 200, {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
    documentationUri: 'https://github.com/QWQ-Inc/qwq-sso',
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [{ type: 'oauthbearertoken', name: 'OAuth Bearer Token', description: '使用 SCIM 连接器的 Bearer 令牌认证', specUri: 'https://datatracker.ietf.org/doc/html/rfc6750', primary: true }],
    meta: { resourceType: 'ServiceProviderConfig', location: base + '/ServiceProviderConfig' },
  });
});
router.get('/ResourceTypes', (req, res) => {
  const base = scimBase(req);
  sj(res, 200, {
    schemas: [SCHEMA_LIST], totalResults: 2, startIndex: 1, itemsPerPage: 2,
    Resources: [
      { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', description: 'User Account', schema: SCHEMA_USER, meta: { resourceType: 'ResourceType', location: base + '/ResourceTypes/User' } },
      { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'Group', name: 'Group', endpoint: '/Groups', description: 'Group', schema: SCHEMA_GROUP, meta: { resourceType: 'ResourceType', location: base + '/ResourceTypes/Group' } },
    ],
  });
});
router.get('/Schemas', (req, res) => {
  sj(res, 200, {
    schemas: [SCHEMA_LIST], totalResults: 2, startIndex: 1, itemsPerPage: 2,
    Resources: [
      { id: SCHEMA_USER, name: 'User', description: 'User', attributes: [
        { name: 'userName', type: 'string', multiValued: false, required: true, uniqueness: 'server' },
        { name: 'name', type: 'complex', multiValued: false, subAttributes: [{ name: 'formatted', type: 'string' }, { name: 'givenName', type: 'string' }, { name: 'familyName', type: 'string' }] },
        { name: 'displayName', type: 'string' },
        { name: 'active', type: 'boolean' },
        { name: 'emails', type: 'complex', multiValued: true, subAttributes: [{ name: 'value', type: 'string' }, { name: 'primary', type: 'boolean' }] },
        { name: 'phoneNumbers', type: 'complex', multiValued: true, subAttributes: [{ name: 'value', type: 'string' }] },
      ], meta: { resourceType: 'Schema', location: scimBase(req) + '/Schemas/' + SCHEMA_USER } },
      { id: SCHEMA_GROUP, name: 'Group', description: 'Group', attributes: [
        { name: 'displayName', type: 'string', required: true },
        { name: 'members', type: 'complex', multiValued: true, subAttributes: [{ name: 'value', type: 'string' }, { name: 'display', type: 'string' }] },
      ], meta: { resourceType: 'Schema', location: scimBase(req) + '/Schemas/' + SCHEMA_GROUP } },
    ],
  });
});

// ──────────────────────────────────────────
// Users
// ──────────────────────────────────────────
function tagsOf(userId) { try { return tags.ofUser.all(userId); } catch (_) { return []; } }

router.get('/Users', (req, res) => {
  const base = scimBase(req);
  const flt = parseScimFilter(req.query.filter);
  if (flt && flt.op === 'unsupported') return scimErr(res, 400, '不支持的过滤表达式', 'invalidFilter');
  if (flt && flt.op === 'eq') {
    let u = null;
    const v = flt.value;
    if (flt.attr === 'username') u = q.userByEmail.get(v) || (isEmail(v) ? null : null);
    else if (flt.attr === 'externalid') u = q.userByExternal.get(v);
    else if (flt.attr === 'emails.value' || flt.attr === 'email') u = q.userByEmail.get(v);
    else if (flt.attr === 'id') u = q.userById.get(v);
    else return scimErr(res, 400, '不支持按该属性过滤：' + flt.attr, 'invalidFilter');
    const Resources = u ? [userToScim(u, tagsOf(u.id), base)] : [];
    return sj(res, 200, { schemas: [SCHEMA_LIST], totalResults: Resources.length, startIndex: 1, itemsPerPage: Resources.length, Resources });
  }
  const { start, count, offset } = pagination(req);
  const total = q.userCount.get().n;
  const rows = count === 0 ? [] : q.userList.all(count, offset);
  sj(res, 200, { schemas: [SCHEMA_LIST], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map(u => userToScim(u, tagsOf(u.id), base)) });
});

router.get('/Users/:id', (req, res) => {
  const u = q.userById.get(req.params.id);
  if (!u) return scimErr(res, 404, '用户不存在');
  sj(res, 200, userToScim(u, tagsOf(u.id), scimBase(req)));
});

router.post('/Users', (req, res) => {
  const a = extractUserAttrs(req.body);
  if (!a.email && !a.phone && !a.name) return scimErr(res, 400, 'userName / emails / name 至少提供一项', 'invalidValue');
  // 唯一性：externalId / email 已存在则视为已存在（返回 409，让 IdP 走更新）
  if (a.externalId) { const ex = q.userByExternal.get(a.externalId); if (ex) return scimErr(res, 409, '该 externalId 已存在', 'uniqueness'); }
  if (a.email) { const ex = q.userByEmail.get(a.email); if (ex) return scimErr(res, 409, '该邮箱已被占用', 'uniqueness'); }
  let u;
  try {
    u = users.create({ name: a.name, email: a.email, phone: a.phone, status: a.active ? 'active' : 'disabled' });
    if (a.externalId) q.setExternal.run(a.externalId, u.id);
    u = q.userById.get(u.id);
  } catch (e) { return scimErr(res, 500, '创建失败：' + e.message); }
  try { audit('scim.user_created', { subject: u.uid_seq, actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { email: a.email, name: a.name, externalId: a.externalId } }); } catch (_) {}
  const body = userToScim(u, [], scimBase(req));
  res.setHeader('Location', body.meta.location);
  sj(res, 201, body);
});

// PUT = 全量替换
router.put('/Users/:id', (req, res) => {
  const u = q.userById.get(req.params.id);
  if (!u) return scimErr(res, 404, '用户不存在');
  const a = extractUserAttrs(req.body);
  if (a.email && a.email !== u.email) { const ex = q.userByEmail.get(a.email); if (ex && ex.id !== u.id) return scimErr(res, 409, '该邮箱已被占用', 'uniqueness'); }
  try {
    q.setFields.run(a.name || u.name, a.email, a.phone, a.active ? 'active' : 'disabled', u.id);
    if (a.externalId !== null && a.externalId !== u.scim_external_id) q.setExternal.run(a.externalId, u.id);
  } catch (e) { return scimErr(res, 500, '更新失败：' + e.message); }
  const nu = q.userById.get(u.id);
  try { audit('scim.user_updated', { subject: nu.uid_seq, actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { via: 'put', active: a.active } }); } catch (_) {}
  sj(res, 200, userToScim(nu, tagsOf(nu.id), scimBase(req)));
});

// PATCH = 局部更新（含 active 停用 = deprovision 的关键路径）
router.patch('/Users/:id', (req, res) => {
  const u = q.userById.get(req.params.id);
  if (!u) return scimErr(res, 404, '用户不存在');
  const ops = (req.body && Array.isArray(req.body.Operations)) ? req.body.Operations : [];
  const cur = { name: u.name || '', email: u.email, phone: u.phone, active: u.status !== 'disabled', externalId: u.scim_external_id };
  const next = applyUserPatch(cur, ops);
  if (next.email && next.email !== u.email) { const ex = q.userByEmail.get(next.email); if (ex && ex.id !== u.id) return scimErr(res, 409, '该邮箱已被占用', 'uniqueness'); }
  try {
    q.setFields.run(next.name || u.name, next.email || null, next.phone || null, next.active ? 'active' : 'disabled', u.id);
    if (next.externalId !== u.scim_external_id) q.setExternal.run(next.externalId || null, u.id);
  } catch (e) { return scimErr(res, 500, '更新失败：' + e.message); }
  const nu = q.userById.get(u.id);
  try { audit(next.active ? 'scim.user_updated' : 'scim.user_disabled', { subject: nu.uid_seq, actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { via: 'patch', active: next.active } }); } catch (_) {}
  sj(res, 200, userToScim(nu, tagsOf(nu.id), scimBase(req)));
});

// DELETE = 停用（不物理删除，与「停用不删号」一致）
router.delete('/Users/:id', (req, res) => {
  const u = q.userById.get(req.params.id);
  if (!u) return scimErr(res, 404, '用户不存在');
  try { q.setStatus.run('disabled', u.id); } catch (e) { return scimErr(res, 500, '停用失败：' + e.message); }
  try { audit('scim.user_disabled', { subject: u.uid_seq, actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { via: 'delete' } }); } catch (_) {}
  res.status(204).end();
});

// ──────────────────────────────────────────
// Groups（↔ user_tags）
// ──────────────────────────────────────────
function membersOf(tagId) { try { return q.tagMembers.all(tagId); } catch (_) { return []; } }
function addMembers(tagId, list) {
  for (const m of (list || [])) {
    const uid = m && (m.value || m.$ref && String(m.$ref).split('/').pop());
    if (!uid) continue;
    const u = q.userById.get(uid); if (!u) continue;
    try { tags.addToUser.run(uid, tagId); } catch (_) {}
  }
}

router.get('/Groups', (req, res) => {
  const base = scimBase(req);
  const flt = parseScimFilter(req.query.filter);
  if (flt && flt.op === 'eq') {
    let t = null;
    if (flt.attr === 'displayname') t = q.tagByName.get(flt.value);
    else if (flt.attr === 'externalid') t = q.tagByExternal.get(flt.value);
    else if (flt.attr === 'id') t = q.tagById.get(flt.value);
    else return scimErr(res, 400, '不支持按该属性过滤：' + flt.attr, 'invalidFilter');
    const Resources = t ? [groupToScim(t, membersOf(t.id), base)] : [];
    return sj(res, 200, { schemas: [SCHEMA_LIST], totalResults: Resources.length, startIndex: 1, itemsPerPage: Resources.length, Resources });
  }
  const { start, count, offset } = pagination(req);
  const total = q.tagCount.get().n;
  const rows = count === 0 ? [] : q.tagList.all(count, offset);
  sj(res, 200, { schemas: [SCHEMA_LIST], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map(t => groupToScim(t, membersOf(t.id), base)) });
});

router.get('/Groups/:id', (req, res) => {
  const t = q.tagById.get(req.params.id);
  if (!t) return scimErr(res, 404, '组不存在');
  sj(res, 200, groupToScim(t, membersOf(t.id), scimBase(req)));
});

router.post('/Groups', (req, res) => {
  const b = req.body || {};
  const name = String(b.displayName || '').trim();
  if (!name) return scimErr(res, 400, 'displayName 必填', 'invalidValue');
  if (b.externalId) { const ex = q.tagByExternal.get(String(b.externalId)); if (ex) return scimErr(res, 409, '该 externalId 已存在', 'uniqueness'); }
  const id = randomUUID();
  try {
    tags.insert.run(id, name, '#888');
    if (b.externalId) q.tagSetExternal.run(String(b.externalId), id);
    addMembers(id, b.members);
  } catch (e) { return scimErr(res, 500, '创建失败：' + e.message); }
  const t = q.tagById.get(id);
  try { audit('scim.group_created', { actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { name, externalId: b.externalId } }); } catch (_) {}
  const body = groupToScim(t, membersOf(id), scimBase(req));
  res.setHeader('Location', body.meta.location);
  sj(res, 201, body);
});

router.put('/Groups/:id', (req, res) => {
  const t = q.tagById.get(req.params.id);
  if (!t) return scimErr(res, 404, '组不存在');
  const b = req.body || {};
  const name = String(b.displayName || t.name).trim();
  try {
    q.tagSetName.run(name, t.id);
    if (b.externalId != null && String(b.externalId) !== t.scim_external_id) q.tagSetExternal.run(String(b.externalId), t.id);
    if (Array.isArray(b.members)) { q.tagClearMembers.run(t.id); addMembers(t.id, b.members); }
  } catch (e) { return scimErr(res, 500, '更新失败：' + e.message); }
  const nt = q.tagById.get(t.id);
  try { audit('scim.group_updated', { actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { via: 'put', name } }); } catch (_) {}
  sj(res, 200, groupToScim(nt, membersOf(nt.id), scimBase(req)));
});

router.patch('/Groups/:id', (req, res) => {
  const t = q.tagById.get(req.params.id);
  if (!t) return scimErr(res, 404, '组不存在');
  const ops = (req.body && Array.isArray(req.body.Operations)) ? req.body.Operations : [];
  try {
    for (const op of ops) {
      const o = String(op && op.op || '').toLowerCase();
      const path = op && op.path ? String(op.path) : '';
      const pLow = path.toLowerCase();
      const val = op ? op.value : undefined;
      if (pLow.startsWith('members')) {
        const filterVal = filterPathValue(path);
        if (o === 'add') addMembers(t.id, Array.isArray(val) ? val : (val ? [val] : []));
        else if (o === 'remove') {
          if (filterVal) q.tagDelMember.run(t.id, filterVal);
          else if (Array.isArray(val) && val.length) for (const m of val) { const uid = m && m.value; if (uid) q.tagDelMember.run(t.id, uid); }
          else q.tagClearMembers.run(t.id);   // remove 整个 members → 清空
        } else if (o === 'replace') { q.tagClearMembers.run(t.id); addMembers(t.id, Array.isArray(val) ? val : []); }
      } else if (pLow === 'displayname' || (!path && val && typeof val === 'object' && val.displayName != null)) {
        const nm = String((path ? val : val.displayName) || '').trim(); if (nm) q.tagSetName.run(nm, t.id);
      } else if (pLow === 'externalid') {
        q.tagSetExternal.run(val == null ? null : String(val), t.id);
      }
    }
  } catch (e) { return scimErr(res, 500, '更新失败：' + e.message); }
  const nt = q.tagById.get(t.id);
  try { audit('scim.group_updated', { actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { via: 'patch' } }); } catch (_) {}
  sj(res, 200, groupToScim(nt, membersOf(nt.id), scimBase(req)));
});

router.delete('/Groups/:id', (req, res) => {
  const t = q.tagById.get(req.params.id);
  if (!t) return scimErr(res, 404, '组不存在');
  try { q.tagClearMembers.run(t.id); tags.remove.run(t.id); } catch (e) { return scimErr(res, 500, '删除失败：' + e.message); }
  try { audit('scim.group_deleted', { actor: 'scim:' + (req.scimToken && req.scimToken.name || ''), detail: { name: t.name } }); } catch (_) {}
  res.status(204).end();
});

// 未命中 → SCIM 404
router.use((req, res) => scimErr(res, 404, '未找到：' + req.method + ' ' + req.path));

module.exports = router;
module.exports._test = {
  isEmail, scimBoolVal, parseScimFilter, filterPathValue, extractMultiVal,
  extractUserAttrs, applyUserPatch, userToScim, groupToScim, hashToken,
};
