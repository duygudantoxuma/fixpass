// FixPass server: bütün əməliyyatlar POST /api/app {action, ...}
// Vercel ayarları: DATABASE_URL (Neon), ADMIN_PASSWORD
// Parol 6-11 simvol: sınaq rejimi (sayt yeni sistemi hamıya göstərmir, sifariş qəbulu açılmır). 12+ simvol: tam rejim
import { neon } from '@neondatabase/serverless';
import { randomBytes, scryptSync, timingSafeEqual, createHmac, createHash } from 'node:crypto';

const URL_ = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
const ADMIN = process.env.ADMIN_PASSWORD || '';
const adminOk = ADMIN.length >= 6, strong = ADMIN.length >= 12;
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
let secret;
async function init() {
  if (secret) return;
  const t = await q(`select to_regclass('settings') is not null as ok`);
  const done = t[0].ok && (await q(`select 1 as x from settings where key='schema'`)).length;
  if (!done) for (const s of SCHEMA) await q(s);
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
  const s = read(req, 'usta'); const u = s && (await q(`select u.*, ${RATE} as eff from ustas u where id=$1`, [s.id]))[0];
  if (!u || !u.pass || !same(s.sig, sign(s.body, u.pass))) throw new Bad('Daxil olun.', 401);
  if (active && u.status !== 'active') throw new Bad('Hesabınız aktiv deyil.', 403);
  return u;
}
// Parol uyğun deyilsə, giriş tam bağlıdır; səbəb admin səhifəsində yazılır
function needAdmin() { if (!adminOk) throw new Bad(ADMIN ? 'ADMIN_PASSWORD 6 simvoldan qısadır. Vercel-də daha uzun parol yazın və saytı yenidən deploy edin.' : 'ADMIN_PASSWORD bu saytda tapılmadı. Vercel-də Production üçün əlavə edin və yenidən deploy edin.', 503); }
function asAdmin(req) { needAdmin(); const s = read(req, 'admin'); if (!s || !same(s.sig, sign(s.body, ADMIN))) throw new Bad('Daxil olun.', 401); }

const expire = async () => { const r = await q(`update orders set status='admin' where status='yeni' and created < now() - ${WAIT} returning id`); for (const o of r) await log(o.id, '10 dəqiqəyə götürən olmadı, adminə düşdü'); };
const FIT = `u.status='active' and u.online and u.skills @> to_jsonb(o.svc) and u.areas @> to_jsonb(o.area) and not exists(select 1 from passes p where p.order_id=o.id and p.usta_id=u.id)`;
async function dispatch(id) {
  const n = (await q(`select count(*)::int as n from ustas u, orders o where o.id=$1 and ${FIT}`, [id]))[0].n;
  if (!n && (await q(`update orders set status='admin' where id=$1 and status='yeni' returning id`, [id])).length) await log(id, 'Uyğun usta tapılmadı, adminə düşdü');
  return n;
}
const RATING = `(select round(avg(star),1)::float8 from orders r where r.usta=u.id and r.star is not null)`;
/* Şərtli dəyişiklik: status uyğun deyilsə, heç nə dəyişmir */
async function move(text, params, msg) { const r = await q(text, params); if (!r.length) throw new Bad(msg || 'Sifarişin vəziyyəti dəyişib. Səhifəni yeniləyin.', 409); return r[0]; }
const tok = v => str(v, 20, 60, 'Link düzgün deyil.');
const ID = v => int(v, 1, 2e9, 'Sifariş tapılmadı.');
const ustaView = u => ({ id: u.id, name: u.name, tel: u.tel, skills: u.skills, areas: u.areas, exp: u.exp, status: u.status, online: u.online, rate: u.eff });

