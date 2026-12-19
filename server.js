'use strict';
// Proyecto en marcha — servidor. Sirve la app, guarda los datos en PostgreSQL
// (una base de datos aparte), gestiona el acceso con correo y contraseña, aplica
// los permisos de cada rol, envía los cambios en vivo, manda los avisos por correo
// y hace copias de seguridad.
//
// Comandos:
//   node server.js                         arranca la app
//   node server.js --copia                 hace una copia de seguridad ahora
//   node server.js --restaurar ARCHIVO     restaura una copia (con la app parada; --forzar si ya hay datos)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Store, parsePath, merge, isObj } = require('./lib/store');
const { Auth, passwordProblem, normEmail, SESSION_DAYS } = require('./lib/auth');
const { canRead, canWrite } = require('./lib/access');
const { createMailer } = require('./lib/mailer');
const { inviteEmail } = require('./lib/emails');
const { runAvisos, startScheduler, madrid } = require('./lib/avisos');
const { makeBackup, snapshot, restore } = require('./lib/backup');

const env = process.env;
const PORT = Number(env.PORT) || 3000;
const BASE_URL = String(env.BASE_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const BACKUP_DIR = path.resolve(env.BACKUP_DIR || path.join(__dirname, 'copias'));
const MAIL_DIR = path.resolve(env.MAIL_TEST_DIR || path.join(__dirname, 'correos-de-prueba'));
const SECURE = env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : BASE_URL.startsWith('https://');
const TRUST_PROXY = env.TRUST_PROXY === 'true';
const COOKIE = 'pem_sesion';
const MAX_BODY = 1024 * 1024;
const MAX_DOC = 256 * 1024;
const PUB = path.join(__dirname, 'public');
const ROLES = ['lector', 'editor', 'admin'];
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
const VERSION = require('./package.json').version;

const store = new Store(env.DATABASE_URL, { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: env.DATABASE_SSL_VERIFY !== 'false' } : undefined });
const auth = new Auth(store);
const mailer = createMailer({ host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE, user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.MAIL_FROM, dataDir: path.dirname(MAIL_DIR), dirName: path.basename(MAIL_DIR) });
const uid = () => Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
const nowISO = () => new Date().toISOString();

/* ---------- utilidades HTTP ---------- */
function send(res, status, body, headers) {
  const isText = typeof body === 'string' || Buffer.isBuffer(body);
  res.writeHead(status, Object.assign({ 'Content-Type': isText ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, SEC, headers || {}));
  res.end(isText ? body : JSON.stringify(body));
}
const fail = (res, status, code, message) => send(res, status, { code, message });
const deny = message => ({ status: 403, code: 'invalid_argument', message });

function cookies(req) {
  const o = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { o[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) {} }
  }
  return o;
}
const sessionCookie = (t, maxAge) => `${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE ? '; Secure' : ''}`;
const ip = req => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';

function readBody(req) {
  return new Promise((ok, ko) => {
    let n = 0;
    const chunks = [];
    req.on('data', c => {
      n += c.length;
      if (n > MAX_BODY) { ko(Object.assign(new Error('La petición es demasiado grande.'), { status: 413 })); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { ko(Object.assign(new Error('JSON no válido.'), { status: 400 })); }
    });
    req.on('error', ko);
  });
}

const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now(), h = hits.get(key) || { n: 0, t: now };
  if (now - h.t > windowMs) { h.n = 0; h.t = now; }
  h.n++;
  hits.set(key, h);
  return h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now - h.t > 3600e3) hits.delete(k); }, 600e3).unref();

function serveFile(res, file, type) {
  fs.readFile(path.join(PUB, file), (e, b) => e ? send(res, 404, 'No encontrado') : send(res, 200, b, { 'Content-Type': type, 'Cache-Control': 'no-cache' }));
}

