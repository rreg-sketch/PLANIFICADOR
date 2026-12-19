'use strict';
// Prueba de humo: arranca la app de verdad contra PostgreSQL y repasa lo básico,
// sobre todo que los datos sobreviven a un reinicio y que las copias se restauran.
//
//   PRUEBA_DATABASE_URL=postgres://usuario:clave@localhost:5432/base npm test
//
// Trabaja en un esquema propio y temporal (prueba_xxxx) que borra al terminar,
// así que no toca nada de lo que ya haya en esa base de datos. Aun así, mejor
// usar una base de datos de pruebas y no la del equipo.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { Client } = require('pg');

const RAIZ = path.join(__dirname, '..');
const VERSION = require('../package.json').version;
const BASE = process.env.PRUEBA_DATABASE_URL;
if (!BASE) {
  console.error('Falta PRUEBA_DATABASE_URL (una PostgreSQL de pruebas). Ejemplo:\n  PRUEBA_DATABASE_URL=postgres://usuario:clave@localhost:5432/pruebas npm test');
  process.exit(1);
}

const PUERTO = Number(process.env.PRUEBA_PUERTO) || 3399;
const URL_APP = `http://127.0.0.1:${PUERTO}`;
const ESQUEMA = 'prueba_' + crypto.randomBytes(4).toString('hex');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proyecto-en-marcha-prueba-'));
const COPIAS = path.join(DIR, 'copias');
const CORREOS = path.join(DIR, 'correos');
const ADMIN = { email: 'admin@ejemplo.com', clave: 'clave-de-prueba-123' };

function urlConEsquema(u) {
  const x = new URL(u);
  x.searchParams.set('options', `-c search_path=${ESQUEMA}`);
  return x.toString();
}

const entorno = Object.assign({}, process.env, {
  DATABASE_URL: urlConEsquema(BASE),
  PORT: String(PUERTO),
  BASE_URL: URL_APP,
  ADMIN_EMAIL: ADMIN.email,
  ADMIN_NOMBRE: 'Admin de prueba',
  ADMIN_CLAVE: ADMIN.clave,
  BACKUP_DIR: COPIAS,
  MAIL_TEST_DIR: CORREOS,
  COOKIE_SECURE: 'false',
  NODE_ENV: 'production'
});
for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'TRUST_PROXY']) delete entorno[k];

/* ---------- utilidades ---------- */
let app = null, registro = '';
const esperar = ms => new Promise(r => setTimeout(r, ms));

function fallo(msg) { throw new Error(msg); }
function igual(a, b, msg) { if (a !== b) fallo(`${msg} (esperaba ${JSON.stringify(b)}, llegó ${JSON.stringify(a)})`); }

async function paso(nombre, fn) {
  try { await fn(); console.log('✓ ' + nombre); }
  catch (e) { e.paso = nombre; throw e; }
}

