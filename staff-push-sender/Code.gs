/* خۆماڵی کەژ - کارگە — the phone notification sender.
   Runs free as a Google Apps Script under the factory manager's own Google account: it reads the queue the app writes
   (hr/{env}/notify) and sends each item through Firebase Cloud Messaging to the phones registered in hr/{env}/push.
   - doPost / doGet: the app pings right after it queues something, so it is sent within seconds.
   - tick (every 10 minutes): anything missed, plus the timed reminders (evaluation, forgotten check-out,
     weekly report for بینەر, contracts and trial periods, unread complaints and new accounts — counts only). */

const PROJECT = 'kezh-orders';
const ENVS = ['test', 'live'];
const APP = {test: 'https://zhewarkamaran.github.io/kezh-staff-test/', live: 'https://zhewarkamaran.github.io/kezh-karga/'};
const FS = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents';
const TZ = 'Asia/Baghdad';
const TITLE = 'خۆماڵی کەژ - کارگە';

/* ---------- entry points ---------- */
function doPost(e) { return run_(e && e.postData && e.postData.contents); }
function doGet(e) { return run_(e && e.parameter && e.parameter.env); }
function run_(hint) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return out_('busy');
  try {
    const h = String(hint || '').trim(), envs = ENVS.indexOf(h) >= 0 ? [h] : ENVS;
    let n = 0; envs.forEach(env => { n += flush_(env); });
    return out_('ok ' + n);
  } catch (err) { console.error(err); return out_('error'); }
  finally { lock.releaseLock(); }
}
function out_(t) { return ContentService.createTextOutput(t); }

/* every 10 minutes (set up once by install) */
function tick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return;
  try { ENVS.forEach(env => { try { if (env === 'live') timed_(env); /* the trial gets no timed reminders */ } catch (e) { console.error(env, e); } try { flush_(env); } catch (e) { console.error(env, e); } }); }
  finally { lock.releaseLock(); }
}
/* run once from the editor: creates the 10-minute timer (and asks Google for the permissions the sender needs) */
function install() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'tick').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(10).create();
  console.log('ready: ' + check());
}
/* a quick look that Firestore answers */
function check() { const r = get_('access/roles'); return r ? 'Firestore OK' : 'Firestore: access/roles not found'; }

/* ---------- Firestore (REST, with this account's own Google access) ---------- */
function auth_() { return {Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Goog-User-Project': PROJECT}; }
function req_(method, url, body) {
  const r = UrlFetchApp.fetch(url, {method: method, contentType: 'application/json', payload: body ? JSON.stringify(body) : undefined, muteHttpExceptions: true, headers: auth_()});
  const code = r.getResponseCode(), txt = r.getContentText();
  if (code >= 300) throw new Error(method + ' ' + url.replace(FS, '') + ' -> ' + code + ' ' + txt.slice(0, 300));
  return txt ? JSON.parse(txt) : {};
}
function val_(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) return obj_(v.mapValue.fields || {});
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val_);
  return null;
}
function obj_(f) { const o = {}; for (const k in f) o[k] = val_(f[k]); return o; }
function doc_(d) { const o = obj_(d.fields || {}); o._id = d.name.split('/').pop(); return o; }
function enc_(x) {
  if (x === null || x === undefined) return {nullValue: null};
  if (typeof x === 'boolean') return {booleanValue: x};
  if (typeof x === 'number') return Number.isInteger(x) ? {integerValue: String(x)} : {doubleValue: x};
  if (Array.isArray(x)) return {arrayValue: {values: x.map(enc_)}};
  if (typeof x === 'object') { const f = {}; for (const k in x) f[k] = enc_(x[k]); return {mapValue: {fields: f}}; }
  return {stringValue: String(x)};
}
function get_(path) {
  try { return doc_(req_('get', FS + '/' + path)); }
  catch (e) { if (/-> 404/.test(e.message)) return null; throw e; }
}
/* where: [[field, 'EQUAL', value], ...] */
function query_(parent, col, where, limit) {
  const f = (where || []).map(w => ({fieldFilter: {field: {fieldPath: w[0]}, op: w[1], value: enc_(w[2])}}));
  const q = {from: [{collectionId: col}], limit: limit || 300};
  if (f.length === 1) q.where = f[0]; else if (f.length > 1) q.where = {compositeFilter: {op: 'AND', filters: f}};
  return req_('post', FS + '/' + parent + ':runQuery', {structuredQuery: q}).filter(r => r.document).map(r => doc_(r.document));
}
function patch_(path, fields) {
  const mask = Object.keys(fields).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  const f = {}; for (const k in fields) f[k] = enc_(fields[k]);
  return req_('patch', FS + '/' + path + '?' + mask, {fields: f});
}
function del_(path) { try { req_('delete', FS + '/' + path); } catch (e) { console.warn(e.message); } }