/* ---------- personas y sesiones ---------- */
function context(persona) {
  const p = store.get('people/' + persona);
  if (!p || p.data.active === false) return null;
  return { persona, role: ROLES.includes(p.data.role) ? p.data.role : 'lector', name: p.data.name || '', email: p.data.email || '' };
}
async function sessionCtx(req) {
  const t = cookies(req)[COOKIE];
  const s = await auth.session(t);
  if (!s) return null;
  const ctx = context(s.persona);
  if (ctx) ctx.token = t;
  return ctx;
}
const isActiveAdmin = d => !!d && d.active !== false && d.role === 'admin';
const activeAdmins = () => store.list('people').filter(p => isActiveAdmin(p.data)).length;

async function invite(persona, kind, by) {
  const p = store.get('people/' + persona);
  if (!p || !p.data.email || p.data.active === false) return 'Esa persona no tiene correo o está desactivada.';
  const err = await auth.syncEmail(persona, p.data.email);
  if (err) return err;
  const acc = await auth.account(persona);
  const reset = kind === 'recuperar' || !!acc.hash;
  const t = await auth.issueToken(persona, reset ? 'recuperar' : 'invitacion');
  if (!reset) await store.update('people/' + persona, { account: persona, acceso: { estado: 'invitado', invitado: nowISO() } });
  const m = inviteEmail({ name: p.data.name, url: `${BASE_URL}/acceso?token=${encodeURIComponent(t)}`, invitedBy: by && by.name, reset });
  await mailer.send({ to: p.data.email, subject: m.subject, html: m.html, text: m.text });
  return '';
}

// Reglas extra al escribir la ficha de una persona.
async function peopleRules(ctx, id, op, old, next) {
  const self = id === ctx.persona;
  if (op === 'delete') {
    if (self) return deny('No puedes eliminar tu propio usuario.');
    if (isActiveAdmin(old) && activeAdmins() <= 1) return deny('Tiene que quedar al menos un administrador activo.');
    return null;
  }
  next.account = id;
  next.acceso = old && isObj(old.acceso) ? old.acceso : { estado: 'sin' };
  if (!ROLES.includes(next.role)) next.role = 'lector';
  if (self && old) {
    if (next.role !== old.role) return deny('No puedes cambiar tu propio rol.');
    if (next.active === false) return deny('No puedes desactivar tu propio usuario.');
  }
  if (old && isActiveAdmin(old) && !isActiveAdmin(next) && activeAdmins() <= 1) return deny('Tiene que quedar al menos un administrador activo.');
  const email = normEmail(next.email);
  if (email) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return deny('El correo no parece una dirección válida.');
    if (store.list('people').some(p => p.id !== id && normEmail(p.data.email) === email)) return deny('Ese correo ya lo usa otra persona.');
    const acc = await auth.accountByEmail(email);
    if (acc && acc.persona !== id) return deny('Ese correo ya lo usa otra persona.');
  }
  return null;
}

async function writeDoc(ctx, ruta, op, datos) {
  const segs = parsePath(ruta, 'doc');
  if (!segs) return { status: 400, code: 'invalid_argument', message: 'Ruta no válida.' };
  if (op !== 'delete') {
    if (!isObj(datos)) return { status: 400, code: 'invalid_argument', message: 'Datos no válidos.' };
    if (JSON.stringify(datos).length > MAX_DOC) return { status: 413, code: 'invalid_argument', message: 'El documento es demasiado grande.' };
  }
  const cur = store.get(ruta), old = cur ? cur.data : null;
  if (op === 'update' && !old) return { status: 404, code: 'invalid_argument', message: 'Ese elemento ya no existe.' };
  if (!canWrite(store, ctx, segs, op, old, datos)) return deny('No tienes permiso para hacer este cambio.');

  if (segs[0] === 'people' && segs.length === 2) {
    const id = segs[1];
    const next = op === 'delete' ? null : op === 'update' ? merge(old, datos) : Object.assign({}, datos);
    const problem = await peopleRules(ctx, id, op, old, next);
    if (problem) return problem;
    if (op === 'delete') { await store.delete(ruta); await auth.removeAccount(id); return null; }
    const email = normEmail(next.email);
    if (!email && await auth.account(id)) { await auth.removeAccount(id); next.acceso = { estado: 'sin' }; }
    await store.set(ruta, next);
    if (email) await auth.syncEmail(id, email);
    if (next.active === false) await auth.endSessionsOf(id);
    if (!old && email && next.active !== false) invite(id, 'invitacion', ctx).catch(e => console.error('No se ha podido enviar la invitación:', e.message || e));
    return null;
  }
  if (op === 'delete') await store.delete(ruta);
  else if (op === 'update') await store.update(ruta, datos);
  else await store.set(ruta, datos);
  return null;
}

