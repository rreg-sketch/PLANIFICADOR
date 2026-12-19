'use strict';
// Permisos. El servidor los aplica siempre, haga lo que haga el navegador.
// Roles: lector (solo ve), editor (edita los tableros que ve), admin (todo).
// Los proyectos privados solo los ven sus miembros y los administradores.

function boardAccess(store, ctx, bid) {
  if (ctx.role === 'admin') return 'admin';
  const b = store.get('boards/' + bid);
  if (!b || b.data.template) return 'none';
  const acl = store.get('acl/' + bid);
  const a = acl ? acl.data : null;
  if (a && a.vis === 'privado' && !(a.m && a.m[ctx.persona])) return 'none';
  return ctx.role === 'editor' ? 'editor' : 'lector';
}

function canRead(store, ctx, segs, data) {
  const top = segs[0];
  switch (top) {
    case 'people': case 'acl': case 'ajustes':
      return true;
    case 'config':
      return segs[1] === 'correo';
    case 'boards':
      return segs.length < 2 || boardAccess(store, ctx, segs[1]) !== 'none';
    case 'buzon':
      return !!data && data.para === ctx.persona;
    case 'avisos':
      return ctx.role === 'admin';
    case 'requests':
      return false;
    case 'data':
      return segs[1] === 'users' && segs[2] === ctx.persona;
    default:
      return false;
  }
}

// op: 'set' | 'update' | 'delete'; old: datos actuales o null; patch: lo que llega.
function canWrite(store, ctx, segs, op, old, patch) {
  const top = segs[0], admin = ctx.role === 'admin';
  switch (top) {
    case 'people':
      if (admin) return true;
      // cada persona puede cambiar su propia configuración de avisos
      return segs[1] === ctx.persona && op === 'update' && !!old && Object.keys(patch || {}).every(k => k === 'avisos');
    case 'acl': case 'ajustes':
      return admin;
    case 'boards': {
      if (segs.length === 2) {
        if (!old || op === 'delete') return admin;
        const acc = boardAccess(store, ctx, segs[1]);
        if (!(acc === 'admin' || acc === 'editor')) return false;
        // solo un administrador convierte un proyecto en plantilla o lo archiva
        const next = op === 'update' ? Object.assign({}, old, patch) : patch;
        return admin || (!!next.template === !!old.template && !!next.closed === !!old.closed);
      }
      const acc = boardAccess(store, ctx, segs[1]);
      return acc === 'admin' || acc === 'editor';
    }
    case 'avisos':
      return op === 'set' ? !old : admin;
    case 'buzon':
      if (op === 'set' && !old) return true;
      return !!old && old.para === ctx.persona;
    case 'data':
      return segs[1] === 'users' && segs[2] === ctx.persona;
    default:
      return false;
  }
}

module.exports = { boardAccess, canRead, canWrite };
