'use strict';
// Cuentas, contraseñas y sesiones (en PostgreSQL).
const crypto = require('node:crypto');

const SCRYPT = { N: 16384, r: 8, p: 1 };
const SESSION_DAYS = 30;
const INVITE_HOURS = 24 * 7;
const RESET_HOURS = 2;

const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const normEmail = e => String(e || '').trim().toLowerCase();
const inHours = h => new Date(Date.now() + h * 3600e3);

function hashPassword(pw) {
  return new Promise((ok, ko) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(String(pw), salt, 64, SCRYPT, (e, k) => e ? ko(e) : ok(`scrypt$${salt.toString('hex')}$${k.toString('hex')}`));
  });
}

function checkPassword(pw, stored) {
  return new Promise(ok => {
    const [alg, s, h] = String(stored || '').split('$');
    if (alg !== 'scrypt' || !s || !h) return ok(false);
    crypto.scrypt(String(pw), Buffer.from(s, 'hex'), 64, SCRYPT, (e, k) => {
      if (e) return ok(false);
      const hb = Buffer.from(h, 'hex');
      ok(hb.length === k.length && crypto.timingSafeEqual(k, hb));
    });
  });
}

function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'La contraseña tiene que tener al menos 10 caracteres.';
  if (pw.length > 200) return 'La contraseña es demasiado larga.';
  return '';
}

class Auth {
  constructor(store) { this.q = (t, p) => store.query(t, p); }

  async one(text, params) { const r = await this.q(text, params); return r.rows[0] || null; }

  account(persona) { return this.one('SELECT * FROM cuentas WHERE persona = $1', [persona]); }
  accountByEmail(email) { const e = normEmail(email); return e ? this.one('SELECT * FROM cuentas WHERE email = $1', [e]) : Promise.resolve(null); }

  // Crea o actualiza la cuenta de una persona con su correo. Devuelve '' o un mensaje de error.
  async syncEmail(persona, email) {
    const e = normEmail(email);
    if (!e) return '';
    const other = await this.accountByEmail(e);
    if (other && other.persona !== persona) return 'Ese correo ya lo usa otra persona.';
    await this.q(`INSERT INTO cuentas (persona, email) VALUES ($1, $2) ON CONFLICT (persona) DO UPDATE SET email = EXCLUDED.email`, [persona, e]);
    return '';
  }

  async removeAccount(persona) {
    await this.q('DELETE FROM cuentas WHERE persona = $1', [persona]);
    await this.q('DELETE FROM sesiones WHERE persona = $1', [persona]);
  }

  endSessionsOf(persona) { return this.q('DELETE FROM sesiones WHERE persona = $1', [persona]); }

  async setPassword(persona, pw) {
    await this.q('UPDATE cuentas SET hash = $1, token = NULL, token_tipo = NULL, token_caduca = NULL WHERE persona = $2', [await hashPassword(pw), persona]);
  }

  async issueToken(persona, kind) {
    const t = newToken();
    await this.q('UPDATE cuentas SET token = $1, token_tipo = $2, token_caduca = $3 WHERE persona = $4', [sha(t), kind, inHours(kind === 'recuperar' ? RESET_HOURS : INVITE_HOURS), persona]);
    return t;
  }

  tokenAccount(t) {
    if (!t || typeof t !== 'string' || t.length > 200) return Promise.resolve(null);
    return this.one('SELECT * FROM cuentas WHERE token = $1 AND token_caduca > now()', [sha(t)]);
  }

  async login(email, pw) {
    const a = await this.accountByEmail(email);
    if (!a || !a.hash) { await hashPassword('x'); return null; }
    return (await checkPassword(pw, a.hash)) ? a : null;
  }

  async checkPassword(persona, pw) {
    const a = await this.account(persona);
    return !!a && !!a.hash && checkPassword(pw, a.hash);
  }

  async createSession(persona) {
    const t = newToken();
    await this.q('INSERT INTO sesiones (token, persona, caduca) VALUES ($1, $2, $3)', [sha(t), persona, new Date(Date.now() + SESSION_DAYS * 864e5)]);
    return t;
  }

  session(t) {
    if (!t || typeof t !== 'string' || t.length > 200) return Promise.resolve(null);
    return this.one('SELECT persona FROM sesiones WHERE token = $1 AND caduca > now()', [sha(t)]);
  }

  endSession(t) { return t ? this.q('DELETE FROM sesiones WHERE token = $1', [sha(t)]) : Promise.resolve(); }
  endOtherSessions(persona, keep) { return this.q('DELETE FROM sesiones WHERE persona = $1 AND token != $2', [persona, sha(keep)]); }
  purge() { return this.q('DELETE FROM sesiones WHERE caduca < now()'); }
}

module.exports = { Auth, hashPassword, passwordProblem, normEmail, SESSION_DAYS };