/* ---------- dates (Baghdad) ---------- */
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function D_(s) { return new Date(s + 'T12:00:00Z'); }
function ymd_(d) { return d.toISOString().slice(0, 10); }
function addDays_(s, n) { const d = D_(s); d.setUTCDate(d.getUTCDate() + n); return ymd_(d); }
function addMonths_(s, n) { const d = D_(s); d.setUTCMonth(d.getUTCMonth() + n); return ymd_(d); }
function days_(a, b) { return Math.round((D_(b) - D_(a)) / 864e5); }
function dow_(s) { return D_(s).getUTCDay(); }                 // 0 Sunday … 5 Friday, 6 Saturday
function weekStart_(s) { return addDays_(s, -((dow_(s) + 1) % 7)); }   // Saturday
function fmtDay_(s) { return s ? s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4) : ''; }
function toMin_(hm) { const p = String(hm || '0:0').split(':'); return (+p[0]) * 60 + (+p[1] || 0); }
function isRest_(set, d) { return (set.weekOff || [5]).indexOf(dow_(d)) >= 0 || (set.hol || []).some(h => h.d === d); }
function asg_(e, d) {
  const h = ((e && e.hist) || []).filter(x => x.f <= d).sort((a, b) => a.f < b.f ? -1 : a.f > b.f ? 1 : 0);
  const a = h[h.length - 1];
  return a && !a.off ? a : null;
}

