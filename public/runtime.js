// Puente entre la app y el servidor: datos, cambios en vivo y sesión.
(() => {
  'use strict';
  const enc = encodeURIComponent;
  const toLogin = () => { location.href = '/acceso?siguiente=' + enc(location.pathname + location.hash); };

  async function api(method, url, body) {
    let r;
    try {
      r = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Pem': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) { throw { code: 'unavailable', message: 'Sin conexión con el servidor.' }; }
    if (r.status === 401) { toLogin(); throw { code: 'revoked', message: 'Tienes que entrar de nuevo.' }; }
    let j = null;
    try { j = await r.json(); } catch (e) {}
    if (!r.ok) throw { code: (j && j.code) || (r.status >= 500 ? 'unavailable' : 'invalid_argument'), message: (j && j.message) || r.statusText };
    return j;
  }

  const meta = { fromCache: false, hasPendingWrites: false };
  const copy = d => d == null ? undefined : JSON.parse(JSON.stringify(d));
  const snapDoc = (id, d) => ({ id, exists: d != null, data: () => copy(d), metadata: meta });
  const lastSeg = p => p.slice(p.lastIndexOf('/') + 1);
  const parentOf = p => p.slice(0, p.lastIndexOf('/'));
  const nid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  /* cambios en vivo */
  const subs = new Set();
  let es = null, retry = 0;
  function connect() {
    es = new EventSource('/api/eventos');
    es.addEventListener('hola', () => { retry = 0; subs.forEach(s => s.refresh()); });
    es.onmessage = ev => {
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.resync) subs.forEach(s => s.refresh());
      else if (m.path) subs.forEach(s => s.apply(m.path, m.data));
    };
    es.onerror = () => {
      if (es.readyState !== 2) return;
      setTimeout(() => api('GET', '/api/yo').then(connect, () => {}), Math.min(30000, 2000 * ++retry));
    };
  }

  function listen(s) {
    subs.add(s);
    if (!es) connect(); else s.refresh();
    return () => subs.delete(s);
  }

  function docRef(path) {
    const id = lastSeg(path);
    return {
      id, path,
      get: () => api('GET', '/api/doc?ruta=' + enc(path)).then(r => snapDoc(id, r.data)),
      set: data => api('PUT', '/api/doc', { ruta: path, datos: data }).then(() => {}),
      update: data => api('PATCH', '/api/doc', { ruta: path, datos: data }).then(() => {}),
      delete: () => api('DELETE', '/api/doc?ruta=' + enc(path)).then(() => {}),
      acquire: async () => ({ acquired: true }),
      onSnapshot(next, error) {
        let cur;
        return listen({
          refresh: () => api('GET', '/api/doc?ruta=' + enc(path)).then(r => { cur = r.data; next(snapDoc(id, cur)); }, e => error && error(e)),
          apply: (p, d) => { if (p === path) { cur = d; next(snapDoc(id, cur)); } }
        });
      },
      collection: sub => colRef(path + '/' + sub)
    };
  }

  function query(path, where) {
    const url = () => '/api/col?ruta=' + enc(path) + (where ? '&campo=' + enc(where[0]) + '&valor=' + enc(JSON.stringify(where[2])) : '');
    const snapCol = cache => {
      const docs = [...cache.keys()].sort().map(id => snapDoc(id, cache.get(id)));
      return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: meta };
    };
    const q = {
      where: (field, op, value) => query(path, [field, op, value]),
      orderBy: () => q,
      limit: () => q,
      get: () => api('GET', url()).then(r => snapCol(new Map(r.docs.map(d => [d.id, d.data])))),
      onSnapshot(next, error) {
        const cache = new Map();
        return listen({
          refresh: () => api('GET', url()).then(r => { cache.clear(); for (const d of r.docs) cache.set(d.id, d.data); next(snapCol(cache)); }, e => error && error(e)),
          apply: (p, d) => {
            if (parentOf(p) !== path) return;
            const id = lastSeg(p);
            if (d == null || (where && d[where[0]] !== where[2])) { if (!cache.delete(id)) return; } else cache.set(id, d);
            next(snapCol(cache));
          }
        });
      }
    };
    return q;
  }

  function colRef(path) {
    return Object.assign(query(path, null), {
      path,
      doc: id => docRef(path + '/' + (id || nid())),
      add: async data => { const r = docRef(path + '/' + nid()); await r.set(data); return r; }
    });
  }

  const db = { doc: docRef, collection: colRef };

  let meP = null;
  const me = () => meP || (meP = api('GET', '/api/yo'));
  const user = {
    isOwner: async () => false,
    canEdit: async () => false,
    can: async () => true,
    me: async () => { const m = await me(); return { id: m.id, name: m.nombre, avatarUrl: '', color: '#0c66e4', email: m.email, isOwner: false, canEdit: false }; },
    id: async () => (await me()).id,
    name: async () => (await me()).nombre,
    email: async () => (await me()).email,
    avatarUrl: async () => null,
    profiles: ids => api('POST', '/api/perfiles', { ids: [].concat(ids) }),
    search: async () => []
  };

  window.plataforma = {
    use: async name => name === 'db' ? db : name === 'user' ? user : null,
    sesion: {
      salir: () => api('POST', '/api/salir').then(() => { location.href = '/acceso'; }),
      cambiarClave: (actual, nueva) => api('POST', '/api/clave', { actual, nueva }),
      invitar: persona => api('POST', '/api/invitar', { persona })
    }
  };
})();
