const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE shop_config(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE users(id TEXT PRIMARY KEY,is_public INTEGER DEFAULT 0,auto_checkin_off INTEGER NOT NULL DEFAULT 0,last_checkin TEXT,checkin_streak INTEGER DEFAULT 0,points INTEGER DEFAULT 0);`);
const cfgGet = db.prepare('SELECT value FROM shop_config WHERE key=?');
const cfgSet = db.prepare('INSERT INTO shop_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
const shopCfg = k => { const r = cfgGet.get(k); return r ? r.value : null; };
const autoCheckinEnabled = () => shopCfg('checkin_auto') !== '0';
const findById = db.prepare('SELECT * FROM users WHERE id=?');
const setOff = db.prepare("UPDATE users SET auto_checkin_off=? WHERE id=?");
const doCheckin = db.prepare("UPDATE users SET checkin_streak=checkin_streak+1,last_checkin=date('now'),points=points+10 WHERE id=?");

// 复刻 maybeAutoCheckin 的判定（含用户级关闭 gate）
let ran = 0;
function maybeAutoCheckin(uid){
  if(!uid || !autoCheckinEnabled()) return;
  if(shopCfg('checkin_enabled')==='0') return;
  const u = findById.get(uid);
  if(!u || u.is_public) return;
  if(u.auto_checkin_off) return;          // ← v3.5.156 用户级关闭
  const last = u.last_checkin ? new Date(u.last_checkin) : null;
  const today = new Date();
  if(last && last.toISOString().slice(0,10)===today.toISOString().slice(0,10)) return; // 同日(day周期)已签
  doCheckin.run(uid); ran++;
}

db.prepare('INSERT INTO users(id) VALUES(?)').run('u1');  // 默认 auto_checkin_off=0
let pass=0,fail=0; const T=(n,c)=>{ if(c){pass++;console.log('✓',n);}else{fail++;console.log('✗',n);} };

// 系统未设 checkin_auto（缺省视为开），默认用户
T('默认用户(列缺省=0) 系统默认开 → 自动签到发生', (()=>{ran=0;maybeAutoCheckin('u1');return ran===1 && findById.get('u1').points===10;})());
// 同周期重复不再发
T('同日重复登录不再自动签', (()=>{ran=0;maybeAutoCheckin('u1');return ran===0;})());

// 用户本人关闭
db.prepare('INSERT INTO users(id) VALUES(?)').run('u2');
setOff.run(1,'u2');
T('用户本人关闭(auto_checkin_off=1) → 不自动签', (()=>{ran=0;maybeAutoCheckin('u2');return ran===0 && findById.get('u2').points===0;})());
// 重新打开
setOff.run(0,'u2');
T('用户重新开启 → 恢复自动签', (()=>{ran=0;maybeAutoCheckin('u2');return ran===1 && findById.get('u2').points===10;})());

// 系统关闭时，哪怕用户没关也不签
db.prepare('INSERT INTO users(id) VALUES(?)').run('u3');
cfgSet.run('checkin_auto','0');
T('系统关闭自动签(checkin_auto=0) → 用户未关也不签', (()=>{ran=0;maybeAutoCheckin('u3');return ran===0;})());
cfgSet.run('checkin_auto','1');
// 公共账号跳过
db.prepare('INSERT INTO users(id,is_public) VALUES(?,1)').run('pub');
T('公共账号跳过', (()=>{ran=0;maybeAutoCheckin('pub');return ran===0;})());
// 签到功能整体关
db.prepare('INSERT INTO users(id) VALUES(?)').run('u4');
cfgSet.run('checkin_enabled','0');
T('签到功能整体关 → 不自动签', (()=>{ran=0;maybeAutoCheckin('u4');return ran===0;})());
cfgSet.run('checkin_enabled','1');
T('签到功能恢复 → u4 自动签', (()=>{ran=0;maybeAutoCheckin('u4');return ran===1;})());

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