/* ---------- əməliyyatlar ---------- */
const A = {
  async status() { const o = await q(`select value from settings where key='open'`); return { ready: strong, open: strong && o[0]?.value === '1' }; },

  async order(b, { ip, test }) {
    if (!test && !(await A.status()).open) throw new Bad('Sifariş qəbulu hələ açılmayıb.', 403);
    const svc = int(b.svc, 0, 7, 'Xidməti seçin.'), area = int(b.area, 0, 11, 'Rayonu seçin.'), prob = str(b.prob, 3, 1000, 'Problemi yazın.'), whn = str(b.whn, 2, 60, 'Vaxtı seçin.'), name = str(b.name, 2, 60, 'Adınızı yazın.'), tel = phone(b.tel);
    if (!test) { await limit('order:' + ip, 5, 60); await limit('ordertel:' + tel, 5, 60); await hit('order:' + ip); await hit('ordertel:' + tel); }
    const token = randomBytes(18).toString('base64url');
    const { id } = (await q(`insert into orders(token,svc,area,prob,whn,name,tel) values($1,$2,$3,$4,$5,$6,$7) returning id`, [token, svc, area, prob, whn, name, tel]))[0];
    await log(id, 'Sifariş yaradıldı'); await dispatch(id); return { token, id };
  },
  async track(b) {
    await expire();
    const o = (await q(`select o.id,o.svc,o.area,o.prob,o.whn,o.status,o.est,o.price,o.star,o.comp,o.comp_done,${ms('o.created')} as created,${ms('o.finished')} as finished,u.name as usta,u.exp,${RATING} as rating from orders o left join ustas u on u.id=o.usta where o.token=$1`, [tok(b.token)]))[0];
    if (!o) throw new Bad('Sifariş tapılmadı.', 404); return { order: o };
  },
  async yes(b) { const o = await move(`update orders set status='isde' where token=$1 and status='qiymet' returning id,price`, [tok(b.token)]); await log(o.id, `Müştəri ${azn(o.price)} qiyməti təsdiqlədi`); },
  async no(b) { const o = await move(`update orders set status='legv' where token=$1 and status='qiymet' returning id`, [tok(b.token)]); await log(o.id, 'Müştəri qiymətlə razılaşmadı'); },
  async cancel(b) { const o = await move(`update orders set status='legv' where token=$1 and status in('yeni','admin','qebul') returning id`, [tok(b.token)]); await log(o.id, 'Müştəri sifarişi ləğv etdi'); },
  async star(b) { const n = int(b.star, 1, 5, '1–5 arası seçin.'); const o = await move(`update orders set star=$2 where token=$1 and status='bitdi' and star is null returning id`, [tok(b.token), n]); await log(o.id, `Müştəri ${n}/5 verdi`); },
  async comp(b) { const t = str(b.text, 3, 1000, 'Problemi yazın.'); const o = await move(`update orders set comp=$2, comp_at=now() where token=$1 and status='bitdi' and comp is null and finished > now() - interval '30 days' returning id`, [tok(b.token), t], 'Şikayət artıq göndərilib və ya 30 günlük zəmanət bitib.'); await log(o.id, 'Müştəri şikayət göndərdi'); },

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
    const u = await asUsta(req, false); if (u.status !== 'active') return { me: ustaView(u) };
    await expire();
    const calls = await q(`select o.id,o.svc,o.area,o.prob,o.whn,${ms('o.created')} as created from orders o, ustas u where u.id=$1 and o.status='yeni' and ${FIT} order by o.created`, [u.id]);
    const jobs = await q(`select o.id,o.svc,o.area,o.prob,o.whn,o.name,o.tel,o.status,o.est,o.price from orders o where o.usta=$1 and o.status in('qebul','qiymet','isde') order by o.created`, [u.id]);
    const done = await q(`select o.id,o.svc,o.price,o.rate,o.star,${ms('o.finished')} as finished from orders o where o.usta=$1 and o.status='bitdi' order by o.finished desc limit 200`, [u.id]);
    return { me: ustaView(u), calls, jobs, done, now: Date.now() };
  },
  async take(b, { req }) {
    const u = await asUsta(req), est = money(b.est), id = ID(b.id);
    await move(`update orders o set status='qebul', usta=u.id, est=$3 from ustas u where o.id=$1 and u.id=$2 and o.status='yeni' and o.created > now() - ${WAIT} and ${FIT} returning o.id`, [id, u.id, est], 'Bu çağırışı artıq başqa usta götürüb və ya vaxtı bitib.');
    await log(id, `${u.name} qəbul etdi, təxmini ${azn(est)}`);
  },
  async pass(b, { req }) { const u = await asUsta(req), id = ID(b.id); if ((await q(`insert into passes(order_id,usta_id) select id,$2::int from orders where id=$1 and status='yeni' on conflict do nothing returning order_id`, [id, u.id])).length) { await log(id, `${u.name} imtina etdi`); await dispatch(id); } },
  async price(b, { req }) { const u = await asUsta(req), p = money(b.price), id = ID(b.id); await move(`update orders set status='qiymet', price=$3 where id=$1 and usta=$2 and status in('qebul','qiymet') returning id`, [id, u.id, p]); await log(id, `Usta yekun qiymət göndərdi: ${azn(p)}`); },
  async finish(b, { req }) { const u = await asUsta(req), id = ID(b.id); await move(`update orders set status='bitdi', finished=now(), rate=$3 where id=$1 and usta=$2 and status='isde' returning id`, [id, u.id, u.eff]); await log(id, 'İş tamamlandı, 30 günlük zəmanət başladı'); },
  async profile(b, { req }) { const u = await asUsta(req); await q(`update ustas set skills=$2::jsonb, areas=$3::jsonb, online=$4::boolean where id=$1`, [u.id, list(b.skills, 6, 'Ən azı bir ixtisas qalmalıdır.'), list(b.areas, 12, 'Ən azı bir rayon qalmalıdır.'), String(!!b.online)]); },
  async deleteMe(b, { req, res }) {
    const u = await asUsta(req, false);
    if ((await q(`select 1 as x from orders where usta=$1 and status in('qebul','qiymet','isde') limit 1`, [u.id])).length) throw new Bad('Əvvəlcə aktiv işləri bitirin.', 409);
    await q(`update ustas set name='Silinmiş usta', tel=null, pass=null, status='deleted', online=false where id=$1`, [u.id]);
    await q(`update log set text=replace(text,$1,'Usta') where text like '%'||$1||'%'`, [u.name]); res.setHeader('Set-Cookie', clear('usta'));
  },

  async adminLogin(b, { ip, res }) {
    needAdmin();
    await limit('ad:' + ip, 8, 15); await limit('ad:all', 40, 15);
    if (!same(String(b.pass || ''), ADMIN)) { await hit('ad:' + ip); await hit('ad:all'); throw new Bad('Parol səhvdir.', 401); }
    res.setHeader('Set-Cookie', cookie('admin', 0, ADMIN, 7));
  },
  async admin(b, { req }) {
    asAdmin(req); await expire();
    const orders = await q(`select o.id,o.svc,o.area,o.prob,o.whn,o.name,o.tel,o.status,o.usta,o.est,o.price,o.rate,o.star,o.comp,o.comp_done,${ms('o.comp_at')} as comp_at,${ms('o.created')} as created,${ms('o.finished')} as finished,(select coalesce(jsonb_agg(jsonb_build_array(${ms('l.at')},l.text) order by l.id),'[]') from log l where l.order_id=o.id) as log from orders o order by o.id desc limit 200`);
    const ustas = await q(`select u.id,u.name,u.tel,u.skills,u.areas,u.exp,u.status,u.online,u.checks,u.rate,${RATE} as eff,${RATING} as rating,${ms('u.created')} as created from ustas u where status<>'deleted' order by (status='pending') desc, id desc`);
    const t = (await q(`select coalesce(sum(price),0)::float8 as sum, coalesce(sum(price*rate),0)::float8 as fee from orders where status='bitdi'`))[0];
    return { orders, ustas, total: t, open: (await A.status()).open, test: !strong, now: Date.now() };
  },
  async testOrder(b, { req, ip }) { asAdmin(req); return A.order({ ...b, name: 'Sınaq müştəri', tel: '0500000000', whn: 'Bu gün' }, { ip, test: true }); },
  async setOpen(b, { req }) { asAdmin(req); if (b.open && !strong) throw new Bad('Sayt sınaq rejimindədir. Sifarişləri hamıya açmaq üçün əvvəlcə admin parolunu ən azı 12 simvol edin.', 409); if (b.open && !(await q(`select 1 as x from ustas where status='active' limit 1`)).length) throw new Bad('Əvvəlcə ən azı bir ustanı yoxlayıb təsdiqləyin.', 409); await q(`insert into settings(key,value) values('open',$1) on conflict(key) do update set value=excluded.value`, [b.open ? '1' : '0']); },
  async assign(b, { req }) { asAdmin(req); const id = ID(b.id), u = (await q(`select id,name from ustas where id=$1 and status='active'`, [ID(b.usta)]))[0]; if (!u) throw new Bad('Usta tapılmadı.'); await move(`update orders set status='qebul', usta=$2 where id=$1 and status in('yeni','admin') returning id`, [id, u.id]); await log(id, `Admin ${u.name} ustanı təyin etdi`); },
  async drop(b, { req }) { asAdmin(req); const id = ID(b.id); await move(`update orders set status='legv' where id=$1 and status not in('bitdi','legv') returning id`, [id]); await log(id, 'Admin sifarişi ləğv etdi'); },
  async checks(b, { req }) { asAdmin(req); const c = Array.isArray(b.checks) ? [...new Set(b.checks.map(Number))].filter(x => Number.isInteger(x) && x >= 0 && x < 5) : []; await q(`update ustas set checks=$2::jsonb where id=$1`, [ID(b.id), JSON.stringify(c)]); },
  async approve(b, { req }) { asAdmin(req); await move(`update ustas set status='active', approved=coalesce(approved,now()) where id=$1 and status in('pending','blocked') and jsonb_array_length(checks)=5 returning id`, [ID(b.id)], 'Əvvəlcə 5 yoxlamanı tamamlayın.'); },
  async block(b, { req }) { asAdmin(req); await move(`update ustas set status='blocked' where id=$1 and status='active' returning id`, [ID(b.id)]); },
  async rate(b, { req }) { asAdmin(req); const r = b.rate === null ? null : Number(b.rate); if (r === null) await q(`update ustas set rate=null where id=$1`, [ID(b.id)]); else if (r === .12 || r === .15) await q(`update ustas set rate=$2 where id=$1`, [ID(b.id), r]); else throw new Bad('Komissiya düzgün deyil.'); },
  async resetPass(b, { req }) { asAdmin(req); const p = randomBytes(6).toString('base64url'); await move(`update ustas set pass=$2 where id=$1 and status<>'deleted' returning id`, [ID(b.id), hash(p)]); return { pass: p }; },
  async solve(b, { req }) { asAdmin(req); const id = ID(b.id); await move(`update orders set comp_done=true where id=$1 and comp is not null and not comp_done returning id`, [id]); await log(id, 'Şikayət həll olundu'); },
  async wipe(b, { req }) { asAdmin(req); const id = ID(b.id); await move(`update orders set name='Silinib', tel='', prob='Silinib', comp=case when comp is null then null else 'Silinib' end where id=$1 and status in('bitdi','legv') returning id`, [id], 'Yalnız bitmiş sifarişin məlumatı silinə bilər.'); await log(id, 'Müştəri məlumatı silindi'); },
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
