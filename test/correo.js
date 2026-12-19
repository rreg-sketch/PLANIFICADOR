'use strict';
// Prueba de correo: monta un servidor SMTP de pruebas con su propio certificado
// y usuario/contraseña, y envía por él una invitación de verdad con lib/mailer.js
// (la misma pieza que usa la app con Gmail). Se prueba de las dos formas:
// TLS desde el principio (como Gmail en el puerto 465) y STARTTLS (puerto 587).
// No necesita base de datos ni internet: npm run prueba-correo
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

// Node solo admite una autoridad de certificados extra al arrancar, así que la
// primera vez se crea el certificado y la prueba se vuelve a lanzar confiando en él.
if (!process.env.PRUEBA_CORREO_DIR) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proyecto-en-marcha-correo-'));
  try {
    certificados(dir);
    const r = spawnSync(process.execPath, [__filename], {
      stdio: 'inherit',
      env: Object.assign({}, process.env, { PRUEBA_CORREO_DIR: dir, NODE_EXTRA_CA_CERTS: path.join(dir, 'ca.crt') })
    });
    process.exitCode = r.status === null ? 1 : r.status;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return;
}

function certificados(dir) {
  const o = (...a) => execFileSync('openssl', a, { cwd: dir, stdio: 'pipe' });
  fs.writeFileSync(path.join(dir, 'ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
  o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Autoridad de prueba',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
  o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost');
  o('x509', '-req', '-in', 'srv.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv.crt', '-days', '2', '-extfile', 'ext.cnf');
}

const { SMTPServer } = require('smtp-server');
const { simpleParser } = require('mailparser');
const { createMailer } = require('../lib/mailer');
const { inviteEmail } = require('../lib/emails');

const DIR = process.env.PRUEBA_CORREO_DIR;
const CUENTA = { user: 'cuenta-de-prueba@ejemplo.com', pass: 'abcdefghijklmnop' };
const DESDE = `Proyecto en marcha <${CUENTA.user}>`;

function fallo(msg) { throw new Error(msg); }
function igual(a, b, msg) { if (a !== b) fallo(`${msg} (esperaba ${JSON.stringify(b)}, llegó ${JSON.stringify(a)})`); }

async function paso(nombre, fn) {
  try { await fn(); console.log('✓ ' + nombre); }
  catch (e) { e.paso = nombre; throw e; }
}

function servidor(secure) {
  const recibidos = [];
  const srv = new SMTPServer({
    secure,
    key: fs.readFileSync(path.join(DIR, 'srv.key')),
    cert: fs.readFileSync(path.join(DIR, 'srv.crt')),
    authMethods: ['PLAIN', 'LOGIN'],
    allowInsecureAuth: false, // sin cifrar no se puede entrar: si entra, iba por TLS
    logger: false,
    onAuth(auth, session, cb) {
      if (auth.username === CUENTA.user && auth.password === CUENTA.pass) return cb(null, { user: auth.username });
      return cb(Object.assign(new Error('Usuario o contraseña incorrectos'), { responseCode: 535 }));
    },
    onData(stream, session, cb) {
      const partes = [];
      stream.on('data', c => partes.push(c));
      stream.on('end', () => {
        recibidos.push({ raw: Buffer.concat(partes), usuario: session.user, sobre: session.envelope });
        cb();
      });
    }
  });
  return new Promise((ok, mal) => {
    srv.on('error', mal);
    srv.listen(0, () => ok({ srv, recibidos, puerto: srv.server.address().port }));
  });
}

async function probar(modo, secure) {
  const { srv, recibidos, puerto } = await servidor(secure);
  try {
    const opciones = { host: 'localhost', port: puerto, secure: String(secure), user: CUENTA.user, from: DESDE };
    const mailer = createMailer(Object.assign({ pass: CUENTA.pass }, opciones));

    await paso(`${modo}: conecta y comprueba el usuario`, async () => {
      if (!mailer.configured) fallo('El correo no se ha configurado como SMTP.');
      await mailer.verify();
    });

    await paso(`${modo}: la invitación llega bien`, async () => {
      const url = 'https://proyectos.ejemplo.com/acceso?token=abc123XYZ';
      const m = inviteEmail({ name: 'Ana Pérez', url, invitedBy: 'Raúl' });
      await mailer.send({ to: 'ana@ejemplo.com', subject: m.subject, html: m.html, text: m.text });
      igual(recibidos.length, 1, 'correos recibidos');
      const r = recibidos[0];
      igual(r.usuario, CUENTA.user, 'usuario con el que entró');
      igual(r.sobre.mailFrom.address, CUENTA.user, 'remitente del sobre');
      igual(r.sobre.rcptTo.map(x => x.address).join(','), 'ana@ejemplo.com', 'destinatario del sobre');
      const c = await simpleParser(r.raw);
      igual(c.subject, 'Proyecto en marcha · Ya tienes acceso', 'asunto');
      igual(c.from && c.from.value[0].address, CUENTA.user, 'remitente');
      igual(c.from && c.from.value[0].name, 'Proyecto en marcha', 'nombre del remitente');
      igual(c.to && c.to.value[0].address, 'ana@ejemplo.com', 'destinatario');
      if (!String(c.html).includes(url.replace(/&/g, '&amp;'))) fallo('La versión HTML no lleva el enlace.');
      if (!String(c.html).includes('Ana Pérez')) fallo('La versión HTML no lleva el nombre con tildes.');
      if (!String(c.text).includes(url)) fallo('La versión de texto no lleva el enlace.');
    });

    await paso(`${modo}: con una contraseña mala no deja entrar`, async () => {
      const malo = createMailer(Object.assign({ pass: 'contrasena-mala' }, opciones));
      let error = null;
      try { await malo.verify(); } catch (e) { error = e; }
      if (!error) fallo('Ha entrado con una contraseña mala.');
      igual(error.code, 'EAUTH', 'código de error');
    });
  } finally {
    await new Promise(r => srv.close(r));
  }
}

(async () => {
  try {
    await probar('TLS directo (como Gmail en el 465)', true);
    await probar('STARTTLS (puerto 587)', false);
    console.log('\nCorreo correcto.');
  } catch (e) {
    console.error(`\n✗ ${e.paso || 'Preparación'}: ${e.message}`);
    process.exitCode = 1;
  }
})();