/* ---------- the queue ---------- */
function flush_(env) {
  const P = 'hr/' + env;
  const items = query_(P, 'notify', [['sent', 'EQUAL', false]], 50);
  if (!items.length) return 0;
  const ctx = ctx_(env);
  let n = 0;
  items.forEach(it => {
    let sent = 0, err = '';
    try { sent = sendTo_(ctx, targets_(ctx, it), {title: it.t || TITLE, body: it.txt || '', link: it.link || '', tag: it.tag || ''}); }
    catch (e) { err = String(e.message || e).slice(0, 200); console.error(e); }
    patch_(P + '/notify/' + it._id, {sent: true, sentAt: new Date().toISOString(), n: sent, err: err});
    n += sent;
  });
  return n;
}
function ctx_(env) {
  const P = 'hr/' + env, roles = get_('access/roles') || {};
  return {env: env, P: P, owner: roles.owner || '', users: query_(P, 'users', [['on', 'EQUAL', true]], 300), tokens: query_(P, 'push', [], 500), emps: {}};
}
function emp_(ctx, id) { if (!(id in ctx.emps)) ctx.emps[id] = id ? get_(ctx.P + '/emp/' + id) : null; return ctx.emps[id]; }
function targets_(ctx, it) {
  const to = String(it.to || ''), uids = {};
  const add = u => { if (u) uids[u] = 1; };
  const uidOfEmp = id => { const u = ctx.users.filter(x => x.emp === id)[0]; return u ? u._id : ''; };
  if (to === 'own') add(ctx.owner);
  else if (to === 'emp') add(uidOfEmp(it.emp));
  else if (to === 'sup') {
    const a = asg_(emp_(ctx, it.emp), today_());
    if (a && a.sup && a.sup !== 'exec') add(uidOfEmp(a.sup)); else add(ctx.owner);   // someone under بینەر: the factory manager follows his attendance and requests
    const now = Date.now();   // a deputy covering the supervisor right now
    ctx.users.filter(u => (u.dteam || []).indexOf(it.emp) >= 0 && u.df && u.dt && new Date(u.df).getTime() <= now && now < new Date(u.dt).getTime()).forEach(u => add(u._id));
  }
  else if (to === 'exec') ctx.users.filter(u => u.role === 'exec').forEach(u => add(u._id));
  else if (to === 'all') { add(ctx.owner); ctx.users.forEach(u => add(u._id)); }
  else if (to.indexOf('uid:') === 0) add(to.slice(4));
  if (it.by && to.indexOf('uid:') !== 0) delete uids[it.by];   // nobody is told about his own action
  return Object.keys(uids);
}
function sendTo_(ctx, uids, msg) {
  let n = 0;
  const link = APP[ctx.env] + (msg.link || '');
  ctx.tokens.filter(t => uids.indexOf(t.uid) >= 0).forEach(t => {
    const body = {message: {token: t.token, data: {title: msg.title, body: msg.body, link: link, tag: msg.tag || ''},
      webpush: {headers: {Urgency: 'high', TTL: '86400'}}}};
    const r = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + PROJECT + '/messages:send',
      {method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true, headers: auth_()});
    const c = r.getResponseCode(), txt = r.getContentText();
    if (c < 300) n++;
    else if (c === 404 || /UNREGISTERED|registration-token-not-registered/.test(txt)) del_(ctx.P + '/push/' + t._id);   // that phone is gone
    else console.warn('fcm ' + c + ' ' + txt.slice(0, 300));
  });
  return n;
}
/* queued like the app does it; flush_ sends it right after */
function notify_(env, to, emp, txt, t, link) {
  const id = 'srv' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const f = {to: to, emp: emp || '', txt: txt, t: t || TITLE, link: link || '', at: new Date().toISOString(), by: 'server', sent: false};
  const fields = {}; for (const k in f) fields[k] = enc_(f[k]);
  req_('patch', FS + '/hr/' + env + '/notify/' + id, {fields: fields});
}

