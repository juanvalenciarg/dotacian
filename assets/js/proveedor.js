/* Registro del proveedor (/proveedor#<invitación>): sube sus documentos, ve su perfil ya lleno
   y lo aprueba. No necesita cuenta: la llave va después de # y así no queda en los registros
   del servidor. Permisos en supabase_migration_alta_proveedores.sql; la lectura de los
   documentos en supabase/functions/alta-proveedor. */
(function () {
  const F = window.PerfilProveedor;
  const app = document.getElementById('pv-app');
  const token = location.hash.slice(1);
  const sb = supabase.createClient('https://awuhvewotmwelurmjvmu.supabase.co', 'sb_publishable_4WG86Fal8RQ3tV0sNXZIow_hikHt0Aq', { auth: { persistSession: false, storageKey: 'dotacian-proveedor' } });
  const DOCS = {
    constancia: ['Constancia de Situación Fiscal', 'La descargas gratis en el portal del SAT.'],
    acta: ['Acta Constitutiva', 'Solo si eres empresa. Puede estar escaneada.'],
  };

  let info = null;                                    // lo que devuelve purchase_invite_info
  const docs = { constancia: {}, acta: {} };          // { name, data, busy, error }
  let edits = {};                                     // lo que el proveedor escribió
  let editing = false, sending = false, note = '';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tell = (text) => { document.getElementById('pv-live').textContent = text; };

  const read = (key) => (docs.constancia.data || {})[key] || (docs.acta.data || {})[key] || { contact_name: info.contact_name, contact_email: info.contact_email }[key] || '';
  const value = (key) => key in edits ? edits[key] : read(key);
  const person = () => F.isPerson(value('rfc'));
  const doubtful = (f) => !!f[2] && !(f[0] in edits) && ((docs[f[2]].data || {}).doubtful || []).includes(f[0]);
  const ready = () => !!docs.constancia.data && (person() || !!docs.acta.data);
  const busy = () => docs.constancia.busy || docs.acta.busy;
  let asked = new Set(); // campos que se muestran como casilla aunque ya se hayan llenado

  function vDoc(kind) {
    const d = docs[kind], [title, hint] = DOCS[kind];
    const state = d.busy ? '<span class="pv-spin" aria-hidden="true"></span>' : d.data ? '<span class="pc-chip ok">Leído</span>' : '';
    const text = d.busy ? 'Leyendo tu documento. Puede tardar un minuto.' : d.data ? esc(d.name) : hint;
    return `<label class="pv-drop ${d.data ? 'done' : ''}" data-drop="${kind}"><input type="file" data-file="${kind}" accept="application/pdf,image/jpeg,image/png" ${d.busy || sending ? 'disabled' : ''}>
      <span class="pv-drop-t"><b>${title}</b><small>${text}</small></span>${state}${d.busy ? '' : `<span class="pv-pick">${d.data ? 'Cambiar' : 'Elegir archivo'}</span>`}</label>
      ${d.error ? `<p class="pd-error" role="alert">${esc(d.error)}</p>` : ''}`;
  }

  function vField(f) {
    const [key, label, , o] = f, v = value(key);
    if (doubtful(f) || (o.required && !v)) asked.add(key);
    if (editing || asked.has(key)) {
      const hint = !editing && (doubtful(f) ? 'No se lee bien. Confírmalo.' : !v ? 'No lo encontramos. Escríbelo.' : '');
      return `<label class="${o.long ? 'wide' : ''}">${label}${o.required ? '' : ' (opcional)'}<input name="${key}" type="${o.type || 'text'}" maxlength="600" ${o.required ? 'required' : ''} value="${esc(v)}">${hint ? `<small class="pp-note">${hint}</small>` : ''}</label>`;
    }
    return v ? `<div class="${o.long ? 'wide' : ''}"><dt>${label}</dt><dd>${esc(F.show(f, v))}</dd></div>` : '';
  }

  function vProfile() {
    if (!ready()) return '';
    const warn = [];
    if (F.isOld(value('issued_on'))) warn.push('Tu constancia tiene más de 3 meses. Si puedes, cambia el archivo por una reciente para que no te la pidan después.');
    if (!person() && !F.sameName(value('legal_name'), docs.acta.data.acta_name)) warn.push(`El acta es de “${esc(docs.acta.data.acta_name)}”, un nombre distinto al de tu constancia. Revisa que sean de la misma empresa.`);
    const groups = F.GROUPS.map(([title, fields]) => {
      const html = fields.filter(f => !(person() && f[2] === 'acta')).map(vField).join('');
      return html ? `<h3>${title}</h3><dl class="pc-brief pv-fields">${html}</dl>` : '';
    }).join('');
    const pending = asked.size > 0 && !editing;
    return `<form class="pc-card pc-form pv-profile" id="pv-profile"><h2 tabindex="-1">${pending ? 'Casi listo. Confirma lo marcado' : 'Tu perfil está listo'}</h2>
      <p class="pc-muted">Lo llenamos con tus documentos. Revísalo antes de aprobarlo.</p>
      ${warn.map(w => `<p class="pc-warn">${w}</p>`).join('')}${groups}
      ${note ? `<p class="pd-error" role="alert">${esc(note)}</p>` : ''}
      <div class="pv-foot">${editing ? '' : '<button type="button" class="pc-btn" data-act="edit">Corregir un dato</button>'}
        <button class="pc-btn primary big" ${sending || busy() ? 'disabled' : ''}>${sending ? 'Enviando…' : 'Aprobar y enviar'}</button></div></form>`;
  }

  const client = () => esc((info && info.company) || 'tu cliente');
  const card = (title, text, more = '') => `<section class="pc-new"><div class="pc-new-head"><p>${esc((info && info.company) || 'Dotacian')}</p><h1 tabindex="-1">${title}</h1><p>${text}</p>${more}</div></section>`;
  const CLOSED = {
    en_revision: () => ['¡Listo! Ya enviaste tu registro', `El equipo de Compras de ${client()} va a revisarlo. Si necesita algo más, te escribirá.`],
    aprobada: () => [`Ya eres proveedor de ${client()}`, `El equipo de Compras de ${client()} aprobó tu registro.`],
    vencida: () => ['Este enlace venció', `Pídele a ${client()} una invitación nueva.`],
    cancelada: () => ['Este enlace ya no está activo', `Pídele a ${client()} una invitación nueva.`],
  };

  // ── Avance: el registro y, cuando existan, las compras en las que eligieron a este proveedor ──
  const day = (d) => d ? new Date(d).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  // list = [nombre, fecha, texto mientras es la etapa actual]; at = etapa actual; si at pasa del final, todo está hecho
  const steps = (list, at) => `<ol class="pc-steps pv-track-steps">${list.map(([name, when, now], i) => `<li class="${i < at ? 'done' : i === at ? 'now' : ''}" ${i === at ? 'aria-current="step"' : ''}><b>${name}</b>${i < at ? day(when) || 'Completado' : i === at ? now : 'Pendiente'}</li>`).join('')}</ol>`;
  const STAGES = [['documentos', 'Documentos', 'Compras reúne tus documentos'], ['aprobacion', 'Aprobación', 'La empresa revisa la compra'], ['contrato', 'Contrato', 'Se acuerdan los términos'], ['cerrado', 'Contratado', '']];
  let progress = false; // el avance está a la vista

  function vProgress() {
    const ok = info.status === 'aprobada', buys = info.purchases || [];
    return `<section class="pc-card pv-track" id="pv-track"><h2 tabindex="-1">Tu registro</h2>
      ${steps([['Enviado', info.submitted_at, ''], ['En revisión', info.approved_at, `Lo tiene Compras de ${client()}`], ['Aprobado', info.approved_at, '']], ok ? 3 : 1)}
      ${buys.map(p => {
        const at = STAGES.findIndex(s => s[0] === p.stage);
        // La fecha de una etapa terminada es cuando empezó la siguiente
        return `<h2>${esc(p.title)}</h2>${steps(STAGES.map(([, name, now], i) => [name, p.dates[(STAGES[i + 1] || STAGES[i])[0]], now]), p.stage === 'cerrado' ? 4 : at)}`;
      }).join('')}
      ${buys.length ? '' : `<p class="pc-muted">${ok ? `Cuando ${client()} te elija para una compra, verás aquí su avance.` : 'Después de la aprobación, verás aquí el avance de tus compras.'}</p>`}
      <p class="pc-muted">Guarda este enlace para consultar tu avance cuando quieras.</p></section>`;
  }
  async function showProgress() {
    const { data, error } = await sb.rpc('purchase_invite_info', { p_token: token });
    if (error) console.error('Avance:', error); // se muestra lo último que se supo
    if (data) info = data;
    progress = true; render();
    const h = app.querySelector('#pv-track h2');
    if (h) h.focus();
  }

  function render() {
    if (!info || CLOSED[info.status]) {
      const sent = info && ['en_revision', 'aprobada'].includes(info.status);
      const more = sent ? `<button type="button" class="pc-btn primary" data-act="progress">${progress ? 'Actualizar avance' : 'Ver el avance'}</button>` : '';
      app.innerHTML = card(...CLOSED[info ? info.status : 'cancelada'](), more) + (sent && progress ? vProgress() : '');
      return;
    }
    // Una lectura puede terminar mientras la persona escribe: se conserva su lugar
    const el = document.activeElement, name = el && el.name, at = name && el.type === 'text' ? el.selectionStart : null;
    app.innerHTML = `${card('Regístrate como proveedor', 'Sube tus documentos. Nosotros llenamos tu perfil y tú solo lo apruebas.')}
      <section class="pv-body">${info.note ? `<div class="pc-warn"><b>Compras de ${client()} pidió una corrección:</b> ${esc(info.note)}</div>` : ''}
        <div class="pv-docs">${vDoc('constancia')}${docs.constancia.data && person() ? '' : vDoc('acta')}</div>
        <p class="pc-muted pc-note">PDF de hasta 20 MB, o foto de hasta 5 MB. Una inteligencia artificial lee tus archivos para llenar el perfil. Los recibe ${esc(info.company)}.</p>
        ${vProfile()}</section>`;
    const back = name && app.querySelector(`[name="${name}"]`);
    if (back) { back.focus({ preventScroll: true }); if (at !== null) back.setSelectionRange(at, at); }
  }

  async function upload(kind, file) {
    const d = docs[kind];
    if (!file || d.busy || sending) return;
    const photo = file.type.startsWith('image/');
    d.error = file.size > 20 * 1048576 ? 'El archivo pesa más de 20 MB.' : photo && file.size > 5 * 1048576 ? 'La foto pesa más de 5 MB. Súbela más ligera o en PDF.' : '';
    if (d.error) return render();
    d.busy = true; note = '';
    render(); tell(`Leyendo ${DOCS[kind][0]}`);
    const was = ready();
    try {
      const body = new FormData();
      body.append('token', token); body.append('kind', kind); body.append('file', file);
      const { data, error } = await sb.functions.invoke('alta-proveedor', { body });
      if (error) {
        const res = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
        throw Object.assign(new Error((res && res.error) || error.message), { known: !!(res && res.error) });
      }
      Object.assign(d, { name: data.name, data: data.data });
      // El documento nuevo manda sobre lo que se había corregido del anterior
      F.FIELDS.filter(f => f[2] === kind).forEach(f => { delete edits[f[0]]; asked.delete(f[0]); });
      tell('Documento leído');
    } catch (err) {
      console.error('Registro:', err);
      d.error = err.known ? `${err.message}.` : 'No pudimos subir el archivo. Revisa tu conexión e inténtalo de nuevo.';
    }
    d.busy = false;
    render();
    if (!was && ready()) { const h = app.querySelector('.pv-profile h2'); h.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); h.focus({ preventScroll: true }); }
  }

  async function submit() {
    if (sending || busy() || !ready()) return;
    sending = true; note = ''; render();
    const profile = Object.fromEntries(F.FIELDS.filter(f => !(person() && f[2] === 'acta')).map(f => [f[0], value(f[0])]));
    const { error } = await sb.rpc('purchase_invite_submit', { p_token: token, p_profile: profile });
    sending = false;
    if (error) {
      console.error('Registro:', error);
      note = error.code === 'P0001' ? `${error.message}.` : 'No se pudo enviar. Inténtalo de nuevo.';
      return render();
    }
    Object.assign(info, { status: 'en_revision', submitted_at: new Date().toISOString() });
    render(); window.scrollTo(0, 0); app.querySelector('h1').focus();
  }

  app.addEventListener('change', (e) => { const k = e.target.dataset.file; if (k) upload(k, e.target.files[0]); });
  app.addEventListener('input', (e) => { if (e.target.name) edits[e.target.name] = e.target.value.trim(); });
  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act=progress]');
    if (b && !b.disabled) { b.disabled = true; showProgress(); }
    if (e.target.closest('[data-act=edit]')) { editing = true; render(); app.querySelector('.pv-profile input').focus(); }
  });
  app.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  for (const type of ['dragover', 'dragleave', 'drop']) document.addEventListener(type, (e) => {
    e.preventDefault(); // fuera de los recuadros, el navegador abriría el archivo
    const box = e.target.closest && e.target.closest('[data-drop]');
    document.querySelectorAll('.pv-drop.over').forEach(x => x.classList.remove('over'));
    if (!box) return;
    if (type === 'dragover') box.classList.add('over');
    if (type === 'drop') upload(box.dataset.drop, e.dataTransfer.files[0]);
  });
  window.addEventListener('hashchange', () => location.reload());

  async function init() {
    if (/^[0-9a-f]{64}$/.test(token)) {
      const { data, error } = await sb.rpc('purchase_invite_info', { p_token: token });
      if (error) throw error;
      info = data;
    }
    if (info && info.files) {
      for (const [kind, f] of Object.entries(info.files)) Object.assign(docs[kind], f);
      // Si Compras lo devolvió, se conserva lo que el proveedor ya había corregido
      F.FIELDS.forEach(([key]) => { const v = info.profile[key]; if (v && v !== read(key)) edits[key] = v; });
    }
    render();
  }
  init().catch(err => {
    console.error('Error al abrir el registro:', err);
    app.innerHTML = '<div class="pc-empty"><h3>No pudimos abrir tu registro</h3><p>Revisa tu conexión y recarga la página.</p></div>';
  });
})();
