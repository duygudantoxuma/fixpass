// FixPass server: bütün əməliyyatlar POST /api/app {action, ...}
// Vercel ayarları: DATABASE_URL (Neon), ADMIN_PASSWORD, TELEGRAM_BOT_TOKEN (istəyə bağlı: bildiriş və nömrə təsdiqi)
// Parol 6-11 simvol: sınaq rejimi (sayt yeni sistemi hamıya göstərmir, sifariş qəbulu açılmır). 12+ simvol: tam rejim
import { neon } from '@neondatabase/serverless';
import { randomBytes, scryptSync, timingSafeEqual, createHmac, createHash } from 'node:crypto';

const URL_ = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
const ADMIN = process.env.ADMIN_PASSWORD || '';
const adminOk = ADMIN.length >= 6, strong = ADMIN.length >= 12;
const BOT = process.env.TELEGRAM_BOT_TOKEN || '', TG = process.env.TG_API || 'https://api.telegram.org';
const sql = URL_ ? neon(URL_) : null;
const q = (t, p = []) => sql.query(t, p);
const WAIT = "interval '10 minutes'";
const RATE = "coalesce(u.rate, case when u.approved > now() - interval '3 months' then 0 else 0.15 end)";
const ms = c => `(extract(epoch from ${c})*1000)::float8`;

class Bad extends Error { constructor(m, code = 400) { super(m); this.code = code; } }

const SCHEMA = [
  `create table if not exists settings(key text primary key, value text not null)`,
  `create table if not exists ustas(id serial primary key, name text not null, tel text unique, pass text, skills jsonb not null, areas jsonb not null, exp int not null, rate float8, checks jsonb not null default '[]', status text not null default 'pending', online boolean not null default true, approved timestamptz, created timestamptz not null default now())`,
  `create table if not exists orders(id serial primary key, token text unique not null, svc int not null, area int not null, prob text not null, whn text not null, name text not null, tel text not null, status text not null default 'yeni', usta int references ustas(id), est float8, price float8, rate float8, star int, comp text, comp_at timestamptz, comp_done boolean not null default false, created timestamptz not null default now(), finished timestamptz)`,
  `create table if not exists passes(order_id int references orders(id), usta_id int references ustas(id), primary key(order_id, usta_id))`,
  `create table if not exists log(id serial primary key, order_id int references orders(id), at timestamptz not null default now(), text text not null)`,
  `create table if not exists hits(key text not null, at timestamptz not null default now())`,
  `create index if not exists hits_key on hits(key, at)`,
  `insert into settings(key,value) values('schema','1') on conflict do nothing`,
];
const SCHEMA2 = [
  `alter table ustas add column if not exists chat text`, `alter table ustas add column if not exists tel_ok boolean not null default false`,
  `alter table orders add column if not exists chat text`, `alter table orders add column if not exists tel_ok boolean not null default false`,
  `create table if not exists chats(chat text primary key, tel text, pending text)`,
  `create table if not exists adminchats(chat text primary key)`,
  `create table if not exists messages(id serial primary key, name text not null, contact text not null, text text not null, done boolean not null default false, created timestamptz not null default now())`,
  `insert into settings(key,value) values('schema2','1') on conflict do nothing`,
];
const SCHEMA3 = [
  ...['nprice float8', 'nnote text', 'warr text', 'disc float8 not null default 0', 'used float8 not null default 0', 'cb float8 not null default 0'].map(c => `alter table orders add column if not exists ${c}`),
  `create table if not exists photos(order_id int primary key references orders(id) on delete cascade, data text not null)`,
  `create table if not exists payments(id serial primary key, usta_id int not null references ustas(id), amount float8 not null, by_name text not null, created timestamptz not null default now())`,
  `create table if not exists admins(id serial primary key, name text not null, login text unique not null, pass text not null, active boolean not null default true)`,
  `create table if not exists visits(day date not null, k text not null, n int not null default 0, primary key(day,k))`,
  `insert into settings(key,value) values('schema3','1') on conflict do nothing`,
];
/* Biznes planın 6.7 və 10.4 bölmələri: Plus, dəvət bonusu, Pro, usta profili və rəylər */
const SCHEMA5 = [
  `create table if not exists members(tel text primary key, name text not null, until timestamptz not null, checkup timestamptz, paid float8 not null default 0)`,
  `create table if not exists credits(id serial primary key, tel text not null, amount float8 not null, note text not null, order_id int, created timestamptz not null default now())`,
  `create table if not exists refs(code text primary key, tel text unique not null)`,
  ...[`perk text not null default 'disc'`, 'ref text', 'want int', 'plus boolean not null default false', 'review text', 'review_hide boolean not null default false', 'disc_ok boolean not null default false'].map(c => `alter table orders add column if not exists ${c}`),
  ...['pro_until timestamptz', `bio text not null default ''`, 'pro_paid float8 not null default 0'].map(c => `alter table ustas add column if not exists ${c}`),
  `update settings set value=jsonb_set(value::jsonb,'{cap}','0')::text where key='rules'`,
  `insert into settings(key,value) values('schema5','1') on conflict do nothing`,
];
let secret;
/* Eyni anda iki server bazanı yeniləsə, toqquşan gözləyib təkrar edir */
let starting;
async function init() {
  if (secret) return;
  return starting ||= (async () => { for (let i = 0; ; i++) try { return await setup(); } catch (e) { if (i >= 5) throw e; await new Promise(r => setTimeout(r, 150 + Math.random() * 400)); } })().finally(() => { starting = null; });
}
async function setup() {
  const t = await q(`select to_regclass('settings') is not null as ok`);
  const done = t[0].ok && (await q(`select 1 as x from settings where key='schema'`)).length;
  if (!done) for (const s of SCHEMA) await q(s);
  if (!(await q(`select 1 as x from settings where key='schema2'`)).length) for (const s of SCHEMA2) await q(s);
  if (!(await q(`select 1 as x from settings where key='schema3'`)).length) for (const s of SCHEMA3) await q(s);
  if (!(await q(`select 1 as x from settings where key='schema4'`)).length) { await q(`update settings set value=jsonb_set(value::jsonb,'{cap}','5')::text where key='rules' and (value::jsonb->>'cap')::float8=0`); await q(`insert into settings(key,value) values('schema4','1') on conflict do nothing`); }
  if (!(await q(`select 1 as x from settings where key='schema5'`)).length) for (const s of SCHEMA5) await q(s);
  await q(`insert into settings(key,value) values('secret',$1) on conflict do nothing`, [randomBytes(32).toString('hex')]);
  secret = (await q(`select value from settings where key='secret'`))[0].value;
}

/* ---------- köməkçilər ---------- */
const str = (v, min, max, msg) => { v = typeof v === 'string' ? v.trim() : ''; if (v.length < min || v.length > max) throw new Bad(msg); return v; };
const int = (v, a, b, msg) => { v = Number(v); if (!Number.isInteger(v) || v < a || v > b) throw new Bad(msg); return v; };
const money = v => { v = Math.round(Number(v) * 100) / 100; if (!(v >= 1 && v <= 5000)) throw new Bad('Qiyməti yazın (1–5000 AZN).'); return v; };
const list = (v, n, msg) => { if (!Array.isArray(v)) throw new Bad(msg); v = [...new Set(v.map(Number))].filter(x => Number.isInteger(x) && x >= 0 && x < n); if (!v.length) throw new Bad(msg); return JSON.stringify(v); };
const phone = v => { let d = String(v || '').replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (/^0\d{9}$/.test(d)) d = '994' + d.slice(1); if (/^\d{9}$/.test(d)) d = '994' + d; if (!/^994\d{9}$/.test(d)) throw new Bad('Telefonu belə yazın: +994 50 123 45 67'); return d; };
const hash = p => { const s = randomBytes(16); return s.toString('hex') + ':' + scryptSync(p, s, 32).toString('hex'); };
const same = (a, b) => { const x = createHash('sha256').update(a).digest(), y = createHash('sha256').update(b).digest(); return timingSafeEqual(x, y); };
const verify = (p, h) => { const [s, k] = (h || '00:00').split(':'); return same(scryptSync(p, Buffer.from(s, 'hex'), 32).toString('hex'), k); };
const log = (id, t) => q(`insert into log(order_id,text) values($1,$2)`, [id, t]);
const azn = n => (Number.isInteger(n) ? n : n.toFixed(2).replace('.', ',')) + ' AZN';

