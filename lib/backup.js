'use strict';
// Copias de seguridad: un archivo .json.gz con todos los documentos y las cuentas.
// Se guardan fuera de la base de datos (carpeta BACKUP_DIR), una al día y otra en cada arranque.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const FORMAT = 'proyecto-en-marcha-copia-1';
const KEEP_DAYS = 30;
const KEEP_MIN = 10;

async function snapshot(store, { withAccounts }) {
  const docs = (await store.query('SELECT path, data FROM docs ORDER BY path')).rows;
  const out = { formato: FORMAT, creada: new Date().toISOString(), documentos: docs.length, docs };
  if (withAccounts) out.cuentas = (await store.query('SELECT persona, email, hash, creada FROM cuentas ORDER BY persona')).rows;
  return out;
}

async function makeBackup(store, dir, reason) {
  fs.mkdirSync(dir, { recursive: true });
  const snap = await snapshot(store, { withAccounts: true });
  const stamp = snap.creada.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = path.join(dir, `copia-${stamp}-${reason}.json.gz`);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(JSON.stringify(snap))));
  fs.renameSync(tmp, file);
  prune(dir);
  return { file, documentos: snap.documentos };
}

function prune(dir) {
  const files = fs.readdirSync(dir).filter(f => /^copia-.*\.json\.gz$/.test(f)).sort().reverse();
  const limit = Date.now() - KEEP_DAYS * 864e5;
  files.forEach((f, i) => {
    if (i < KEEP_MIN) return;
    const full = path.join(dir, f);
    try { if (fs.statSync(full).mtimeMs < limit) fs.unlinkSync(full); } catch (e) {}
  });
}

function readBackup(file) {
  let buf = fs.readFileSync(file);
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  const snap = JSON.parse(buf.toString('utf8'));
  if (snap.formato !== FORMAT || !Array.isArray(snap.docs)) throw new Error('Ese archivo no es una copia de Proyecto en marcha.');
  return snap;
}

// Restaura una copia. Si la base de datos tiene datos, hace antes otra copia y solo sigue con force.
async function restore(store, file, { force, dir }) {
  const snap = readBackup(file);
  const n = Number((await store.query('SELECT COUNT(*) AS n FROM docs')).rows[0].n);
  if (n && !force) throw new Error(`La base de datos ya tiene ${n} documentos. Para sustituirlos por la copia, repite el comando con --forzar (antes se guardará una copia de lo actual).`);
  if (n) await makeBackup(store, dir, 'antes-de-restaurar');
  const c = await store.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('DELETE FROM docs');
    for (const d of snap.docs) {
      const i = d.path.lastIndexOf('/');
      await c.query('INSERT INTO docs (path, parent, id, data) VALUES ($1, $2, $3, $4::jsonb)', [d.path, d.path.slice(0, i), d.path.slice(i + 1), JSON.stringify(d.data)]);
    }
    if (Array.isArray(snap.cuentas)) {
      await c.query('DELETE FROM cuentas');
      for (const a of snap.cuentas) await c.query('INSERT INTO cuentas (persona, email, hash, creada) VALUES ($1, $2, $3, $4)', [a.persona, a.email, a.hash, a.creada || new Date()]);
    }
    await c.query('DELETE FROM sesiones');
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
  return { documentos: snap.docs.length, cuentas: Array.isArray(snap.cuentas) ? snap.cuentas.length : 0 };
}

module.exports = { makeBackup, snapshot, restore, readBackup, FORMAT };
