'use strict';
// Envío de avisos por correo y recordatorios en la campana.
// Respeta la configuración de cada persona: canales, frecuencia (cada hora,
// diario o semanal), días laborables, vacaciones, proyectos silenciados,
// antelación de fechas límite y entregas de proyectos.
const crypto = require('node:crypto');
const { E, frame, button } = require('./emails');

const TZ = 'Europe/Madrid';
const EV = ['asignada', 'quitada', 'comentario', 'movida', 'completada', 'fecha', 'vence', 'equipo', 'estado', 'entrega', 'solicitud'];
const MAIL_OFF = new Set(['quitada', 'completada', 'fecha', 'estado']);
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const FRECUENCIA = 'Revisión cada hora, de 8:00 a 20:00, hora de Madrid';
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' });

function madrid(d) {
  const p = Object.fromEntries(fmt.formatToParts(d).map(x => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, wd: WD.indexOf(p.weekday) };
}
const isYmd = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const daysBetween = (a, b) => { const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number); return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 864e5); };
const localYmd = iso => { const d = new Date(iso); return isNaN(d) ? null : madrid(d).ymd; };
const fdate = (s, today) => { const [y, m, d] = s.split('-').map(Number); return `${d} ${MESES[m - 1]}` + (s.slice(0, 4) === today.slice(0, 4) ? '' : ` ${y}`); };
const inDays = n => n === 0 ? 'hoy' : n === 1 ? 'mañana' : `en ${n} días`;
const isInt = v => Number.isInteger(v);
const bool = (v, d) => typeof v === 'boolean' ? v : d;
const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};

function baseCfg() {
  const ev = {};
  for (const k of EV) ev[k] = { mail: !MAIL_OFF.has(k), app: true };
  return { canal: { mail: true, app: true }, pausa: false, hasta: null, freq: 'hora', hora: 8, laborables: true, dias: 1, vencidas: 'una', silencio: [], ev };
}

function norm(raw, base) {
  const o = JSON.parse(JSON.stringify(base)), r = obj(raw);
  if (r.v !== 2) {
    for (const k of ['asignada', 'comentario', 'movida', 'vence']) if (typeof r[k] === 'boolean') o.ev[k].mail = r[k];
    return o;
  }
  const c = obj(r.canal);
  o.canal = { mail: bool(c.mail, base.canal.mail), app: bool(c.app, base.canal.app) };
  o.pausa = bool(r.pausa, base.pausa);
  o.hasta = isYmd(r.hasta) ? r.hasta : null;
  o.freq = ['hora', 'dia', 'semana'].includes(r.freq) ? r.freq : base.freq;
  o.hora = isInt(r.hora) && r.hora >= 8 && r.hora <= 20 ? r.hora : base.hora;
  o.laborables = bool(r.laborables, base.laborables);
  o.dias = isInt(r.dias) && [0, 1, 2, 3, 7].includes(r.dias) ? r.dias : base.dias;
  o.vencidas = ['una', 'diario'].includes(r.vencidas) ? r.vencidas : base.vencidas;
  o.silencio = Array.isArray(r.silencio) ? r.silencio.filter(x => typeof x === 'string') : [];
  const ev = obj(r.ev);
  for (const k of EV) { const x = obj(ev[k]); o.ev[k] = { mail: bool(x.mail, base.ev[k].mail), app: bool(x.app, base.ev[k].app) }; }
  return o;
}