async function limit(key, max, mins) {
  await q(`delete from hits where at < now() - interval '1 day'`);
  const n = await q(`select count(*)::int as n from hits where key=$1 and at > now() - make_interval(mins => $2::int)`, [key, mins]);
  if (n[0].n >= max) throw new Bad('Çox cəhd oldu. Bir az sonra yenidən yoxlayın.', 429);
}
const hit = key => q(`insert into hits(key) values($1)`, [key]);

/* Sessiya: imzalı cookie. Parol dəyişəndə köhnə girişlər özü bağlanır */
const sign = (body, pass) => createHmac('sha256', secret + pass).update(body).digest('base64url');
const cookie = (role, id, pass, days) => { const b = `${role}.${id}.${Date.now() + days * 864e5}`; return `fp_${role}=${b}.${sign(b, pass)}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${days * 86400}`; };
const clear = role => `fp_${role}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
function read(req, role) {
  const m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(`fp_${role}=`));
  if (!m) return null; const p = m.slice(role.length + 4).split('.');
  return p.length === 4 && p[0] === role && Number(p[2]) > Date.now() ? { id: Number(p[1]), body: p.slice(0, 3).join('.'), sig: p[3] } : null;
}
async function asUsta(req, active = true) {
  const s = read(req, 'usta'); const u = s && (await q(`select u.*, ${PRO} as pro, ${RATE} as eff from ustas u where id=$1`, [s.id]))[0];
  if (!u || !u.pass || !same(s.sig, sign(s.body, u.pass))) throw new Bad('Daxil olun.', 401);
  if (active && u.status !== 'active') throw new Bad('Hesabınız aktiv deyil.', 403);
  return u;
}
// Parol uyğun deyilsə, giriş tam bağlıdır; səbəb admin səhifəsində yazılır
function needAdmin() { if (!adminOk) throw new Bad(ADMIN ? 'ADMIN_PASSWORD 6 simvoldan qısadır. Vercel-də daha uzun parol yazın və saytı yenidən deploy edin.' : 'ADMIN_PASSWORD bu saytda tapılmadı. Vercel-də Production üçün əlavə edin və yenidən deploy edin.', 503); }
/* Sahib ADMIN_PASSWORD ilə, komanda öz hesabı ilə girir. Kim nə edibsə, tarixçədə adı yazılır */
async function asAdmin(req, owner) {
  needAdmin(); const s = read(req, 'admin'); if (!s) throw new Bad('Daxil olun.', 401);
  if (s.id === 0) { if (!same(s.sig, sign(s.body, ADMIN))) throw new Bad('Daxil olun.', 401); return { id: 0, name: 'Admin' }; }
  const a = (await q(`select id,name,pass from admins where id=$1 and active`, [s.id]))[0]; if (!a || !same(s.sig, sign(s.body, a.pass))) throw new Bad('Daxil olun.', 401);
  if (owner) throw new Bad('Bunu yalnız əsas admin edə bilər.', 403); return { id: a.id, name: 'Admin ' + a.name };
}

/* ---------- Telegram: bildiriş və nömrə təsdiqi ---------- */
const SVC = ['Santexnika', 'Elektrik', 'Kombi və istilik', 'Kondisioner', 'Məişət texnikası', 'Qaz xətti və quraşdırma', 'FixPass Plus üzvlüyü', 'Başqa iş'];
const AREA = ['Binəqədi', 'Xətai', 'Xəzər', 'Qaradağ', 'Nərimanov', 'Nəsimi', 'Nizami', 'Pirallahı', 'Sabunçu', 'Səbail', 'Suraxanı', 'Yasamal'];
const getS = async k => (await q(`select value from settings where key=$1`, [k]))[0]?.value || '';
const setS = (k, v) => q(`insert into settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value`, [k, v]);
async function tgCall(method, body) {
  if (!BOT) return null;
  try { const r = await fetch(`${TG}/bot${BOT}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) }); return await r.json(); } catch { return null; }
}
async function say(chat, text, page) {
  if (!chat || !BOT) return; const base = await getS('base');
  const r = await tgCall('sendMessage', { chat_id: chat, text, ...(page && base ? { reply_markup: { inline_keyboard: [[{ text: 'Aç', url: base + page }]] } } : {}) });
  if (r && r.error_code === 403) for (const t of ['ustas', 'orders']) await q(`update ${t} set chat=null where chat=$1`, [chat]);
}
const sayAdmins = async text => { if (BOT) await Promise.all((await q(`select chat from adminchats`)).map(a => say(a.chat, text, '/admin.html'))); };
const ONE = `select o.id,o.token,o.svc,o.area,o.prob,o.whn,o.est,o.price,o.plus,o.want,o.chat,u.chat as uchat,u.name as uname from orders o left join ustas u on u.id=o.usta where o.id=$1`;
const TESTAREA = 99; // sistem yoxlaması real ustalara və adminlərə bildiriş göndərmir
async function tell(id, who, f) {
  if (!BOT) return; const o = (await q(ONE, [id]))[0]; if (!o || o.area === TESTAREA) return;
  const t = f(o, `#${o.id} ${SVC[o.svc]}, ${AREA[o.area]}`);
  if (who === 'musteri') await say(o.chat, t, '/izle.html#' + o.token); else if (who === 'usta') await say(o.uchat, t, '/usta.html'); else await sayAdmins(t);
}
const ucode = u => `u${u.id}-${sign('tgu.' + u.id, u.pass).slice(0, 24)}`;
const acode = () => { const e = Math.floor(Date.now() / 1000) + 3600; return `a${e}-${sign('tga.' + e, ADMIN).slice(0, 24)}`; };
const tgLink = async code => { const b = BOT && await getS('bot'); return b ? `https://t.me/${b}?start=${code}` : ''; };
/* Admin paneli açılanda bot özü qurulur */
async function setupBot(host) {
  if (!BOT) return; const base = 'https://' + host, want = createHash('sha256').update(BOT + base).digest('hex');
  if (await getS('tghook') === want) return;
  const me = await tgCall('getMe', {}); if (!me?.ok) return;
  const h = await tgCall('setWebhook', { url: base + '/api/tg', secret_token: sign('tghook', ''), allowed_updates: ['message'] }); if (!h?.ok) return;
  await setS('bot', me.result.username); await setS('base', base); await setS('tghook', want);
}
async function linkChat(chat, tel, code) {
  if (/^u\d+-/.test(code)) {
    const u = (await q(`select id,tel,pass,name from ustas where id=$1`, [Number(code.slice(1).split('-')[0])]))[0];
    if (!u?.pass || !same(code, ucode(u))) return 'Link köhnəlib. Usta panelindən yenidən açın.';
    if (u.tel !== tel) return 'Bu Telegram nömrəsi qeydiyyatdakı nömrə ilə eyni deyil. Qeydiyyatdan keçdiyiniz nömrənin Telegram hesabından daxil olun.';
    await q(`update ustas set chat=$2, tel_ok=true where id=$1`, [u.id, chat]); return 'Nömrəniz təsdiqləndi. Yeni çağırışlar bura gələcək.';
  }
  if (code[0] === 'o') {
    const o = (await q(`select id,tel,status from orders where token=$1`, [code.slice(1)]))[0]; if (!o) return 'Sifariş tapılmadı.';
    if (o.tel !== tel) return 'Bu Telegram nömrəsi sifarişdəki nömrə ilə eyni deyil. Nömrəni zənglə təsdiqləyəcəyik.';
    await q(`update orders set chat=$2, tel_ok=true where id=$1`, [o.id, chat]); await confirm(o.id, 'Nömrə Telegram ilə təsdiqləndi'); return `Nömrəniz təsdiqləndi. #${o.id} sifarişi üzrə xəbərlər bura gələcək.`;
  }
  return 'Bildirişləri qoşmaq üçün FixPass saytındakı Telegram düyməsindən keçin.';
}
export async function tg(req, res) {
  const end = c => { res.statusCode = c; res.end('ok'); };
  try {
    if (!BOT || !sql || req.method !== 'POST') return end(404);
    await init(); if (!same(String(req.headers['x-telegram-bot-api-secret-token'] || ''), sign('tghook', ''))) return end(401);
    const m = req.body?.message; if (!m || m.chat?.type !== 'private') return end(200);
    const chat = String(m.chat.id), reply = (text, extra) => tgCall('sendMessage', { chat_id: chat, text, reply_markup: { remove_keyboard: true }, ...extra });
    const row = (await q(`select tel,pending from chats where chat=$1`, [chat]))[0];
    if (m.contact) {
      if (m.contact.user_id !== m.from?.id) { await reply('Yalnız öz nömrənizi paylaşa bilərsiniz.'); return end(200); }
      let tel; try { tel = phone(m.contact.phone_number); } catch { await reply('Yalnız Azərbaycan nömrələri (+994) təsdiqlənir.'); return end(200); }
      await q(`insert into chats(chat,tel) values($1,$2) on conflict(chat) do update set tel=excluded.tel, pending=null`, [chat, tel]);
      await reply(await linkChat(chat, tel, row?.pending || '-')); return end(200);
    }
    const text = String(m.text || ''), code = (text.match(/^\/start\s+([\w-]{1,64})$/) || [])[1];
    if (text === '/stop') { for (const t of ['ustas', 'orders']) await q(`update ${t} set chat=null where chat=$1`, [chat]); for (const t of ['chats', 'adminchats']) await q(`delete from ${t} where chat=$1`, [chat]); await reply('Bildirişlər dayandırıldı, Telegram məlumatınız silindi.'); return end(200); }
    if (text === '/sifaris') { const os = row?.tel ? await q(`select id,token,svc from orders where tel=$1 order by id desc limit 5`, [row.tel]) : [], base = await getS('base'); await reply(os.length ? 'Sifarişləriniz:\n' + os.map(o => `#${o.id} ${SVC[o.svc]}: ${base}/izle.html#${o.token}`).join('\n') : 'Bu nömrə ilə sifariş tapılmadı. Nömrəniz hələ təsdiqlənməyibsə, sifariş səhifəsindəki Telegram düyməsindən keçin.'); return end(200); }
    if (!code) { await reply('Salam! Sifarişlərinizin linki üçün /sifaris yazın. Bu bot FixPass bildirişləri üçündür. Qoşulmaq üçün saytdakı Telegram düyməsindən keçin. Dayandırmaq üçün /stop yazın.'); return end(200); }
    if (code[0] === 'a') {
      const e = Number(code.slice(1).split('-')[0]), okA = adminOk && e * 1000 > Date.now() && same(code, `a${e}-${sign('tga.' + e, ADMIN).slice(0, 24)}`);
      if (okA) await q(`insert into adminchats(chat) values($1) on conflict do nothing`, [chat]);
      await reply(okA ? 'Admin bildirişləri qoşuldu.' : 'Link köhnəlib. Admin panelindən yenidən açın.'); return end(200);
    }
    if (row?.tel) { await reply(await linkChat(chat, row.tel, code)); return end(200); }
    await q(`insert into chats(chat,pending) values($1,$2) on conflict(chat) do update set pending=excluded.pending`, [chat, code]);
    await reply('Nömrənizi təsdiqləmək üçün aşağıdakı düyməni basın.', { reply_markup: { keyboard: [[{ text: 'Nömrəmi paylaş', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } });
    end(200);
  } catch (e) { console.error('tg', e?.message); end(200); }
}

const expire = async () => { const r = await q(`update orders set status='admin' where status='yeni' and created < now() - ${WAIT} returning id`); for (const o of r) { await log(o.id, '10 dəqiqəyə götürən olmadı, adminə düşdü'); await tell(o.id, 'admin', (_, h) => `${h}: 10 dəqiqəyə götürən olmadı. Ustanı siz təyin edin.`); } };
const FIT = `u.status='active' and u.online and (o.want is null or o.want=u.id) and u.skills @> to_jsonb(o.svc) and u.areas @> to_jsonb(o.area) and not exists(select 1 from passes p where p.order_id=o.id and p.usta_id=u.id)`;
/* Nömrə təsdiqlənəndən sonra sifariş ustalara gedir, 10 dəqiqə bu andan sayılır */
async function confirm(id, text) { if (!(await q(`update orders set status='yeni', created=now() where id=$1 and status='nomre' returning id`, [id])).length) return false; await log(id, text); await dispatch(id, true); return true; }
async function dispatch(id, first) {
  const us = await q(`select u.chat from ustas u, orders o where o.id=$1 and ${FIT}`, [id]), n = us.length;
  if (n && first && BOT) { const o = (await q(ONE, [id]))[0]; if (o.area !== TESTAREA) { await Promise.all(us.filter(u => u.chat).map(u => say(u.chat, `${o.plus && o.whn === 'Təcili' ? 'TƏCİLİ, Plus üzvü. ' : ''}${o.want ? 'Müştəri məhz sizi seçib. ' : ''}Yeni çağırış: ${SVC[o.svc]}, ${AREA[o.area]}. ${o.whn}\n${o.prob}\n\n10 dəqiqə ərzində qəbul edin.`, '/usta.html'))); await sayAdmins(`Yeni sifariş #${id}: ${SVC[o.svc]}, ${AREA[o.area]}. ${n} ustaya göndərildi.`); } }
  if (!n && (await q(`update orders set status='admin' where id=$1 and status='yeni' returning id`, [id])).length) { await log(id, 'Uyğun usta tapılmadı, adminə düşdü'); await tell(id, 'admin', (_, h) => `${h}: uyğun usta yoxdur. Ustanı siz təyin edin.`); }
  return n;
}
/* 12 aydan köhnə müştəri məlumatı avtomatik silinir (məxfilik səhifəsində yazılıb) */
async function tidy() {
  await q(`delete from photos where order_id in (select id from orders where created < now() - interval '12 months')`);
  await q(`update orders set name='Silinib', tel='', chat=null, prob='Silinib', comp=case when comp is null then null else 'Silinib' end where tel<>'' and created < now() - interval '12 months'`);
  await q(`delete from messages where created < now() - interval '12 months'`);
  await q(`delete from credits where created < now() - interval '12 months'`); await q(`delete from members where until < now() - interval '12 months'`);
}
const RATING = `(select round(avg(star),1)::float8 from orders r where r.usta=u.id and r.star is not null)`;
/* Dəvət bonusu: dostun ilk işi bitəndə hər iki tərəfin balansına yazılır */
async function bonus(id) {
  const o = (await q(`select o.tel,o.ref,r.tel as by from orders o join refs r on r.code=o.ref where o.id=$1 and r.tel<>o.tel and not exists(select 1 from orders x where x.tel=o.tel and x.id<>o.id and x.status='bitdi')`, [id]))[0], s = (await rules()).ref;
  if (o && s > 0) for (const [t, n] of [[o.tel, 'Dəvət bonusu: dost'], [o.by, 'Dəvət bonusu: dəvət edən']]) await q(`insert into credits(tel,amount,note,order_id) values($1,$2,$3,$4)`, [t, s, n, id]);
}
const r2 = n => Math.round(n * 100) / 100;
async function rules() { let r = {}; try { r = JSON.parse(await getS('rules') || '{}'); } catch {} return { first: 15, cash: 5, cap: 0, plus: 10, ref: 5, ...r }; }
/* Endirim komissiyadan çox olanda fərqi FixPass ustaya ödəyir. Saxta sifarişə qarşı bu fərq admin təsdiqindən sonra hesaba düşür (DEBT).
   Plus və ilk sifariş endirimi toplanmır, böyüyü tətbiq olunur. İlk sifariş endirimi və keşbek. Ustanın payı dəyişmir, endirim FixPass-ın hesabınadır */
async function quote(id, price) {
  const o = (await q(`select o.tel,o.perk,exists(select 1 from members m where m.tel=o.tel and m.until>now()) as plus,(select coalesce(sum(amount),0)::float8 from credits c where c.tel=o.tel) as cred from orders o where o.id=$1`, [id]))[0], r = await rules(); if (!o?.tel) return { disc: 0, used: 0 };
  const w = (await q(`select count(*) filter (where status='bitdi' or disc>0)::int as n, (coalesce(sum(cb) filter (where status='bitdi'),0) - coalesce(sum(used),0))::float8 as bal from orders where tel=$1 and id<>$2 and status<>'legv'`, [o.tel, id]))[0];
  let disc = r2(price * Math.max(!w.n && o.perk === 'disc' ? r.first : 0, o.plus ? r.plus : 0) / 100); if (r.cap > 0) disc = Math.min(disc, r.cap);
  return { disc, used: r2(Math.max(0, Math.min(w.bal + o.cred, price - disc))) };
}
const setPrice = async (id, p, st) => { const d = await quote(id, p); await q(`update orders set price=$2, disc=$3, used=$4, status=$5, nprice=null, nnote=null where id=$1`, [id, p, d.disc, d.used, st]); return r2(p - d.disc - d.used); };
const DEBT = `(select coalesce(sum(case when disc_ok then price*rate-disc-used else greatest(price*rate-disc-used,0) end),0)::float8 from orders d where d.usta=u.id and d.status='bitdi' and d.area<>99) - (select coalesce(sum(amount),0)::float8 from payments y where y.usta_id=u.id)`;
const PEND = `(select coalesce(sum(disc+used-price*rate),0)::float8 from orders d where d.usta=u.id and d.status='bitdi' and d.area<>99 and not disc_ok and disc+used>price*rate)`;
const PRO = `coalesce(u.pro_until>now(),false)`;
const short = n => { const p = n.trim().split(/\s+/); return p[0] + (p[1] ? ' ' + p[1][0] + '.' : ''); };
/* Şərtli dəyişiklik: status uyğun deyilsə, heç nə dəyişmir */
async function move(text, params, msg) { const r = await q(text, params); if (!r.length) throw new Bad(msg || 'Sifarişin vəziyyəti dəyişib. Səhifəni yeniləyin.', 409); return r[0]; }
const tok = v => str(v, 20, 60, 'Link düzgün deyil.');
const ID = v => int(v, 1, 2e9, 'Sifariş tapılmadı.');
const ustaView = u => ({ id: u.id, name: u.name, tel: u.tel, skills: u.skills, areas: u.areas, exp: u.exp, status: u.status, online: u.online, rate: u.eff, bio: u.bio, pro: u.pro, pro_until: u.pro_until ? +new Date(u.pro_until) : null, tel_ok: u.tel_ok, tg: !!u.chat });

/* ---------- əməliyyatlar ---------- */
const A = {
  async status() { const o = await q(`select value from settings where key='open'`); let info = {}; try { info = JSON.parse(await getS('info') || '{}'); } catch {}
    return { ready: strong, test: adminOk && !strong, open: strong && o[0]?.value === '1', info, legal: await getS('legal') === '1', rules: await rules(), prices: JSON.parse(await getS('prices') || '[]') }; },

  async order(b, { ip, test, self }) {
    if (!test && !(await A.status()).open) throw new Bad('Sifariş qəbulu hələ açılmayıb.', 403);
    const svc = int(b.svc, 0, 7, 'Xidməti seçin.'), area = self ? TESTAREA : int(b.area, 0, 11, 'Rayonu seçin.'), prob = str(b.prob, 3, 1000, 'Problemi yazın.'), whn = str(b.whn, 2, 60, 'Vaxtı seçin.'), name = str(b.name, 2, 60, 'Adınızı yazın.'), tel = phone(b.tel);
    if (!test) { await limit('order:' + ip, 5, 60); await limit('ordertel:' + tel, 5, 60); await hit('order:' + ip); await hit('ordertel:' + tel); }
    let photo = ''; if (b.photo) { photo = String(b.photo); const m = photo.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/); if (!m || photo.length > 600000 || !m[1].startsWith('/9j/')) throw new Bad('Şəkil uyğun deyil. Başqa şəkil seçin.'); }
    let want = null; if (b.want) { want = int(b.want, 1, 2e9, 'Usta tapılmadı.'); if (!(await q(`select 1 as x from ustas where id=$1 and status='active' and online and skills @> to_jsonb($2::int) and areas @> to_jsonb($3::int)`, [want, svc, area])).length) throw new Bad('Seçdiyiniz usta bu xidməti və ya rayonu indi qəbul etmir. Başqa usta seçin və ya seçimi silin.'); }
    const perk = b.perk === 'diag' ? 'diag' : 'disc', ref = String(b.ref || '').match(/^[A-Z0-9]{8}$/) ? b.ref : '', plus = (await q(`select 1 as x from members where tel=$1 and until>now()`, [tel])).length > 0;
    const token = randomBytes(18).toString('base64url');
    const { id } = (await q(`insert into orders(token,svc,area,prob,whn,name,tel,status,perk,ref,want,plus) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,nullif($11::int,0),$12::boolean) returning id`, [token, svc, area, prob, whn, name, tel, test ? 'yeni' : 'nomre', perk, ref, want || 0, String(plus)]))[0];
    if (photo) await q(`insert into photos(order_id,data) values($1,$2)`, [id, photo]); await log(id, 'Sifariş yaradıldı');
    if (test) await dispatch(id, true); else await tell(id, 'admin', (o, h) => `Yeni sifariş ${h}. Nömrə hələ təsdiqlənməyib, zəng edib yoxlayın.`);
    return { token, id };
  },
  async track(b) {
    await expire();
    const o = (await q(`select o.id,o.svc,o.area,o.prob,o.whn,o.status,o.est,o.price,o.star,o.comp,o.comp_done,o.chat is not null as tg,o.disc,o.used,o.cb,o.nprice,o.nnote,o.warr,exists(select 1 from photos p where p.order_id=o.id) as photo,${ms('o.created')} as created,${ms('o.finished')} as finished,u.name as usta,u.exp,${RATING} as rating,o.perk,o.plus,o.review,o.disc_ok,${PRO} as pro from orders o left join ustas u on u.id=o.usta where o.token=$1`, [tok(b.token)]))[0];
    if (!o) throw new Bad('Sifariş tapılmadı.', 404); let code = ''; if (o.status === 'bitdi') { const t = (await q(`select tel from orders where token=$1`, [b.token.trim()]))[0].tel; if (t && o.area !== TESTAREA) { await q(`insert into refs(code,tel) values($1,$2) on conflict do nothing`, [randomBytes(16).toString('base64').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 8).padEnd(8, 'X'), t]); code = (await q(`select code from refs where tel=$1`, [t]))[0].code; } }
    return { order: o, code, refSum: (await rules()).ref, link: o.tg ? '' : await tgLink('o' + b.token.trim()) };
  },
  async photo(b, { req }) {
    let id; if (b.token) id = (await q(`select id from orders where token=$1`, [tok(b.token)]))[0]?.id;
    else if (b.admin) { await asAdmin(req); id = ID(b.id); }
    else { const u = await asUsta(req); id = (await q(`select o.id from orders o, ustas u where o.id=$1 and u.id=$2 and ((o.status='yeni' and ${FIT}) or o.usta=u.id)`, [ID(b.id), u.id]))[0]?.id; }
    const p = id && (await q(`select data from photos where order_id=$1`, [id]))[0]; if (!p) throw new Bad('Şəkil tapılmadı.', 404); return { data: p.data };
  },
  async extraYes(b) { const o = await move(`select id,nprice from orders where token=$1 and status='elave'`, [tok(b.token)]); const pay = await setPrice(o.id, o.nprice, 'isde'); await log(o.id, `Müştəri əlavə işi təsdiqlədi: ${azn(o.nprice)}`); await tell(o.id, 'usta', (_, h) => `${h}: müştəri əlavə işi təsdiqlədi. Müştəridən alacağınız məbləğ ${azn(pay)}.`); },
  async extraNo(b) { const o = await move(`update orders set status='isde', nprice=null, nnote=null where token=$1 and status='elave' returning id`, [tok(b.token)]); await log(o.id, 'Müştəri əlavə işdən imtina etdi'); await tell(o.id, 'usta', (_, h) => `${h}: müştəri əlavə işə razı olmadı. Yalnız əvvəl razılaşdırılan işi görün.`); },
  async warrOk(b) { const o = await move(`update orders set comp_done=true, warr='bitdi' where token=$1 and warr='duzeldi' and not comp_done returning id`, [tok(b.token)]); await log(o.id, 'Müştəri zəmanət təmirini təsdiqlədi'); },
  async warrBad(b) { const o = await move(`update orders set warr=null where token=$1 and warr='duzeldi' and not comp_done returning id`, [tok(b.token)]); await log(o.id, 'Müştəri: problem qalır'); await tell(o.id, 'admin', (_, h) => `${h}: zəmanət təmirindən sonra da problem qalıb.`); },
  async hit(b, { ip }) { const k = b.k === 'form' ? 'form' : 'visit'; await limit('v:' + k + ip, 20, 1440); await hit('v:' + k + ip); await q(`insert into visits(day,k,n) values(current_date,$1,1) on conflict(day,k) do update set n=visits.n+1`, [k]); },
  async yes(b) { const o = await move(`update orders set status='isde' where token=$1 and status='qiymet' returning id,price`, [tok(b.token)]); await log(o.id, `Müştəri ${azn(o.price)} qiyməti təsdiqlədi`); await tell(o.id, 'usta', (x, h) => `${h}: müştəri ${azn(x.price)} qiyməti təsdiqlədi. İşə başlaya bilərsiniz.`); },
  async no(b) { const o = await move(`update orders set status='legv' where token=$1 and status='qiymet' returning id`, [tok(b.token)]); await log(o.id, 'Müştəri qiymətlə razılaşmadı'); await tell(o.id, 'usta', (_, h) => `${h}: müştəri qiymətlə razılaşmadı, sifariş bağlandı.`); },
  async cancel(b) { const o = await move(`update orders set status='legv' where token=$1 and status in('nomre','yeni','admin','qebul') returning id`, [tok(b.token)]); await log(o.id, 'Müştəri sifarişi ləğv etdi'); await tell(o.id, 'usta', (_, h) => `${h}: müştəri sifarişi ləğv etdi.`); },
  async star(b) { const n = int(b.star, 1, 5, '1–5 arası seçin.'), rv = str(b.text || '', 0, 500, 'Rəy çox uzundur.'); const o = await move(`update orders set star=$2, review=nullif($3,'') where token=$1 and status='bitdi' and star is null returning id`, [tok(b.token), n, rv]); await log(o.id, `Müştəri ${n}/5 verdi`); },
  async comp(b) { const t = str(b.text, 3, 1000, 'Problemi yazın.'); const o = await move(`update orders set comp=$2, comp_at=now() where token=$1 and status='bitdi' and comp is null and finished > now() - interval '30 days' returning id`, [tok(b.token), t], 'Şikayət artıq göndərilib və ya 30 günlük zəmanət bitib.'); await log(o.id, 'Müştəri şikayət göndərdi'); await tell(o.id, 'admin', (_, h) => `${h}: yeni şikayət. 24 saat ərzində cavab verin.`); },
  async contact(b, { ip }) {
    if (!strong) throw new Bad('Əlaqə forması hələ açılmayıb.', 403);
    const name = str(b.name, 2, 60, 'Adınızı yazın.'), c = str(b.contact, 5, 100, 'Telefon və ya e-poçt yazın.'), t = str(b.text, 5, 2000, 'Mesajınızı yazın.');
    await limit('msg:' + ip, 5, 60); await hit('msg:' + ip); await q(`insert into messages(name,contact,text) values($1,$2,$3)`, [name, c, t]); await sayAdmins('Saytdan yeni mesaj gəldi.');
  },

  /* Müştəri usta profillərinə və rəylərə baxıb seçir. Pro profillər yuxarıda */
  async ustas() {
    if (!strong) return { list: [] };
    const l = await q(`select u.id,u.name,u.skills,u.areas,u.exp,u.bio,u.online,${PRO} as pro,${RATING} as rating,(select count(*)::int from orders r where r.usta=u.id and r.status='bitdi' and r.area<>99) as jobs,(select coalesce(jsonb_agg(jsonb_build_object('star',x.star,'text',x.review)),'[]') from (select star,review from orders r where r.usta=u.id and r.review is not null and not r.review_hide order by r.finished desc limit 5) x) as reviews from ustas u where u.status='active' order by ${PRO} desc, ${RATING} desc nulls last, u.exp desc limit 200`);
    return { list: l.map(u => ({ ...u, name: short(u.name) })) };
  },
  async plusReq(b, { ip }) { if (!strong) throw new Bad('FixPass Plus tezliklə açılacaq.', 403); const name = str(b.name, 2, 60, 'Adınızı yazın.'), tel = phone(b.tel), y = b.year ? 'illik, 45 AZN' : 'aylıq, 5 AZN'; await limit('msg:' + ip, 5, 60); await hit('msg:' + ip); await q(`insert into messages(name,contact,text) values($1,$2,$3)`, [name, '+' + tel, 'FixPass Plus istəyir: ' + y]); await sayAdmins('Yeni FixPass Plus müraciəti.'); },
  async proReq(b, { req }) { const u = await asUsta(req); await limit('pro:' + u.id, 1, 1440); await hit('pro:' + u.id); await q(`insert into messages(name,contact,text) values($1,$2,$3)`, [u.name, '+' + u.tel, 'Pro profil istəyir: ayda 15 AZN']); await sayAdmins(`${u.name} Pro profil istəyir.`); },

  async register(b, { ip, res }) {
    const name = str(b.name, 3, 80, 'Ad və soyadı yazın.'), tel = phone(b.tel), pass = str(b.pass, 8, 100, 'Parol ən az 8 simvol olmalıdır.'), exp = int(b.exp, 0, 60, 'Təcrübəni il ilə yazın.'), sk = list(b.skills, 6, 'Ən azı bir ixtisas seçin.'), ar = list(b.areas, 12, 'Ən azı bir rayon seçin.');
    await limit('reg:' + ip, 5, 60); await hit('reg:' + ip);
    const h = hash(pass), r = await q(`insert into ustas(name,tel,pass,skills,areas,exp) values($1,$2,$3,$4::jsonb,$5::jsonb,$6) on conflict do nothing returning id`, [name, tel, h, sk, ar, exp]);
    if (!r.length) throw new Bad('Bu nömrə artıq qeydiyyatdadır. Daxil olun.', 409);
    res.setHeader('Set-Cookie', cookie('usta', r[0].id, h, 30));
  },
  async login(b, { ip, res }) {
    const tel = phone(b.tel), k = ['in:' + ip, 'intel:' + tel]; await limit(k[0], 20, 15); await limit(k[1], 8, 15);
    const u = (await q(`select id,pass,status from ustas where tel=$1`, [tel]))[0];
    if (!verify(String(b.pass || '').slice(0, 100).trim(), u?.pass) || !u?.pass) { await hit(k[0]); await hit(k[1]); throw new Bad('Nömrə və ya parol səhvdir.', 401); }
    res.setHeader('Set-Cookie', cookie('usta', u.id, u.pass, 30));
  },
  async logout(b, { res }) { res.setHeader('Set-Cookie', [clear('usta'), clear('admin')]); },
  async me(b, { req }) {
    const u = await asUsta(req, false); const link = u.chat ? '' : await tgLink(ucode(u)); if (u.status !== 'active') return { me: ustaView(u), link };
    await expire();
    const calls = await q(`select o.id,o.svc,o.area,o.prob,o.whn,${ms('o.created')} as created,o.plus,o.perk,o.want is not null as want,exists(select 1 from photos p where p.order_id=o.id) as photo from orders o, ustas u where u.id=$1 and o.status='yeni' and ${FIT} order by (o.plus and o.whn='Təcili') desc, o.created`, [u.id]);
    const jobs = await q(`select o.id,o.svc,o.area,o.prob,o.whn,o.name,o.tel,o.status,o.est,o.price,o.disc,o.used,o.nprice,o.nnote,o.comp,o.warr,o.perk,exists(select 1 from photos p where p.order_id=o.id) as photo from orders o where o.usta=$1 and (o.status in('qebul','qiymet','isde','elave') or (o.warr='gedir' and not o.comp_done)) order by o.created`, [u.id]);
    const done = await q(`select o.id,o.svc,o.price,o.rate,o.star,${ms('o.finished')} as finished from orders o where o.usta=$1 and o.status='bitdi' order by o.finished desc limit 200`, [u.id]);
    return { me: ustaView(u), link, calls, jobs, done, debt: r2((await q(`select (${DEBT})::float8 as d from ustas u where u.id=$1`, [u.id]))[0].d), pend: r2((await q(`select ${PEND} as d from ustas u where u.id=$1`, [u.id]))[0].d), now: Date.now() };
  },
  async take(b, { req }) {
    const u = await asUsta(req), est = money(b.est), id = ID(b.id);
    await move(`update orders o set status='qebul', usta=u.id, est=$3 from ustas u where o.id=$1 and u.id=$2 and o.status='yeni' and o.created > now() - ${WAIT} and ${FIT} returning o.id`, [id, u.id, est], 'Bu çağırışı artıq başqa usta götürüb və ya vaxtı bitib.');
    await log(id, `${u.name} qəbul etdi, təxmini ${azn(est)}`); await tell(id, 'musteri', (o, h) => `${h}: ustanız ${o.uname}. Təxmini qiymət ${azn(est)}. Usta sizə zəng edəcək.`);
  },
  async pass(b, { req }) { const u = await asUsta(req), id = ID(b.id); if ((await q(`insert into passes(order_id,usta_id) select id,$2::int from orders where id=$1 and status='yeni' on conflict do nothing returning order_id`, [id, u.id])).length) { await log(id, `${u.name} imtina etdi`); await dispatch(id); } },
  async price(b, { req }) { const u = await asUsta(req), p = money(b.price), id = ID(b.id); await move(`select id from orders where id=$1 and usta=$2 and status in('qebul','qiymet')`, [id, u.id]); const pay = await setPrice(id, p, 'qiymet'); await log(id, `Usta yekun qiymət göndərdi: ${azn(p)}`); await tell(id, 'musteri', (_, h) => `${h}: yekun qiymət ${azn(p)}${pay < p ? `, endirimlə ödəyəcəyiniz ${azn(pay)}` : ''}. Təsdiqləməsəniz, iş başlamayacaq.`); },
  async finish(b, { req }) { const u = await asUsta(req), id = ID(b.id); await move(`update orders set status='bitdi', finished=now(), rate=$3, cb=least(round(((price-disc-used)*$4::float8/100)::numeric,2)::float8, case when $5::float8>0 then $5::float8 else 1e9 end) where id=$1 and usta=$2 and status='isde' returning id`, [id, u.id, u.eff, (await rules()).cash, (await rules()).cap]); await bonus(id); await log(id, 'İş tamamlandı, 30 günlük zəmanət başladı'); await tell(id, 'musteri', (_, h) => `${h}: iş tamamlandı. 30 gün zəmanət var. Ustanı qiymətləndirin.`); },
  async release(b, { req }) {
    const u = await asUsta(req), id = ID(b.id), why = str(b.why, 3, 200, 'Səbəbi yazın.');
    await move(`update orders set status='yeni', usta=null, want=null, est=null, price=null, disc=0, used=0, created=now() where id=$1 and usta=$2 and status in('qebul','qiymet') returning id`, [id, u.id]);
    await q(`insert into passes(order_id,usta_id) values($1,$2) on conflict do nothing`, [id, u.id]); await log(id, `${u.name} işi qaytardı: ${why}`);
    await tell(id, 'musteri', (_, h) => `${h}: ustanız gələ bilmir, yeni usta axtarırıq.`); await tell(id, 'admin', (_, h) => `${h}: ${u.name} işi qaytardı. Səbəb: ${why}`); await dispatch(id, true);
  },
  async extra(b, { req }) {
    const u = await asUsta(req), id = ID(b.id), p = money(b.price), note = str(b.note, 3, 300, 'Əlavə işi yazın.');
    await move(`update orders set status='elave', nprice=$3, nnote=$4 where id=$1 and usta=$2 and status='isde' and price<$3 returning id`, [id, u.id, p, note], 'Yeni ümumi qiymət əvvəlkindən çox olmalıdır.');
    await log(id, `Usta əlavə iş təklif etdi: ${note}, ümumi ${azn(p)}`); await tell(id, 'musteri', (_, h) => `${h}: usta əlavə iş tapdı: ${note}. Yeni ümumi qiymət ${azn(p)}. Təsdiqləyin və ya imtina edin.`);
  },
  async warrDone(b, { req }) { const u = await asUsta(req), id = ID(b.id); await move(`update orders set warr='duzeldi' where id=$1 and usta=$2 and warr='gedir' and not comp_done returning id`, [id, u.id]); await log(id, 'Usta zəmanət təmirini bitirdi'); await tell(id, 'musteri', (_, h) => `${h}: usta zəmanət təmirini bitirdi. Problem həll olubsa, təsdiqləyin.`); },
  async profile(b, { req }) { const u = await asUsta(req); await q(`update ustas set skills=$2::jsonb, areas=$3::jsonb, online=$4::boolean, bio=$5 where id=$1`, [u.id, list(b.skills, 6, 'Ən azı bir ixtisas qalmalıdır.'), list(b.areas, 12, 'Ən azı bir rayon qalmalıdır.'), String(!!b.online), b.bio === undefined ? u.bio : str(b.bio, 0, 600, 'Mətn çox uzundur.')]); },
  async deleteMe(b, { req, res }) {
    const u = await asUsta(req, false);
    if ((await q(`select 1 as x from orders where usta=$1 and (status in('qebul','qiymet','isde','elave') or (warr='gedir' and not comp_done)) limit 1`, [u.id])).length) throw new Bad('Əvvəlcə aktiv işləri bitirin.', 409);
    await q(`update ustas set name='Silinmiş usta', bio='', tel=null, pass=null, chat=null, status='deleted', online=false where id=$1`, [u.id]);
    await q(`update log set text=replace(text,$1,'Usta') where text like '%'||$1||'%'`, [u.name]); res.setHeader('Set-Cookie', clear('usta'));
  },

  async adminLogin(b, { ip, res }) {
    needAdmin();
    await limit('ad:' + ip, 8, 15); await limit('ad:all', 40, 15);
    const lg = String(b.login || '').trim().toLowerCase().slice(0, 40);
    if (lg) {
      const a = (await q(`select id,pass from admins where login=$1 and active`, [lg]))[0];
      if (!verify(String(b.pass || '').slice(0, 100).trim(), a?.pass) || !a) { await hit('ad:' + ip); await hit('ad:all'); throw new Bad('Giriş adı və ya parol səhvdir.', 401); }
      res.setHeader('Set-Cookie', cookie('admin', a.id, a.pass, 7)); return;
    }
    if (!same(String(b.pass || ''), ADMIN)) { await hit('ad:' + ip); await hit('ad:all'); throw new Bad('Parol səhvdir.', 401); }
    res.setHeader('Set-Cookie', cookie('admin', 0, ADMIN, 7));
  },
  async admin(b, { req }) {
    const adm = await asAdmin(req); await setupBot(req.headers['x-forwarded-host'] || req.headers.host); await expire(); await tidy();
    const find = String(b.find || '').trim().slice(0, 60), max = Math.min(2000, Math.max(50, Number(b.max) || 100)), dg = find.replace(/\D/g, '').replace(/^0/, '');
    const orders = await q(`select o.id,o.perk,o.plus,o.want,o.review,o.review_hide,o.disc_ok,o.disc,o.used,o.cb,o.nprice,o.nnote,o.warr,exists(select 1 from photos p where p.order_id=o.id) as photo,o.svc,o.area,o.prob,o.whn,o.name,o.tel,o.tel_ok,o.status,o.usta,o.est,o.price,o.rate,o.star,o.comp,o.comp_done,${ms('o.comp_at')} as comp_at,${ms('o.created')} as created,${ms('o.finished')} as finished,(select coalesce(jsonb_agg(jsonb_build_array(${ms('l.at')},l.text) order by l.id),'[]') from log l where l.order_id=o.id) as log from orders o where o.area<>99 and ($1='' or o.id::text=$2 or o.name ilike '%'||$1||'%' or o.prob ilike '%'||$1||'%' or (length($3)>=4 and o.tel like '%'||$3||'%')) order by o.id desc limit $4::int`, [find, find.replace('#', ''), dg, max]);
    const cnt = (await q(`select count(*) filter (where status not in('bitdi','legv'))::int as act, count(*) filter (where status in('admin','nomre'))::int as need, count(*)::int as total from orders where area<>99`))[0];
    const team = adm.id ? [] : await q(`select id,name,login,active from admins order by id`);
    const ustas = await q(`select u.id,u.name,u.tel,u.skills,u.areas,u.exp,u.status,u.online,u.checks,u.tel_ok,u.chat is not null as tg,u.rate,${RATE} as eff,${RATING} as rating,(${DEBT})::float8 as debt,${PEND} as pend,${PRO} as pro,${ms('u.pro_until')} as pro_until,${ms('u.created')} as created from ustas u where status<>'deleted' order by (status='pending') desc, id desc`);
    const t = (await q(`select coalesce(sum(price),0)::float8 as sum, coalesce(sum(price*rate),0)::float8 as fee, coalesce(sum(disc+used),0)::float8 as disc from orders where status='bitdi' and area<>99`))[0], st = await A.status();
    const messages = await q(`select id,name,contact,text,done,${ms('created')} as created from messages order by done, id desc limit 200`);
    const members = await q(`select tel,name,${ms('until')} as until,until>now() as active,${ms('checkup')} as checkup,checkup is null or checkup<now()-interval '1 year' as can from members order by until desc limit 300`), ext = (await q(`select (select coalesce(sum(paid),0)::float8 from members) as plus,(select coalesce(sum(pro_paid),0)::float8 from ustas) as pro,(select count(*)::int from orders where status='bitdi' and area<>99)*0.5 as fund`))[0];
    return { orders, ustas, messages, members, ext, cnt, team, owner: !adm.id, rules: st.rules, prices: st.prices, total: t, open: st.open, info: st.info, legal: st.legal, test: !strong, bot: BOT ? await getS('bot') || 'xeta' : '', botLink: await tgLink(acode()), admins: (await q(`select count(*)::int as n from adminchats`))[0].n, now: Date.now() };
  },
  async testOrder(b, { req, ip }) { const adm = await asAdmin(req); return A.order({ ...b, name: 'Sınaq müştəri', tel: '0500000000', whn: 'Bu gün' }, { ip, test: true }); },
  async setOpen(b, { req }) { const adm = await asAdmin(req, true); if (b.open && !strong) throw new Bad('Sayt sınaq rejimindədir. Sifarişləri hamıya açmaq üçün əvvəlcə admin parolunu ən azı 12 simvol edin.', 409); if (b.open && !(await q(`select 1 as x from ustas where status='active' limit 1`)).length) throw new Bad('Əvvəlcə ən azı bir ustanı yoxlayıb təsdiqləyin.', 409); if (b.open) { const i = (await A.status()).info; if (!i.email && !i.phone) throw new Bad('Əvvəlcə Ayarlar bölməsində əlaqə telefonu və ya e-poçt yazın.', 409); } await q(`insert into settings(key,value) values('open',$1) on conflict(key) do update set value=excluded.value`, [b.open ? '1' : '0']); },
  async assign(b, { req }) { const adm = await asAdmin(req); const id = ID(b.id), u = (await q(`select id,name from ustas where id=$1 and status='active'`, [ID(b.usta)]))[0]; if (!u) throw new Bad('Usta tapılmadı.'); const old = (await q(`select u.chat from orders o join ustas u on u.id=o.usta where o.id=$1`, [id]))[0]; await move(`update orders set status='qebul', usta=$2, est=null, price=null, disc=0, used=0 where id=$1 and status in('yeni','admin','qebul','qiymet') and usta is distinct from $2 returning id`, [id, u.id]); if (old?.chat) await say(old.chat, `#${id} sifarişi başqa ustaya verildi.`); await log(id, `${adm.name} ${u.name} ustanı təyin etdi`); await tell(id, 'usta', (_, h) => `${h}: admin bu işi sizə təyin etdi. Müştəriyə zəng edin.`); await tell(id, 'musteri', (o, h) => `${h}: ustanız ${o.uname}. Sizə zəng edəcək.`); },
  async confirmTel(b, { req }) { const adm = await asAdmin(req); const id = ID(b.id); if (!await confirm(id, adm.name + ' nömrəni zənglə təsdiqlədi')) throw new Bad('Sifarişin vəziyyəti dəyişib.', 409); await q(`update orders set tel_ok=true where id=$1`, [id]); },
  async info(b, { req }) {
    const adm = await asAdmin(req, true); const i = {}; for (const k of ['company', 'voen', 'address', 'phone', 'email']) i[k] = str(b[k] || '', 0, 200, 'Mətn çox uzundur.');
    if (i.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.email)) throw new Bad('E-poçt düzgün deyil.'); if (i.voen && !/^\d{10}$/.test(i.voen)) throw new Bad('VÖEN 10 rəqəmdir.');
    await setS('info', JSON.stringify(i)); await setS('legal', b.legal ? '1' : '0');
  },
  async warrSend(b, { req }) { const adm = await asAdmin(req), id = ID(b.id); await move(`update orders set warr='gedir' where id=$1 and comp is not null and not comp_done and warr is null returning id`, [id]); await log(id, adm.name + ' ustanı zəmanət təmirinə göndərdi'); await tell(id, 'usta', (_, h) => `${h}: zəmanət təmiri lazımdır. Müştəriyə zəng edin.`); await tell(id, 'musteri', (_, h) => `${h}: şikayətiniz qəbul olundu, usta zəmanət təmirinə gələcək.`); },
  async link(b, { req }) { await asAdmin(req); return { path: 'izle.html#' + (await move(`select token from orders where id=$1`, [ID(b.id)])).token }; },
  async pay(b, { req }) { const adm = await asAdmin(req), v = r2(Number(b.amount)); if (!v || Math.abs(v) > 10000) throw new Bad('Məbləği yazın.'); await q(`insert into payments(usta_id,amount,by_name) select id,$2::float8,$3 from ustas where id=$1`, [ID(b.id), v, adm.name]); },
  async payments(b, { req }) { await asAdmin(req); return { rows: await q(`select amount,by_name,${ms('created')} as created from payments where usta_id=$1 order by id desc limit 50`, [ID(b.id)]) }; },
  async setRules(b, { req }) {
    await asAdmin(req, true); const n = (v, m) => { v = Number(v); if (!(v >= 0 && v <= m)) throw new Bad('Rəqəmləri yoxlayın.'); return v; };
    await setS('rules', JSON.stringify({ first: n(b.first, 50), cash: n(b.cash, 50), cap: n(b.cap, 1000), plus: n(b.plus, 50), ref: n(b.ref, 100) }));
  },
  async setPrices(b, { req }) {
    await asAdmin(req, true); const rows = String(b.text || '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 60).map(l => { const m = l.match(/^(.{2,80}?)[\s:,;]+(\d{1,5})\s*[-–—,;]\s*(\d{1,5})$/); if (!m || +m[2] > +m[3]) throw new Bad(`Bu sətir düzgün deyil: “${l.slice(0, 60)}”. Belə yazın: Kran dəyişmək: 20-35`); return [m[1], +m[2], +m[3]]; });
    await setS('prices', JSON.stringify(rows));
  },
  async discOk(b, { req }) { const adm = await asAdmin(req), id = ID(b.id); await move(`update orders set disc_ok=true where id=$1 and status='bitdi' and not disc_ok returning id`, [id]); await log(id, adm.name + ' endirim ödənişini təsdiqlədi'); },
  async reviewHide(b, { req }) { const adm = await asAdmin(req), id = ID(b.id); await move(`update orders set review_hide=not review_hide where id=$1 and review is not null returning id`, [id]); await log(id, adm.name + ' rəyin görünməsini dəyişdi'); },
  /* Ödəniş alınandan sonra admin aktivləşdirir. Müddət bitməyibsə, üstünə əlavə olunur */
  async plusAdd(b, { req }) { await asAdmin(req); const tel = phone(b.tel), name = str(b.name, 2, 60, 'Adı yazın.'), m = b.year ? 12 : 1, sum = b.year ? 45 : 5; await q(`insert into members(tel,name,until,paid) values($1,$2,now()+make_interval(months=>$3::int),$4) on conflict(tel) do update set name=excluded.name, until=greatest(members.until,now())+make_interval(months=>$3::int), paid=members.paid+excluded.paid`, [tel, name, m, sum]); },
  async plusCheck(b, { req }) { await asAdmin(req); await move(`update members set checkup=now() where tel=$1 and until>now() and (checkup is null or checkup<now()-interval '1 year') returning tel`, [phone(b.tel)], 'Bu il baxış artıq istifadə olunub və ya üzvlük bitib.'); },
  async proAdd(b, { req }) { await asAdmin(req); await move(`update ustas set pro_until=greatest(coalesce(pro_until,now()),now())+interval '1 month', pro_paid=pro_paid+15 where id=$1 and status='active' returning id`, [ID(b.id)], 'Usta aktiv deyil.'); },
  async teamAdd(b, { req }) { await asAdmin(req, true); const name = str(b.name, 2, 40, 'Ad yazın.'), login = str(b.login, 3, 30, 'Giriş adı ən az 3 simvol olmalıdır.').toLowerCase(); if (!/^[a-z0-9._-]+$/.test(login)) throw new Bad('Giriş adında yalnız a–z, rəqəm, nöqtə və tire olsun.'); const pass = randomBytes(9).toString('base64url'); if (!(await q(`insert into admins(name,login,pass) values($1,$2,$3) on conflict do nothing returning id`, [name, login, hash(pass)])).length) throw new Bad('Bu giriş adı var.', 409); return { login, pass }; },
  async teamOff(b, { req }) { await asAdmin(req, true); await q(`update admins set active=not active where id=$1`, [ID(b.id)]); },
  async stats(b, { req }) {
    await asAdmin(req);
    return { days: await q(`select to_char(g,'DD.MM') as d, coalesce((select n from visits v where v.day=g::date and k='visit'),0) as visit, coalesce((select n from visits v where v.day=g::date and k='form'),0) as form, (select count(*)::int from orders o where o.area<>99 and o.tel<>'994500000000' and exists(select 1 from log l where l.order_id=o.id and l.text='Sifariş yaradıldı' and l.at::date=g::date)) as orders, (select count(*)::int from orders o where o.area<>99 and o.tel<>'994500000000' and o.finished::date=g::date) as done from generate_series(current_date-29,current_date,interval '1 day') g order by g`) };
  },
  /* Parollar, sessiya açarı və Telegram identifikatorları nüsxəyə düşmür */
  async exportAll(b, { req }) {
    await asAdmin(req, true); const pick = { orders: 'id,svc,area,prob,whn,name,tel,status,usta,est,price,disc,used,cb,rate,star,comp,comp_done,warr,created,finished', ustas: 'id,name,tel,skills,areas,exp,rate,checks,status,approved,created', payments: 'id,usta_id,amount,by_name,created', log: 'order_id,at,text', messages: 'id,name,contact,text,done,created', members: 'tel,name,until,checkup,paid', credits: 'tel,amount,note,order_id,created', visits: 'day,k,n' }, out = { at: new Date().toISOString() };
    for (const t in pick) out[t] = await q(`select ${pick[t]} from ${t}${t === 'orders' ? ' where area<>99' : ''}`); return out;
  },
  async msg(b, { req }) { const adm = await asAdmin(req); if (b.del) await q(`delete from messages where id=$1`, [ID(b.id)]); else await q(`update messages set done=true where id=$1`, [ID(b.id)]); },
  /* Canlı sistemin tam yoxlanması: müvəqqəti usta və sifariş yaradır, bütün yolu keçir, sonra silir */
  async selfTest(b, { req }) {
    const adm = await asAdmin(req, true); const steps = []; let uid, oid, name = '';
    const ck = {}; const res = { setHeader: (k, v) => { ck.v = [].concat(v)[0].split(';')[0]; } }, ctx = () => ({ req: { headers: { cookie: ck.v } }, res, ip: 'self' + Date.now() });
    const step = async (t, f) => { name = t; await f(); steps.push({ t, ok: true }); }, must = (c, m) => { if (!c) throw new Error(m); };
    let t; const track = async s => must((await A.track({ token: t })).order.status === s, 'vəziyyət ' + s + ' deyil'), pw = randomBytes(12).toString('hex'), tel = '99400' + String(1e6 + randomBytes(4).readUInt32BE() % 8999999);
    try {
      await step('Usta qeydiyyatı', async () => { await A.register({ name: 'Sistem yoxlaması', tel, pass: pw, exp: 1, skills: [0], areas: [0] }, ctx()); uid = (await A.me({}, ctx())).me.id; });
      await step('Parolla giriş', async () => { await A.login({ tel, pass: pw }, ctx()); must((await A.me({}, ctx())).me.status === 'pending', 'yoxlama gözləmir'); });
      await step('Admin təsdiqi', async () => { await A.checks({ id: uid, checks: [0, 1, 2, 3, 4] }, { req }); await A.approve({ id: uid }, { req }); await q(`update ustas set areas='[99]' where id=$1`, [uid]); });
      await step('Sifariş və ustaya çatması', async () => { const o = await A.order({ svc: 0, prob: 'Sistem yoxlaması', whn: 'Bu gün', name: 'Sistem', tel: '0500000000' }, { ip: 'self', test: true, self: true }); t = o.token; oid = o.id; const m = await A.me({}, ctx()); must(m.calls.some(c => c.id === oid), 'çağırış ustada görünmür'); must(!('tel' in m.calls[0]), 'nömrə vaxtından əvvəl görünür'); });
      await step('Ustanın qəbulu', async () => { await A.take({ id: oid, est: 40 }, ctx()); await track('qebul'); });
      await step('Yekun qiymət və müştərinin təsdiqi', async () => { await A.price({ id: oid, price: 45 }, ctx()); await track('qiymet'); await A.yes({ token: t }); await track('isde'); });
      await step('İşin bitməsi və qazanc', async () => { await A.extra({ id: oid, price: 50, note: 'Sınaq' }, ctx()); await A.extraNo({ token: t }); await A.finish({ id: oid }, ctx()); await track('bitdi'); const d = (await A.me({}, ctx())).done[0]; must(d.price === 45 && d.rate === 0, 'hesab düzgün deyil'); });
      await step('Qiymətləndirmə və şikayət', async () => { await A.star({ token: t, star: 5 }); await A.comp({ token: t, text: 'Sistem yoxlaması' }); await A.solve({ id: oid }, { req }); });
      if (BOT) await step('Telegram bot', async () => { const w = await tgCall('getWebhookInfo', {}); must(w?.ok && w.result.url.endsWith('/api/tg'), 'bot qoşulmayıb'); must(!w.result.last_error_message || Date.now() / 1000 - w.result.last_error_date > 600, w.result.last_error_message); });
    } catch (e) { steps.push({ t: name, ok: false, e: e instanceof Bad ? e.message : String(e.message).slice(0, 200) }); }
    if (oid) { for (const x of ['log', 'passes']) await q(`delete from ${x} where order_id=$1`, [oid]); await q(`delete from orders where id=$1 and area=99`, [oid]); }
    if (uid) await q(`delete from ustas where id=$1`, [uid]);
    return { steps };
  },
  async drop(b, { req }) { const adm = await asAdmin(req); const id = ID(b.id); await move(`update orders set status='legv' where id=$1 and status not in('bitdi','legv') returning id`, [id]); await log(id, adm.name + ' sifarişi ləğv etdi'); await tell(id, 'usta', (_, h) => `${h}: sifariş ləğv edildi.`); await tell(id, 'musteri', (_, h) => `${h}: sifariş ləğv edildi.`); },
  async checks(b, { req }) { const adm = await asAdmin(req); const c = Array.isArray(b.checks) ? [...new Set(b.checks.map(Number))].filter(x => Number.isInteger(x) && x >= 0 && x < 5) : []; await q(`update ustas set checks=$2::jsonb where id=$1`, [ID(b.id), JSON.stringify(c)]); },
  async approve(b, { req }) { const adm = await asAdmin(req); await move(`update ustas set status='active', approved=coalesce(approved,now()) where id=$1 and status in('pending','blocked') and jsonb_array_length(checks)=5 returning id`, [ID(b.id)], 'Əvvəlcə 5 yoxlamanı tamamlayın.'); },
  async block(b, { req }) { const adm = await asAdmin(req); await move(`update ustas set status='blocked' where id=$1 and status='active' returning id`, [ID(b.id)]); },
  async rate(b, { req }) { const adm = await asAdmin(req); const r = b.rate === null ? null : Number(b.rate); if (r === null) await q(`update ustas set rate=null where id=$1`, [ID(b.id)]); else if (r === .12 || r === .15) await q(`update ustas set rate=$2 where id=$1`, [ID(b.id), r]); else throw new Bad('Komissiya düzgün deyil.'); },
  async resetPass(b, { req }) { const adm = await asAdmin(req); const p = randomBytes(6).toString('base64url'); await move(`update ustas set pass=$2 where id=$1 and status<>'deleted' returning id`, [ID(b.id), hash(p)]); return { pass: p }; },
  async solve(b, { req }) { const adm = await asAdmin(req); const id = ID(b.id); await move(`update orders set comp_done=true where id=$1 and comp is not null and not comp_done returning id`, [id]); await log(id, adm.name + ' şikayəti bağladı'); },
  async wipe(b, { req }) { const adm = await asAdmin(req); const id = ID(b.id); await move(`update orders set name='Silinib', tel='', chat=null, prob='Silinib', comp=case when comp is null then null else 'Silinib' end where id=$1 and status in('bitdi','legv') returning id`, [id], 'Yalnız bitmiş sifarişin məlumatı silinə bilər.'); await q(`delete from photos where order_id=$1`, [id]); await log(id, adm.name + ' müştəri məlumatını sildi'); },
};

export default async function handler(req, res) {
  const send = (c, o) => { res.statusCode = c; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(o)); };
  try {
    if (req.method !== 'POST' || !(req.headers['content-type'] || '').startsWith('application/json')) return send(405, { error: 'Yalnız POST.' });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (!Object.hasOwn(A, b.action)) return send(400, { error: 'Naməlum əməliyyat.' });
    if (!sql) return b.action === 'status' ? send(200, { ready: false, open: false }) : send(503, { error: 'Baza hələ qoşulmayıb.' });
    await init();
    const raw = req.headers['x-real-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || '?';
    const ip = createHmac('sha256', secret).update(raw).digest('hex').slice(0, 24);
    send(200, (await A[b.action](b, { req, res, ip })) || { ok: true });
  } catch (e) {
    if (e instanceof Bad) return send(e.code, { error: e.message });
    console.error('api', e?.message); send(500, { error: 'Serverdə xəta oldu. Bir az sonra yenidən yoxlayın.' });
  }
}
