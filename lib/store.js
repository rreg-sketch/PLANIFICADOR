'use strict';
// Almacén de documentos en PostgreSQL, una base de datos independiente de la app.
// Cada documento vive en una ruta tipo "boards/b1/cards/c1" y guarda un objeto JSON,
// así que las versiones nuevas de la app pueden añadir campos sin transformar datos.
// La app mantiene una copia en memoria para leer rápido; cada escritura se confirma
// en la base de datos antes de darla por buena.
const { Pool } = require('pg');

const SEG = /^(?!\.\.?$)[A-Za-z0-9_\-.~:@+]{1,200}$/;
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => v == null ? v : JSON.parse(JSON.stringify(v));

function parsePath(p, kind) {
  if (typeof p !== 'string' || !p || p.length > 1000) return null;
  const s = p.split('/');
  if (s.length > 16 || !s.every(x => SEG.test(x))) return null;
  if (kind === 'doc' && s.length % 2 !== 0) return null;
  if (kind === 'col' && s.length % 2 !== 1) return null;
  return s;
}

function merge(a, b) {
  const o = Object.assign({}, a);
  for (const k of Object.keys(b)) o[k] = isObj(b[k]) && isObj(o[k]) ? merge(o[k], b[k]) : b[k];
  return o;
}

// PostgreSQL no admite el carácter nulo dentro de JSON.
const toJson = d => JSON.stringify(d).replace(/\\u0000/g, '');

// Cambios de estructura, en orden. Nunca se borra ni se modifica uno ya publicado:
// las versiones nuevas solo añaden entradas al final, y solo añaden (nunca borran datos).
const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS docs (
     path TEXT PRIMARY KEY, parent TEXT NOT NULL, id TEXT NOT NULL,
     data JSONB NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE INDEX IF NOT EXISTS docs_parent ON docs (parent);
   CREATE TABLE IF NOT EXISTS cuentas (
     persona TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, hash TEXT,
     token TEXT, token_tipo TEXT, token_caduca TIMESTAMPTZ, creada TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE TABLE IF NOT EXISTS sesiones (
     token TEXT PRIMARY KEY, persona TEXT NOT NULL, creada TIMESTAMPTZ NOT NULL DEFAULT now(), caduca TIMESTAMPTZ NOT NULL);
   CREATE INDEX IF NOT EXISTS sesiones_persona ON sesiones (persona);`
];

class Store {
  constructor(url, { ssl } = {}) {
    if (!url) throw new Error('Falta DATABASE_URL: la dirección de la base de datos PostgreSQL.');
    this.pool = new Pool({ connectionString: url, ssl, max: 10, idleTimeoutMillis: 30000 });
    this.pool.on('error', e => console.error('Error de conexión con la base de datos:', e.message));
    this.docs = new Map();
    this.byParent = new Map();
    this.listeners = [];
    this.queue = Promise.resolve();
  }

  query(text, params) { return this.pool.query(text, params); }

  async schemaVersion() {
    await this.query('CREATE TABLE IF NOT EXISTS esquema (version INTEGER NOT NULL)');
    const r = await this.query('SELECT version FROM esquema');
    if (!r.rows.length) { await this.query('INSERT INTO esquema (version) VALUES (0)'); return 0; }
    return r.rows[0].version;
  }

  // Aplica los cambios de estructura pendientes. Antes de tocar una base con datos llama a beforeMigrate.
  async migrate(beforeMigrate) {
    const from = await this.schemaVersion();
    if (from > MIGRATIONS.length) throw new Error(`La base de datos es de una versión más nueva de la app (estructura ${from}). Actualiza la app antes de arrancarla.`);
    if (from === MIGRATIONS.length) return { from, to: from };
    if (from > 0 && beforeMigrate) await beforeMigrate(from);
    for (let i = from; i < MIGRATIONS.length; i++) {
      const c = await this.pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(MIGRATIONS[i]);
        await c.query('UPDATE esquema SET version = $1', [i + 1]);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { c.release(); }
    }
    return { from, to: MIGRATIONS.length };
  }

  async load() {
    const r = await this.query('SELECT path, parent, id, data, version FROM docs');
    this.docs.clear();
    this.byParent.clear();
    for (const row of r.rows) this._cache(row.path, row.parent, row.id, row.data, row.version);
    return r.rows.length;
  }

  _cache(path, parent, id, data, version) {
    const e = { id, path, parent, data, version };
    this.docs.set(path, e);
    let m = this.byParent.get(parent);
    if (!m) { m = new Map(); this.byParent.set(parent, m); }
    m.set(id, e);
  }

  _uncache(path) {
    const e = this.docs.get(path);
    if (!e) return;
    this.docs.delete(path);
    const m = this.byParent.get(e.parent);
    if (m) { m.delete(e.id); if (!m.size) this.byParent.delete(e.parent); }
  }

  get(path) {
    const e = this.docs.get(path);
    return e ? { id: e.id, data: clone(e.data), version: e.version } : null;
  }

  list(parent) {
    const m = this.byParent.get(parent);
    if (!m) return [];
    return [...m.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(e => ({ id: e.id, path: e.path, data: clone(e.data), version: e.version }));
  }

  count() { return this.docs.size; }
  all() { return [...this.docs.values()].map(e => ({ path: e.path, data: clone(e.data) })); }

  set(path, data) { return this._write(path, 'set', data); }
  update(path, patch) { return this._write(path, 'update', patch); }
  delete(path) { return this._write(path, 'delete'); }

  // Las escrituras van de una en una y en orden; la memoria solo cambia si la base de datos confirma.
  _write(path, op, payload) {
    const run = async () => {
      const cur = this.docs.get(path);
      const old = cur ? cur.data : null;
      if (op === 'update' && !old) return null;
      if (op === 'delete' && !old) return false;
      const i = path.lastIndexOf('/'), parent = path.slice(0, i), id = path.slice(i + 1);
      if (op === 'delete') {
        await this.query('DELETE FROM docs WHERE path = $1', [path]);
        this._uncache(path);
        this.emit(path, null, old);
        return true;
      }
      const data = JSON.parse(toJson(op === 'update' ? merge(old, payload) : payload));
      const r = await this.query(
        `INSERT INTO docs (path, parent, id, data, version, updated) VALUES ($1, $2, $3, $4::jsonb, 1, now())
         ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, version = docs.version + 1, updated = now()
         RETURNING version`, [path, parent, id, JSON.stringify(data)]);
      this._cache(path, parent, id, data, r.rows[0].version);
      this.emit(path, clone(data), old);
      return data;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  onChange(fn) { this.listeners.push(fn); }

  emit(path, data, old) {
    for (const f of this.listeners) {
      try { f(path, data, old); } catch (e) { console.error('Error al avisar de un cambio:', e); }
    }
  }

  close() { return this.pool.end(); }
}

module.exports = { Store, parsePath, merge, isObj, MIGRATIONS };