async function runAvisos({ store, mailer, appUrl, now = new Date(), log = console.log }) {
  const { ymd: today, hour, wd } = madrid(now);
  const nowIso = now.toISOString();
  const people = Object.fromEntries(store.list('people').map(d => [d.id, d.data]));
  const avisos = store.list('avisos');
  const confDoc = store.get('config/correo');
  const conf = confDoc ? confDoc.data : {};
  const aj = store.get('ajustes/avisos');
  const defaults = norm(aj ? aj.data : null, baseCfg());
  const boards = Object.fromEntries(store.list('boards').filter(b => !b.data.template && !b.data.closed).map(b => [b.id, b.data]));
  const cache = {};
  const boardData = bid => cache[bid] || (cache[bid] = {
    cards: store.list(`boards/${bid}/cards`),
    lists: Object.fromEntries(store.list(`boards/${bid}/lists`).map(l => [l.id, l.data]))
  });
  const state = JSON.parse(JSON.stringify(obj(conf.personas)));
  const pname = pid => (people[pid] && (people[pid].name || people[pid].email)) || 'Alguien';

  function dueCards(pid, p, cfg, prev, windowDays) {
    const out = [];
    for (const [bid, b] of Object.entries(boards)) {
      if (cfg.silencio.includes(bid)) continue;
      const { cards, lists } = boardData(bid);
      for (const { id: cid, data: c } of cards) {
        const ms = Array.isArray(c.members) ? c.members : [];
        if (c.archived || c.done || !c.due || !(ms.includes(pid) || (p.account && ms.includes(p.account)))) continue;
        const l = lists[c.listId];
        if (!l || l.archived) continue;
        const dd = localYmd(c.due);
        if (!dd) continue;
        const n = daysBetween(today, dd);
        let txt;
        if (n >= 0 && n <= windowDays) txt = 'vence ' + inDays(n);
        else if (n < 0 && (cfg.vencidas === 'diario' || !prev || dd >= prev)) txt = `venció el ${fdate(dd, today)}`;
        else continue;
        out.push({ n, board: bid, proyecto: b.title || '', tarjeta: cid, titulo: c.title || '', lista: l.title || '', txt });
      }
    }
    return out.sort((a, b) => a.n - b.n);
  }

  function deliveries(pid, cfg, prev) {
    const out = [];
    for (const [bid, b] of Object.entries(boards)) {
      if (b.owner !== pid || cfg.silencio.includes(bid) || b.status === 'hecho' || !isYmd(b.end)) continue;
      const n = daysBetween(today, b.end), pn = prev ? daysBetween(prev, b.end) : null;
      if (![7, 1, -1].some(t => n <= t && (pn === null || pn > t))) continue;
      out.push({ n, board: bid, proyecto: b.title || '', txt: n >= 0 ? 'la entrega es ' + inDays(n) : `va con retraso: la entrega era el ${fdate(b.end, today)}` });
    }
    return out;
  }

  function sentence(av) {
    const who = E(av.por ? pname(av.por) : 'Alguien');
    const t = `«${E(av.titulo || 'una tarjeta')}»`, pj = `«${E(av.proyecto || 'un proyecto')}»`, d = E(av.detalle);
    switch (av.tipo) {
      case 'asignada': return `${who} te ha asignado <b>${t}</b>`;
      case 'quitada': return `${who} te ha quitado de <b>${t}</b>`;
      case 'comentario': return `${who} ha comentado en <b>${t}</b>: «${d.slice(0, 300)}»`;
      case 'movida': return `<b>${t}</b> ha cambiado de lista: ${d}`;
      case 'completada': return `${who} ha completado <b>${t}</b>`;
      case 'fecha': return `${who} ha cambiado la fecha límite de <b>${t}</b>: ${d}`;
      case 'equipo': return `${who} te ha añadido al proyecto <b>${pj}</b>`;
      case 'estado': return `<b>${pj}</b> ha cambiado de estado: ${d}`;
      case 'solicitud': return `${d || 'Alguien'} ha pedido acceso a la app`;
      case 'prueba': return 'Aviso de prueba: si lees esto, los avisos por correo funcionan.';
      default: return d || 'Aviso';
    }
  }

  const row = (main, sub, badge, color) => `<tr><td style="padding:10px 0;border-top:1px solid #dcdfe4">${badge ? `<span style="display:inline-block;padding:1px 6px;border-radius:4px;background:${color[0]};color:${color[1]};font-size:12px;font-weight:600">${E(badge)}</span> ` : ''}${main}${sub ? `<br><span style="color:#626f86;font-size:13px">${sub}</span>` : ''}</td></tr>`;
  const section = (title, rows) => rows.length ? `<h2 style="margin:20px 0 8px;font-size:15px">${title}</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.45">${rows.join('')}</table>` : '';
  const plain = s => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

  const pending = {};
  const toDelete = new Set();
  for (const a of avisos) {
    const p = a.data.para;
    const ps = typeof p === 'string' ? [p] : Array.isArray(p) ? p.filter(x => typeof x === 'string') : [];
    if (!ps.length) toDelete.add(a.id);
    for (const pid of ps) (pending[pid] = pending[pid] || []).push(a);
  }
  for (const pid of Object.keys(pending)) {
    if (!people[pid] || people[pid].active === false) { for (const a of pending[pid]) toDelete.add(a.id); delete pending[pid]; }
  }

  let sent = 0, newBells = 0;
  const errors = [];
  for (const [pid, p] of Object.entries(people)) {
    if (p.active === false) continue;
    const cfg = norm(p.avisos, defaults);
    const st = state[pid] = obj(state[pid]);
    const mine = (pending[pid] || []).slice().sort((a, b) => String(a.data.en || '').localeCompare(String(b.data.en || '')));
    const vac = !!cfg.hasta && cfg.hasta >= today;

    // recordatorios en la campana: una vez al día, desde las 8:00
    if (!cfg.pausa && cfg.canal.app && hour >= 8 && st.fechasApp !== today && (cfg.ev.vence.app || cfg.ev.entrega.app)) {
      const items = (cfg.ev.vence.app ? dueCards(pid, p, cfg, st.fechasApp, cfg.dias) : [])
        .concat(cfg.ev.entrega.app ? deliveries(pid, cfg, st.fechasApp).map(x => Object.assign(x, { tipo: 'entrega', tarjeta: '', titulo: '', lista: '' })) : []);
      for (const x of items) {
        await store.set('buzon/r' + crypto.randomBytes(8).toString('hex'), { para: pid, leido: false, tipo: x.tipo || 'vence', board: x.board, proyecto: String(x.proyecto).slice(0, 200), tarjeta: x.tarjeta || '', titulo: String(x.titulo || '').slice(0, 300), lista: String(x.lista || '').slice(0, 120), detalle: x.txt, por: null, porCuenta: null, en: nowIso });
        newBells++;
      }
      st.fechasApp = today;
    }

    const email = String(p.email || '').trim();
    if (cfg.pausa || !cfg.canal.mail || !email || vac) { for (const a of mine) toDelete.add(a.id); continue; }
    if (cfg.laborables && wd >= 5) continue;
    const due = cfg.freq === 'hora' || (hour >= cfg.hora && st.ultimoResumen !== today && (cfg.freq === 'dia' || wd === 0));
    if (!due) continue;
    const wantDates = st.fechasMail !== today && hour >= 8 && (cfg.ev.vence.mail || cfg.ev.entrega.mail);
    const nov = mine.filter(a => a.data.tipo === 'prueba' || (obj(cfg.ev[a.data.tipo]).mail && !cfg.silencio.includes(a.data.board || '')));
    for (const a of mine) if (!nov.includes(a)) toDelete.add(a.id);
    const windowDays = cfg.freq === 'semana' ? Math.max(cfg.dias, 6) : cfg.dias;
    const fs = wantDates && cfg.ev.vence.mail ? dueCards(pid, p, cfg, st.fechasMail, windowDays) : [];
    const es = wantDates && cfg.ev.entrega.mail ? deliveries(pid, cfg, st.fechasMail) : [];
    const prevState = Object.assign({}, st);
    if (wantDates) st.fechasMail = today;
    if (cfg.freq !== 'hora') st.ultimoResumen = today;
    if (!nov.length && !fs.length && !es.length) continue;

    const parts = [];
    if (nov.length) parts.push(`${nov.length} ${nov.length === 1 ? 'novedad' : 'novedades'}`);
    if (fs.length) parts.push(`${fs.length} ${fs.length === 1 ? 'fecha límite' : 'fechas límite'}`);
    if (es.length) parts.push(`${es.length} ${es.length === 1 ? 'entrega' : 'entregas'}`);
    const summary = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' y ' + parts[parts.length - 1] : parts[0];
    const title = (cfg.freq === 'semana' ? 'Tu resumen semanal: ' : cfg.freq === 'dia' ? 'Tu resumen del día: ' : 'Tienes ') + summary;
    const name = String(p.name || '').trim();
    const rowsN = nov.map(a => row(sentence(a.data), [E(a.data.proyecto), ['asignada', 'quitada', 'comentario', 'completada', 'fecha'].includes(a.data.tipo) ? E(a.data.lista) : ''].filter(Boolean).join(' · ')));
    const rowsF = fs.map(x => row(`<b>«${E(x.titulo)}»</b> ${E(x.txt)}`, `${E(x.proyecto)} · ${E(x.lista)}`, x.n < 0 ? 'Vencida' : x.n === 0 ? 'Hoy' : 'Pronto', x.n < 0 ? ['#c9372c', '#ffffff'] : ['#f5cd47', '#172b4d']));
    const rowsE = es.map(x => row(`<b>«${E(x.proyecto)}»</b>: ${E(x.txt)}`, 'Eres el responsable del proyecto'));
    const html = frame(title,
      `<tr><td style="padding:0 24px"><p style="margin:0;font-size:15px;line-height:1.5">Hola${name ? ', ' + E(name) : ''}:</p>${section('Novedades en tus tarjetas y proyectos', rowsN)}${section('Fechas límite', rowsF)}${section('Entregas de proyectos', rowsE)}</td></tr>` + button(appUrl, 'Abrir Proyecto en marcha'),
      'Recibes este correo porque estás en el equipo de Proyecto en marcha. Para elegir qué avisos recibes y cuándo, pulsa en tu foto, arriba a la derecha de la app, y entra en «Configurar mis avisos».');
    const text = [`Proyecto en marcha — ${title}`, '', `Hola${name ? ', ' + name : ''}:`, ''];
    for (const [h, rows] of [['NOVEDADES', nov.map(a => sentence(a.data))], ['FECHAS LÍMITE', fs.map(x => `«${E(x.titulo)}» ${E(x.txt)} (${E(x.proyecto)})`)], ['ENTREGAS', es.map(x => `«${E(x.proyecto)}»: ${E(x.txt)}`)]]) {
      if (rows.length) text.push(h, ...rows.map(r => '- ' + plain(r)), '');
    }
    text.push(`Abrir Proyecto en marcha: ${appUrl}`, '', 'Para elegir qué avisos recibes, pulsa en tu foto, arriba a la derecha de la app, y entra en «Configurar mis avisos».');
    try {
      await mailer.send({ to: email, subject: `Proyecto en marcha · ${summary[0].toUpperCase()}${summary.slice(1)}`, html, text: text.join('\n') });
      sent++;
      for (const a of nov) toDelete.add(a.id);
    } catch (e) {
      errors.push(`${email}: ${e && e.message ? e.message : e}`);
      state[pid] = prevState;
    }
  }

  for (const id of toDelete) await store.delete('avisos/' + id);

  // limpieza: avisos leídos de la campana con más de 90 días
  if (hour === 8 && conf.limpieza !== today) {
    const limit = new Date(now.getTime() - 90 * 864e5).toISOString();
    for (const b of store.list('buzon')) if (String(b.data.en || '') < limit) await store.delete('buzon/' + b.id);
  }

  const next = Object.assign({}, conf, {
    activo: mailer.configured, remitente: mailer.sender, frecuencia: FRECUENCIA, ultimaRevision: nowIso, personas: state,
    limpieza: hour === 8 ? today : conf.limpieza || null
  });
  if (sent) next.ultimoEnvio = nowIso;
  if (errors.length) next.ultimoError = errors.join(' · ').slice(0, 500); else delete next.ultimoError;
  await store.set('config/correo', next);
  if (sent || errors.length || newBells) log(`[avisos] ${sent} correos enviados, ${newBells} recordatorios en la app${errors.length ? ', errores: ' + errors.join(' · ') : ''}`);
  return { sent, newBells, errors, deleted: toDelete.size };
}

function startScheduler({ store, mailer, appUrl, minute = 2, log = console.log }) {
  let lastKey = '', running = false;
  const tick = async () => {
    const m = madrid(new Date());
    const key = `${m.ymd}-${m.hour}`;
    if (running || key === lastKey || m.hour < 8 || m.hour > 20 || m.minute < minute) return;
    lastKey = key;
    running = true;
    try { await runAvisos({ store, mailer, appUrl, log }); } catch (e) { log('[avisos] error: ' + (e && e.stack || e)); }
    running = false;
  };
  setInterval(tick, 20000).unref();
  setTimeout(tick, 3000).unref();
}

module.exports = { runAvisos, startScheduler, madrid, norm, baseCfg };
