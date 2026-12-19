'use strict';
// Plantillas de correo: invitación, recuperar contraseña y el resumen de avisos.
const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function frame(title, inner, footer) {
  return `<div style="margin:0;padding:24px 12px;background:#f1f2f4;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172b4d">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;border-collapse:separate">`
    + `<tr><td style="padding:20px 24px 4px"><p style="margin:0 0 4px;font-size:13px;color:#626f86">Proyecto en marcha</p><h1 style="margin:0 0 12px;font-size:20px;line-height:1.3">${E(title)}</h1></td></tr>`
    + inner
    + `<tr><td style="padding:12px 24px 20px;font-size:12px;line-height:1.5;color:#626f86">${footer}</td></tr></table></div>`;
}

const button = (url, label) => `<tr><td style="padding:16px 24px 8px"><a href="${E(url)}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#0c66e4;color:#ffffff;font-weight:600;font-size:14px;text-decoration:none">${E(label)}</a></td></tr>`;
const para = html => `<tr><td style="padding:0 24px"><p style="margin:0 0 12px;font-size:15px;line-height:1.5">${html}</p></td></tr>`;

function inviteEmail({ name, url, invitedBy, reset }) {
  const hola = `Hola${name ? ', ' + E(name) : ''}:`;
  if (reset) {
    const html = frame('Cambia tu contraseña', para(hola) + para('Para elegir una contraseña nueva, pulsa el botón. El enlace caduca en 2 horas y solo sirve una vez.') + button(url, 'Elegir contraseña nueva'),
      'Si no lo has pedido tú, ignora este correo: tu contraseña no cambia.');
    const text = `Proyecto en marcha — Cambia tu contraseña\n\n${hola.replace(/&[a-z#0-9]+;/g, '')}\n\nPara elegir una contraseña nueva, entra aquí (caduca en 2 horas):\n${url}\n\nSi no lo has pedido tú, ignora este correo.`;
    return { subject: 'Proyecto en marcha · Cambia tu contraseña', html, text };
  }
  const by = invitedBy ? `${E(invitedBy)} te ha dado acceso` : 'Te han dado acceso';
  const html = frame('Ya tienes acceso a Proyecto en marcha', para(hola) + para(`${by} a Proyecto en marcha, la herramienta de proyectos del equipo. Para entrar, crea tu contraseña. El enlace caduca en 7 días.`) + button(url, 'Crear mi contraseña'),
    'Después podrás entrar siempre con tu correo y tu contraseña.');
  const text = `Proyecto en marcha — Ya tienes acceso\n\nHola${name ? ', ' + name : ''}:\n\n${invitedBy ? invitedBy + ' te ha dado acceso' : 'Te han dado acceso'} a Proyecto en marcha. Crea tu contraseña aquí (caduca en 7 días):\n${url}`;
  return { subject: 'Proyecto en marcha · Ya tienes acceso', html, text };
}

module.exports = { E, frame, button, inviteEmail };