/* ---------- cambios en vivo (Server-Sent Events) ---------- */
const conns = new Set();
function push(c, msg) { try { c.res.write(`data: ${JSON.stringify(msg)}\n\n`); } catch (e) {} }
store.onChange((ruta, data, old) => {
  const segs = ruta.split('/');
  const top = segs[0];
  const resync = top === 'acl'
    || (top === 'people' && (!data || !old || data.role !== old.role || data.active !== old.active))
    || (top === 'boards' && segs.length === 2 && !!(data || {}).template !== !!(old || {}).template);
  for (const c of conns) {
    const ctx = context(c.persona);
    if (!ctx) { try { c.res.end(); } catch (e) {} conns.delete(c); continue; }
    if (resync) { push(c, { resync: true }); continue; }
    const visibleNow = data && canRead(store, ctx, segs, data);
    const visibleBefore = old && canRead(store, ctx, segs, old);
    if (visibleNow) push(c, { path: ruta, data });
    else if (visibleBefore) push(c, { path: ruta, data: null });
  }
});
setInterval(() => { for (const c of conns) { try { c.res.write(': ping\n\n'); } catch (e) {} } }, 25000).unref();

/* ---------- rutas ---------- */
async function api(req, res, url) {
  const p = url.pathname, m = req.method;

  // sin sesión
  if (p === '/api/entrar' && m === 'POST') {
    if (limited('login:' + ip(req), 20, 15 * 60e3)) return fail(res, 429, 'resource_exhausted', 'Demasiados intentos. Espera unos minutos.');
    const b = await readBody(req);
    const a = await auth.login(b.email, b.clave);
    if (!a) return fail(res, 401, 'invalid_argument', 'El correo o la contraseña no son correctos.');
    if (!context(a.persona)) return fail(res, 403, 'invalid_argument', 'Tu usuario está desactivado. Habla con un administrador.');
    const t = await auth.createSession(a.persona);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(t, SESSION_DAYS * 86400) });
  }
  if (p === '/api/olvido' && m === 'POST') {
    if (limited('olvido:' + ip(req), 5, 15 * 60e3)) return fail(res, 429, 'resource_exhausted', 'Demasiados intentos. Espera unos minutos.');
    const b = await readBody(req);
    const a = await auth.accountByEmail(b.email);
    if (a && context(a.persona)) invite(a.persona, 'recuperar').catch(e => console.error('No se ha podido enviar el correo de recuperación:', e.message || e));
    return send(res, 200, { ok: true });
  }
  if (p === '/api/token' && m === 'GET') {
    const a = await auth.tokenAccount(url.searchParams.get('token'));
    const ctxT = a && context(a.persona);
    if (!ctxT) return fail(res, 404, 'invalid_argument', 'El enlace no es válido o ha caducado. Pide uno nuevo.');
    return send(res, 200, { ok: true, nombre: ctxT.name, email: a.email, tipo: a.token_tipo });
  }
  if (p === '/api/token' && m === 'POST') {
    if (limited('token:' + ip(req), 20, 15 * 60e3)) return fail(res, 429, 'resource_exhausted', 'Demasiados intentos. Espera unos minutos.');
    const b = await readBody(req);
    const a = await auth.tokenAccount(b.token);
    if (!a || !context(a.persona)) return fail(res, 404, 'invalid_argument', 'El enlace no es válido o ha caducado. Pide uno nuevo.');
    const problem = passwordProblem(b.clave);
    if (problem) return fail(res, 400, 'invalid_argument', problem);
    await auth.setPassword(a.persona, b.clave);
    await auth.endSessionsOf(a.persona);
    await store.update('people/' + a.persona, { account: a.persona, acceso: { estado: 'activo', activo: nowISO() } });
    const t = await auth.createSession(a.persona);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(t, SESSION_DAYS * 86400) });
  }
  if (p === '/api/salir' && m === 'POST') {
    await auth.endSession(cookies(req)[COOKIE]);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  // con sesión
  const ctx = await sessionCtx(req);
  if (!ctx) return fail(res, 401, 'revoked', 'Tienes que entrar de nuevo.');

  if (p === '/api/yo' && m === 'GET') return send(res, 200, { id: ctx.persona, nombre: ctx.name, email: ctx.email, rol: ctx.role, version: VERSION });
  if (p === '/api/clave' && m === 'POST') {
    const b = await readBody(req);
    if (limited('clave:' + ctx.persona, 10, 15 * 60e3)) return fail(res, 429, 'resource_exhausted', 'Demasiados intentos. Espera unos minutos.');
    if (!(await auth.checkPassword(ctx.persona, b.actual))) return fail(res, 400, 'invalid_argument', 'La contraseña actual no es correcta.');
    const problem = passwordProblem(b.nueva);
    if (problem) return fail(res, 400, 'invalid_argument', problem);
    await auth.setPassword(ctx.persona, b.nueva);
    await auth.endOtherSessions(ctx.persona, ctx.token);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/invitar' && m === 'POST') {
    if (ctx.role !== 'admin') return fail(res, 403, 'invalid_argument', 'Solo un administrador puede enviar invitaciones.');
    const b = await readBody(req);
    if (typeof b.persona !== 'string' || !parsePath('people/' + b.persona, 'doc')) return fail(res, 400, 'invalid_argument', 'Persona no válida.');
    const err = await invite(b.persona, 'invitacion', ctx).catch(e => 'No se ha podido enviar el correo: ' + (e.message || e));
    return err ? fail(res, 400, 'invalid_argument', err) : send(res, 200, { ok: true });
  }
  if (p === '/api/copia' && m === 'GET') {
    if (ctx.role !== 'admin') return fail(res, 403, 'invalid_argument', 'Solo un administrador puede descargar copias.');
    const snap = await snapshot(store, { withAccounts: false });
    const day = madrid(new Date()).ymd;
    return send(res, 200, JSON.stringify(snap), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="proyecto-en-marcha-copia-${day}.json"` });
  }
  if (p === '/api/perfiles' && m === 'POST') {
    const b = await readBody(req);
    const out = {};
    for (const id of (Array.isArray(b.ids) ? b.ids : []).slice(0, 500)) {
      if (typeof id !== 'string') continue;
      const d = parsePath('people/' + id, 'doc') ? store.get('people/' + id) : null;
      out[id] = { id, name: d ? d.data.name || '' : '', avatarUrl: '', color: '#0c66e4', email: null, isMe: id === ctx.persona, guest: false };
    }
    return send(res, 200, out);
  }
  if (p === '/api/doc') {
    if (m === 'GET') {
      const ruta = url.searchParams.get('ruta');
      const segs = parsePath(ruta, 'doc');
      if (!segs) return fail(res, 400, 'invalid_argument', 'Ruta no válida.');
      const d = store.get(ruta);
      return send(res, 200, { data: d && canRead(store, ctx, segs, d.data) ? d.data : null });
    }
    if (m === 'DELETE') {
      const r = await writeDoc(ctx, url.searchParams.get('ruta'), 'delete');
      return r ? fail(res, r.status, r.code, r.message) : send(res, 200, { ok: true });
    }
    if (m === 'PUT' || m === 'PATCH') {
      const b = await readBody(req);
      const r = await writeDoc(ctx, b.ruta, m === 'PUT' ? 'set' : 'update', b.datos);
      return r ? fail(res, r.status, r.code, r.message) : send(res, 200, { ok: true });
    }
  }
  if (p === '/api/col' && m === 'GET') {
    const ruta = url.searchParams.get('ruta');
    const segs = parsePath(ruta, 'col');
    if (!segs) return fail(res, 400, 'invalid_argument', 'Ruta no válida.');
    const campo = url.searchParams.get('campo');
    let valor;
    try { valor = campo ? JSON.parse(url.searchParams.get('valor')) : undefined; } catch (e) { return fail(res, 400, 'invalid_argument', 'Filtro no válido.'); }
    const docs = store.list(ruta)
      .filter(d => canRead(store, ctx, d.path.split('/'), d.data) && (!campo || d.data[campo] === valor))
      .map(d => ({ id: d.id, data: d.data }));
    return send(res, 200, { docs });
  }
  if (p === '/api/eventos' && m === 'GET') {
    res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }, SEC));
    res.write('retry: 3000\n\nevent: hola\ndata: {}\n\n');
    const c = { res, persona: ctx.persona };
    conns.add(c);
    req.on('close', () => conns.delete(c));
    return;
  }
  return fail(res, 404, 'invalid_argument', 'No encontrado.');
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch (e) { return send(res, 400, 'Petición no válida'); }
  const p = url.pathname;
  try {
    if (p === '/salud') return send(res, 200, 'ok');
    if (p.startsWith('/api/')) {
      if (req.method !== 'GET' && req.headers['x-pem'] !== '1') return fail(res, 403, 'invalid_argument', 'Petición no permitida.');
      return await api(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Método no permitido');
    if (p === '/') return (await sessionCtx(req)) ? serveFile(res, 'index.html', 'text/html; charset=utf-8') : send(res, 302, '', { Location: '/acceso' });
    if (p === '/acceso') return serveFile(res, 'acceso.html', 'text/html; charset=utf-8');
    if (p === '/runtime.js') return serveFile(res, 'runtime.js', 'text/javascript; charset=utf-8');
    if (p === '/favicon.svg' || p === '/favicon.ico') return serveFile(res, 'favicon.svg', 'image/svg+xml');
    return send(res, 404, 'No encontrado');
  } catch (e) {
    if (e && e.status) return fail(res, e.status, 'invalid_argument', e.message);
    console.error(e);
    return fail(res, 500, 'unavailable', 'Error del servidor. Vuelve a intentarlo.');
  }
});

/* ---------- arranque ---------- */
async function firstAdmin() {
  if (store.list('people').length) return;
  const email = normEmail(env.ADMIN_EMAIL);
  if (!email) { console.warn('Todavía no hay usuarios. Define ADMIN_EMAIL (y ADMIN_CLAVE) para crear el primer administrador.'); return; }
  const id = uid(), now = nowISO();
  await store.set('people/' + id, { name: env.ADMIN_NOMBRE || '', email, title: '', color: 'blue', account: id, active: true, role: 'admin', createdAt: now, acceso: { estado: 'sin' } });
  await auth.syncEmail(id, email);
  if (env.ADMIN_CLAVE) {
    const problem = passwordProblem(env.ADMIN_CLAVE);
    if (problem) console.warn('ADMIN_CLAVE no vale: ' + problem + ' Te enviamos una invitación por correo.');
    else {
      await auth.setPassword(id, env.ADMIN_CLAVE);
      await store.update('people/' + id, { acceso: { estado: 'activo', activo: now } });
      console.log(`Administrador creado. Entra con ${email} y la contraseña de ADMIN_CLAVE.`);
      return;
    }
  }
  await invite(id, 'invitacion');
  console.log(`Administrador creado. Le hemos enviado a ${email} un enlace para crear su contraseña.`);
}

// Tras restaurar una copia sin cuentas, cada persona con correo vuelve a tener una cuenta (sin contraseña).
async function reconcileAccounts() {
  for (const p of store.list('people')) {
    const email = normEmail(p.data.email);
    if (!email) continue;
    const acc = await auth.account(p.id);
    if (acc) continue;
    if (await auth.syncEmail(p.id, email)) continue;
    if (!p.data.acceso || p.data.acceso.estado !== 'sin') await store.update('people/' + p.id, { acceso: { estado: 'sin' } });
  }
}

function startBackups() {
  let last = '';
  const tick = async () => {
    const m = madrid(new Date());
    if (m.hour !== 3 || last === m.ymd) return;
    last = m.ymd;
    try { const r = await makeBackup(store, BACKUP_DIR, 'diaria'); console.log(`Copia diaria guardada: ${r.file} (${r.documentos} documentos).`); }
    catch (e) { console.error('No se ha podido hacer la copia diaria:', e.message || e); }
  };
  setInterval(tick, 60000).unref();
}

async function main() {
  const args = process.argv.slice(2);
  const migr = await store.migrate(async from => {
    const r = await makeBackup(store, BACKUP_DIR, `antes-de-estructura-${from}`);
    console.log(`Copia antes de actualizar la estructura: ${r.file}`);
  });
  if (migr.to !== migr.from) console.log(`Estructura de la base de datos: ${migr.from} → ${migr.to}.`);

  if (args[0] === '--restaurar') {
    if (!args[1]) throw new Error('Indica el archivo de la copia: node server.js --restaurar ARCHIVO [--forzar]');
    const r = await restore(store, path.resolve(args[1]), { force: args.includes('--forzar'), dir: BACKUP_DIR });
    console.log(`Copia restaurada: ${r.documentos} documentos y ${r.cuentas} cuentas.${r.cuentas ? '' : ' La copia no tenía contraseñas: cada persona tendrá que pedir un enlace nuevo con «¿Has olvidado la contraseña?».'}`);
    await store.close();
    return;
  }

  const n = await store.load();
  if (args[0] === '--copia') {
    const r = await makeBackup(store, BACKUP_DIR, 'manual');
    console.log(`Copia guardada: ${r.file} (${r.documentos} documentos).`);
    await store.close();
    return;
  }
  if (n) {
    const r = await makeBackup(store, BACKUP_DIR, `arranque-v${VERSION}`);
    console.log(`Copia de arranque guardada: ${r.file} (${r.documentos} documentos).`);
  }
  await firstAdmin();
  await reconcileAccounts();
  const conf = store.get('config/correo');
  await store.set('config/correo', Object.assign({}, conf ? conf.data : {}, { activo: mailer.configured, remitente: mailer.sender, frecuencia: 'Revisión cada hora, de 8:00 a 20:00, hora de Madrid' }));

  if (!mailer.configured) console.warn('SMTP sin configurar: los correos se guardan en ' + MAIL_DIR + ' en vez de enviarse.');
  else mailer.verify().then(() => console.log('SMTP listo: los correos salen desde ' + mailer.sender), e => console.error('No se puede conectar con el SMTP: ' + (e.message || e)));
  startScheduler({ store, mailer, appUrl: BASE_URL + '/', minute: Number(env.AVISOS_MINUTO) || 2 });
  startBackups();
  setInterval(() => auth.purge().catch(() => {}), 6 * 3600e3).unref();
  server.listen(PORT, () => console.log(`Proyecto en marcha ${VERSION} escuchando en el puerto ${PORT} (${BASE_URL}).`));
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); store.close().finally(() => process.exit(0)); });
main().catch(e => { console.error(e.message || e); process.exit(1); });
