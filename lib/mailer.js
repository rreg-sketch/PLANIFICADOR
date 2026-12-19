'use strict';
// Envío de correo por SMTP (por ejemplo, Gmail con contraseña de aplicación).
// Si no hay SMTP configurado, los correos se guardan como archivos en
// DATA_DIR/correos-de-prueba para poder revisarlos sin enviar nada.
const fs = require('node:fs');
const path = require('node:path');

// secure: 'true' = TLS desde el principio (Gmail en el 465); 'false' = STARTTLS (587).
// Si no se indica, se decide por el puerto.
function createMailer({ host, port, secure, user, pass, from, dataDir, dirName }) {
  if (host) {
    const nodemailer = require('nodemailer');
    const p = Number(port) || 465;
    const tls = secure === 'true' || secure === true ? true : secure === 'false' || secure === false ? false : p === 465;
    const transport = nodemailer.createTransport({ host, port: p, secure: tls, auth: user ? { user, pass } : undefined });
    const sender = from || user;
    return {
      configured: true,
      sender,
      send: m => transport.sendMail({ from: sender, to: m.to, subject: m.subject, html: m.html, text: m.text }),
      verify: () => transport.verify()
    };
  }
  const dir = path.join(dataDir, dirName || 'correos-de-prueba');
  return {
    configured: false,
    sender: '',
    async send(m) {
      fs.mkdirSync(dir, { recursive: true });
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 7)}.json`;
      fs.writeFileSync(path.join(dir, name), JSON.stringify(m, null, 1));
      console.log(`[correo sin enviar: falta SMTP] para ${m.to}: ${m.subject}`);
      return { messageId: name };
    },
    verify: async () => true
  };
}

module.exports = { createMailer };