async function arrancar() {
  registro = '';
  app = spawn(process.execPath, ['server.js'], { cwd: RAIZ, env: entorno, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.on('data', d => { registro += d; });
  app.stderr.on('data', d => { registro += d; });
  const fin = Date.now() + 20000;
  while (Date.now() < fin) {
    if (app.exitCode !== null) fallo('La app se ha parado al arrancar.');
    try { const r = await fetch(URL_APP + '/salud'); if (r.ok) return; } catch (e) {}
    await esperar(200);
  }
  fallo('La app no responde en /salud después de 20 segundos.');
}

async function parar() {
  if (!app || app.exitCode !== null) { app = null; return; }
  const p = app;
  const cerrada = new Promise(r => p.once('exit', r));
  p.kill('SIGTERM');
  const t = setTimeout(() => p.kill('SIGKILL'), 10000);
  await cerrada;
  clearTimeout(t);
  app = null;
}

function orden(...args) {
  const r = spawnSync(process.execPath, ['server.js', ...args], { cwd: RAIZ, env: entorno, encoding: 'utf8', timeout: 30000 });
  return { codigo: r.status, salida: (r.stdout || '') + (r.stderr || '') };
}

async function pedir(metodo, ruta, { datos, cookie, seguridad = true } = {}) {
  const h = {};
  if (datos !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  if (seguridad) h['X-Pem'] = '1';
  const r = await fetch(URL_APP + ruta, { method: metodo, headers: h, body: datos === undefined ? undefined : JSON.stringify(datos), redirect: 'manual' });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch (e) {}
  const sc = r.headers.get('set-cookie');
  return { estado: r.status, json, texto, cabeceras: r.headers, cookie: sc ? sc.split(';')[0] : null };
}

const leerDoc = (ruta, cookie) => pedir('GET', '/api/doc?ruta=' + encodeURIComponent(ruta), { cookie });
const guardarDoc = (ruta, datos, cookie) => pedir('PUT', '/api/doc', { datos: { ruta, datos }, cookie });

function copias(motivo) {
  if (!fs.existsSync(COPIAS)) return [];
  return fs.readdirSync(COPIAS).filter(f => f.endsWith('.json.gz') && f.includes(motivo)).sort();
}

async function correoPara(email) {
  for (let i = 0; i < 50; i++) {
    if (fs.existsSync(CORREOS)) {
      for (const f of fs.readdirSync(CORREOS)) {
        const m = JSON.parse(fs.readFileSync(path.join(CORREOS, f), 'utf8'));
        if (m.to === email) return m;
      }
    }
    await esperar(100);
  }
  fallo('No se ha enviado ningún correo a ' + email);
}

async function sql(fn) {
  const c = new Client({ connectionString: BASE });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

/* ---------- la prueba ---------- */
async function prueba() {
  await sql(c => c.query(`CREATE SCHEMA ${ESQUEMA}`));
  let admin, lector;

  await arrancar();

  await paso('La app arranca y responde', async () => {
    const r = await pedir('GET', '/salud');
    igual(r.estado, 200, '/salud');
  });

  await paso('Sin sesión, la portada lleva a la página de acceso', async () => {
    const r = await pedir('GET', '/');
    igual(r.estado, 302, 'GET /');
    igual(r.cabeceras.get('location'), '/acceso', 'redirección');
    const a = await pedir('GET', '/acceso');
    igual(a.estado, 200, 'GET /acceso');
  });

  await paso('Una contraseña equivocada no entra', async () => {
    const r = await pedir('POST', '/api/entrar', { datos: { email: ADMIN.email, clave: 'esta-no-es' } });
    igual(r.estado, 401, 'entrar con clave mala');
  });

  await paso('El primer administrador entra', async () => {
    const r = await pedir('POST', '/api/entrar', { datos: ADMIN });
    igual(r.estado, 200, 'entrar');
    if (!r.cookie) fallo('No ha llegado la cookie de sesión.');
    admin = r.cookie;
    const yo = await pedir('GET', '/api/yo', { cookie: admin });
    igual(yo.json && yo.json.rol, 'admin', 'rol');
    igual(yo.json && yo.json.version, VERSION, 'versión');
    const portada = await pedir('GET', '/', { cookie: admin });
    igual(portada.estado, 200, 'GET / con sesión');
  });

  await paso('Sin la cabecera de seguridad no se puede escribir', async () => {
    const r = await pedir('PUT', '/api/doc', { datos: { ruta: 'boards/humo', datos: { name: 'x' } }, cookie: admin, seguridad: false });
    igual(r.estado, 403, 'escribir sin X-Pem');
  });

  await paso('El administrador crea un proyecto con una tarjeta', async () => {
    const ahora = new Date().toISOString();
    igual((await guardarDoc('boards/humo', { name: 'Proyecto de prueba', createdAt: ahora }, admin)).estado, 200, 'crear proyecto');
    igual((await guardarDoc('boards/humo/lists/l1', { name: 'Por hacer', pos: 1 }, admin)).estado, 200, 'crear lista');
    igual((await guardarDoc('boards/humo/cards/c1', { title: 'Tarjeta de prueba', list: 'l1', pos: 1 }, admin)).estado, 200, 'crear tarjeta');
  });

  await paso('Dar de alta a una persona le envía la invitación', async () => {
    const r = await guardarDoc('people/lector1', { name: 'Lector de prueba', email: 'lector@ejemplo.com', role: 'lector', active: true, color: 'sky', title: '' }, admin);
    igual(r.estado, 200, 'alta de persona');
    const m = await correoPara('lector@ejemplo.com');
    const t = /token=([^\s"'<&]+)/.exec(m.text || m.html || '');
    if (!t) fallo('La invitación no lleva enlace.');
    const c = await pedir('POST', '/api/token', { datos: { token: decodeURIComponent(t[1]), clave: 'clave-del-lector-1' } });
    igual(c.estado, 200, 'crear contraseña con el enlace');
    lector = c.cookie;
  });

  await paso('Un lector ve el proyecto pero no puede editarlo', async () => {
    const v = await leerDoc('boards/humo/cards/c1', lector);
    igual(v.json && v.json.data && v.json.data.title, 'Tarjeta de prueba', 'el lector lee la tarjeta');
    const e = await guardarDoc('boards/humo/cards/c2', { title: 'No debería poder' }, lector);
    igual(e.estado, 403, 'el lector escribe');
    const p = await guardarDoc('people/otro', { name: 'Otro', role: 'admin' }, lector);
    igual(p.estado, 403, 'el lector da de alta a alguien');
  });

  await parar();
  await arrancar();

  await paso('Después de reiniciar, los datos y las sesiones siguen ahí', async () => {
    const r = await leerDoc('boards/humo/cards/c1', admin);
    igual(r.estado, 200, 'leer tras reiniciar');
    igual(r.json && r.json.data && r.json.data.title, 'Tarjeta de prueba', 'tarjeta tras reiniciar');
  });

  await paso('Al arrancar con datos se guarda una copia de seguridad', async () => {
    if (!copias('arranque-v' + VERSION).length) fallo('No hay copia de arranque en ' + COPIAS);
  });

  await parar();

  let copia;
  await paso('La copia manual se guarda y se puede leer', async () => {
    const r = orden('--copia');
    igual(r.codigo, 0, 'node server.js --copia: ' + r.salida.trim());
    const f = copias('manual');
    if (!f.length) fallo('No hay copia manual.');
    copia = path.join(COPIAS, f[f.length - 1]);
    const snap = JSON.parse(zlib.gunzipSync(fs.readFileSync(copia)).toString('utf8'));
    if (!snap.docs.some(d => d.path === 'boards/humo/cards/c1')) fallo('La copia no tiene la tarjeta.');
    if (!Array.isArray(snap.cuentas) || snap.cuentas.length !== 2) fallo('La copia no tiene las 2 cuentas.');
  });

  await arrancar();
  await paso('Se borra la tarjeta (para recuperarla luego)', async () => {
    igual((await pedir('DELETE', '/api/doc?ruta=' + encodeURIComponent('boards/humo/cards/c1'), { cookie: admin })).estado, 200, 'borrar');
    const r = await leerDoc('boards/humo/cards/c1', admin);
    igual(r.json && r.json.data, null, 'la tarjeta ya no está');
  });
  await parar();

  await paso('Restaurar sobre datos existentes pide confirmación', async () => {
    const r = orden('--restaurar', copia);
    if (r.codigo === 0) fallo('Ha restaurado sin --forzar.');
  });

  await paso('Restaurar la copia recupera la tarjeta borrada', async () => {
    const r = orden('--restaurar', copia, '--forzar');
    igual(r.codigo, 0, 'restaurar: ' + r.salida.trim());
    if (!copias('antes-de-restaurar').length) fallo('No se ha guardado la copia de antes de restaurar.');
    await arrancar();
    // restaurar cierra todas las sesiones: hay que volver a entrar
    igual((await pedir('GET', '/api/yo', { cookie: admin })).estado, 401, 'la sesión anterior sigue abierta');
    const e = await pedir('POST', '/api/entrar', { datos: ADMIN });
    igual(e.estado, 200, 'entrar después de restaurar');
    const d = await leerDoc('boards/humo/cards/c1', e.cookie);
    igual(d.json && d.json.data && d.json.data.title, 'Tarjeta de prueba', 'tarjeta restaurada');
    await parar();
  });
}

(async () => {
  let ok = false;
  try {
    await prueba();
    ok = true;
  } catch (e) {
    console.error(`\n✗ ${e.paso || 'Preparación'}: ${e.message}`);
    if (registro) console.error('\n--- Lo último que dijo la app ---\n' + registro.trim().split('\n').slice(-30).join('\n'));
  } finally {
    await parar().catch(() => {});
    await sql(c => c.query(`DROP SCHEMA IF EXISTS ${ESQUEMA} CASCADE`)).catch(e => console.error('No se ha podido borrar el esquema de prueba ' + ESQUEMA + ': ' + e.message));
    if (ok) fs.rmSync(DIR, { recursive: true, force: true });
    else console.error('\nArchivos de la prueba (copias y correos): ' + DIR);
  }
  if (!ok) process.exit(1);
  console.log('\nTodo correcto.');
})();