/* ---------- timed reminders ---------- */
function timed_(env) {
  const P = 'hr/' + env, now = new Date(), d = today_();
  const hm = Utilities.formatDate(now, TZ, 'HH:mm'), mm = hm.slice(3), dw = dow_(d);
  const props = PropertiesService.getScriptProperties();
  const once = (key, fn) => { const k = env + ':' + key; if (props.getProperty(k)) return; fn(); props.setProperty(k, '1'); };
  if (!get_(P + '/meta/settings')) return;          // this copy is not set up
  if (mm < '10') once('h:' + d + ':' + hm.slice(0, 2), () => counts_(env));
  if (hm >= '16:30' && hm < '16:40') once('ev1:' + d, () => evalReminder_(env, d));
  if (hm >= '10:00' && hm < '10:10') once('ev2:' + d, () => evalReminder_(env, addDays_(d, -1)));
  if (hm >= '10:00' && hm < '10:10') once('sr2:' + d, () => srepNext_(env, addDays_(d, -1)));
  if (hm >= '10:00' && hm < '10:10') once('kp:' + d, () => mkpiRem_(env, d));
  srepNow_(env, d, hm);
  if ((dw === 3 || dw === 4) && hm >= '10:00' && hm < '10:10') once('wk:' + d, () => weekly_(env, d));
  if (hm >= '09:00' && hm < '09:10') once('ct:' + d, () => contracts_(env, d));
  if (mm >= '40' && mm < '50') once('fo:' + d + ':' + hm.slice(0, 2), () => forgot_(env, d, hm));
  if (hm >= '03:00' && hm < '03:10') once('clean:' + d, () => cleanup_(props));
}
/* unread complaints and new account requests: counts only, never who or what */
function counts_(env) {
  const P = 'hr/' + env, props = PropertiesService.getScriptProperties();
  const cs = query_(P, 'cmpstat', [['st', 'EQUAL', 'sent']], 300);
  const own = cs.filter(x => x.to === 'own').length, bin = cs.filter(x => x.to === 'binar').length;
  const pend = query_(P, 'users', [['req', 'EQUAL', true]], 300).filter(u => !u.by && !u.on).length;
  const last = JSON.parse(props.getProperty(env + ':counts') || '{}');
  if (own > (last.own || 0)) notify_(env, 'own', '', own + ' سکاڵای نەخوێندراو هەیە', 'سکاڵا', '#s-voice');
  if (bin > (last.bin || 0)) notify_(env, 'exec', '', bin + ' سکاڵای نەخوێندراو بۆ تۆ هەیە', 'سکاڵا', '#s-voice');
  if (pend > (last.pend || 0)) notify_(env, 'own', '', pend + ' هەژماری نوێ چاوەڕێی پەسەندکردنە', 'هەژماری نوێ', '#s-emps');
  props.setProperty(env + ':counts', JSON.stringify({own: own, bin: bin, pend: pend}));
}
/* the evaluator of each person present that day who has no evaluation yet */
function evalReminder_(env, d) {
  const P = 'hr/' + env, set = get_(P + '/meta/settings') || {};
  if (isRest_(set, d)) return;
  const att = query_(P, 'att', [['date', 'EQUAL', d]], 300).filter(a => a.ci);
  if (!att.length) return;
  const done = {}; query_(P, 'eval', [['date', 'EQUAL', d]], 300).forEach(x => { done[x.emp] = 1; });
  const users = query_(P, 'users', [['on', 'EQUAL', true]], 300), emps = {};
  const missing = {};
  att.forEach(a => {
    if (done[a.emp]) return;
    const e = emps[a.emp] = emps[a.emp] || get_(P + '/emp/' + a.emp), g = asg_(e, d);
    if (!g || srepTaker_(g, d)) return;   // a salesperson's daily report is his evaluation (srepNext_)
    if (d === today_()) {   // today: only once the shift is within 30 minutes of its end (an evening shift is reminded the next morning)
      const sh = (set.shifts || []).filter(x => x.id === g.sh)[0];
      if (sh) { let end = toMin_(sh.e); if (end <= toMin_(sh.s)) end += 1440; if (end - 30 > toMin_(Utilities.formatDate(new Date(), TZ, 'HH:mm'))) return; }
    }
    const sup = g.sup && g.sup !== 'exec' ? users.filter(u => u.emp === g.sup && u.role === 'sup')[0] : null;
    const key = g.sup === 'exec' ? (users.some(u => u.role === 'exec') ? 'exec' : 'own') : sup ? 'uid:' + sup._id : 'own';   // بینەر evaluates the people under him
    (missing[key] = missing[key] || []).push((e && e.n) || a.emp);
  });
  const when = d === today_() ? 'ئەمڕۆ' : fmtDay_(d) + ' (تا نیوەڕۆی ئەمڕۆ دەکرێت)';
  for (const k in missing) {
    const L = missing[k];
    notify_(env, k, '', 'هەڵسەنگاندنی ' + when + ' ماوە: ' + L.slice(0, 6).join('، ') + (L.length > 6 ? ' …' : ''), 'هەڵسەنگاندنی ڕۆژانە', '#s-eval');
  }
}
/* ---------- the salesperson's daily report: the salesperson before the shift ends, the reader the next morning ---------- */
const SREP_POS = 'seller', SREP_FROM = '2026-12-13';
function srepTaker_(g, d) { return !!g && g.p === SREP_POS && d >= SREP_FROM; }
function sellers_(P) { const dir = (get_(P + '/meta/dir') || {}).e || {}; return Object.keys(dir).filter(id => dir[id] && dir[id].p === SREP_POS); }
function srepNow_(env, d, hm) {   // every tick: «fill in today's report» from 30 minutes before the shift ends, once
  if (d < SREP_FROM) return;
  const P = 'hr/' + env, props = PropertiesService.getScriptProperties(), nowMin = toMin_(hm);
  const ids = sellers_(P).filter(id => !props.getProperty(env + ':sr1:' + d + ':' + id)); if (!ids.length) return;
  const set = get_(P + '/meta/settings') || {}, shifts = set.shifts || [{id: 'day', s: '08:00', e: '17:00'}];
  ids.forEach(id => {
    const k = env + ':sr1:' + d + ':' + id, e = get_(P + '/emp/' + id), g = asg_(e, d);
    if (!srepTaker_(g, d)) return;
    const sh = shifts.filter(s => s.id === (g.sh || 'day'))[0] || shifts[0];
    let end = toMin_(sh.e); if (end <= toMin_(sh.s)) end += 1440;
    if (nowMin < end - 30) return;
    const a = get_(P + '/att/' + id + '_' + d);
    if (!a || !a.ci || get_(P + '/srep/' + id + '_' + d)) { props.setProperty(k, '1'); return; }
    notify_(env, 'emp', id, 'پێش ڕۆیشتن ڕاپۆرتی ڕۆژانەی فرۆشتن پڕ بکەرەوە و بینێرە.', 'ڕاپۆرتی فرۆشتن', '#s-home');
    props.setProperty(k, '1');
  });
}
function srepNext_(env, y) {   // 10:00: yesterday's report — to the salesperson if missing, to the one who reads it until it is seen
  if (y < SREP_FROM) return;
  const P = 'hr/' + env, ids = sellers_(P); if (!ids.length) return;
  const users = query_(P, 'users', [['on', 'EQUAL', true]], 300);
  ids.forEach(id => {
    const e = get_(P + '/emp/' + id), g = asg_(e, y); if (!srepTaker_(g, y)) return;
    const a = get_(P + '/att/' + id + '_' + y); if (!a || !a.ci) return;
    const r = get_(P + '/srep/' + id + '_' + y), n = (e && e.n) || id, sup = g.sup || '';
    const su = sup && sup !== 'exec' ? users.filter(u => u.emp === sup && u.role === 'sup')[0] : null;
    const key = sup === 'exec' ? (users.some(u => u.role === 'exec') ? 'exec' : 'own') : su ? 'uid:' + su._id : 'own';
    if (!r) {
      notify_(env, 'emp', id, 'ڕاپۆرتی فرۆشتنی دوێنێت نەناردووە؛ تا 12ی نیوەڕۆ دەتوانیت بینێریت.', 'ڕاپۆرتی فرۆشتن', '#s-home');
      notify_(env, key, id, n + ' ڕاپۆرتی فرۆشتنی ' + fmtDay_(y) + 'ی نەناردووە (تا 12ی نیوەڕۆ دەتوانێت).', 'ڕاپۆرتی فرۆشتن', '#s-eval');
    } else if (!r.rv) notify_(env, key, id, 'ڕاپۆرتی فرۆشتنی ' + n + ' بۆ ' + fmtDay_(y) + ' چاوەڕێی بینینتە.', 'ڕاپۆرتی فرۆشتن', '#s-eval');
  });
}
/* ---------- the branch salesperson's monthly form: his supervisor (بینەر) is reminded on the month's last 3 days and until the 10th of the next ---------- */
const MKPI_POS = 'bseller', MKPI_FROM = '2026-12';
function mkpiRem_(env, d) {
  const dom = Number(d.slice(8)), m0 = d.slice(0, 7), last = new Date(Date.UTC(Number(m0.slice(0, 4)), Number(m0.slice(5, 7)), 0)).getUTCDate();
  const m = dom <= 10 ? addMonths_(m0 + '-01', -1).slice(0, 7) : last - dom < 3 ? m0 : null;
  if (!m || m < MKPI_FROM) return;
  const P = 'hr/' + env, dir = (get_(P + '/meta/dir') || {}).e || {};
  const ids = Object.keys(dir).filter(id => dir[id] && dir[id].p === MKPI_POS); if (!ids.length) return;
  const users = query_(P, 'users', [['on', 'EQUAL', true]], 300);
  ids.forEach(id => {
    const k = get_(P + '/mkpi/' + id + '_' + m); if (k && k.st === 'done') return;
    const e = get_(P + '/emp/' + id), sup = (asg_(e, d) || {}).sup || '', n = (e && e.n) || id;
    const su = sup && sup !== 'exec' ? users.filter(u => u.emp === sup && u.role === 'sup')[0] : null;
    const key = sup === 'exec' ? (users.some(u => u.role === 'exec') ? 'exec' : 'own') : su ? 'uid:' + su._id : 'own';
    notify_(env, key, id, 'فۆرمی هەڵسەنگاندنی مانگانەی ' + n + ' بۆ مانگی ' + Number(m.slice(5)) + '/' + m.slice(0, 4) + ' ماوە؛ تا 10ی مانگی دواتر پڕی بکەرەوە.', 'فۆرمی مانگانە', '#s-eval');
  });
}
function forgot_(env, d, hm) {
  const P = 'hr/' + env, set = get_(P + '/meta/settings') || {}, after = Number(set.forgotAfter || 120);
  const shifts = set.shifts || [{id: 'day', s: '08:00', e: '17:00'}], nowMin = toMin_(hm);
  const props = PropertiesService.getScriptProperties();
  query_(P, 'att', [['date', 'EQUAL', d]], 300).filter(a => a.ci && !a.co).forEach(a => {
    const k = env + ':fg:' + d + ':' + a.emp;
    if (props.getProperty(k)) return;
    const e = get_(P + '/emp/' + a.emp), g = asg_(e, d);
    if (!g) return;
    const sh = shifts.filter(s => s.id === (g.sh || 'day'))[0] || shifts[0];
    if (nowMin < toMin_(sh.e) + after) return;
    notify_(env, 'emp', a.emp, 'ڕۆیشتنت تۆمار نەکردووە. ئەگەر ڕۆیشتوویت، بە سەرپەرشتیارەکەت بڵێ کاتەکەی بنووسێت.', 'ڕۆیشتن', '#s-home');
    props.setProperty(k, '1');
  });
}
function weekly_(env, d) {
  const set = get_('hr/' + env + '/meta/settings') || {}, ws = weekStart_(d);
  if ((set.wsent || {})[ws]) return;
  notify_(env, 'own', '', 'ڕاپۆرتی هەفتانەی بینەر ئامادەیە؛ پێش شەوی پێنجشەممە بینێرە', 'ڕاپۆرتی هەفتانە', '#s-rep');
}
function contracts_(env, d) {
  const P = 'hr/' + env, set = get_(P + '/meta/settings') || {}, probM = Number((set.leave || {}).probM || 3);
  const props = PropertiesService.getScriptProperties();
  query_(P, 'emp', [], 500).forEach(e => {
    if (!asg_(e, d)) return;
    if (e.cend) {
      const left = days_(d, e.cend), k = env + ':ce:' + e._id + ':' + e.cend;
      if (left >= 0 && left <= 30 && !props.getProperty(k)) { notify_(env, 'own', e._id, 'گرێبەستی ' + e.n + ' لە ' + fmtDay_(e.cend) + ' تەواو دەبێت (' + left + ' ڕۆژی ماوە)', 'گرێبەست', '#s-emps'); props.setProperty(k, '1'); }
    }
    if (e.hire) {
      const pe = addMonths_(e.hire, probM), left = days_(d, pe), k = env + ':pr:' + e._id + ':' + pe;
      if (left >= 0 && left <= 7 && !props.getProperty(k)) { notify_(env, 'own', e._id, 'سێ مانگی یەکەمی ' + e.n + ' لە ' + fmtDay_(pe) + ' تەواو دەبێت', 'ماوەی تاقیکردنەوە', '#s-emps'); props.setProperty(k, '1'); }
    }
  });
}
/* reminders done more than 3 days ago are forgotten (contract and trial-period marks stay) */
function cleanup_(props) {
  const all = props.getProperties(), lim = addDays_(today_(), -3);
  Object.keys(all).forEach(k => { const m = k.match(/:(h|ev1|ev2|wk|ct|fo|fg|clean):(\d{4}-\d{2}-\d{2})/); if (m && m[2] < lim) props.deleteProperty(k); });
}
