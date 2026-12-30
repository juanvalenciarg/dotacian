/* Enlace externo de Dot (/pedir/<empresa>): la persona entra con un código que llega a su
   correo de trabajo, conversa y envía su solicitud a Compras. No necesita cuenta de empresa.
   Permisos en supabase_migration_dot_enlace.sql; datos y conversación en portal-store.js. */
(function () {
  const app = document.getElementById('pd-app');
  // En local no hay rewrites: pedir.html?e=<empresa>
  const slug = (location.pathname.match(/^\/pedir\/([^/]+)/) || [])[1] || new URLSearchParams(location.search).get('e') || '';
  const sb = supabase.createClient('https://awuhvewotmwelurmjvmu.supabase.co', 'sb_publishable_4WG86Fal8RQ3tV0sNXZIow_hikHt0Aq', { auth: { storageKey: 'dotacian-pedir-token' } });

  let company = '';   // nombre de la empresa
  let step = '';      // correo | codigo | datos | chat | cerrado
  let email = '';
  let note = '';      // error del paso actual
  let busy = false;
  let me = null, store = null, db = null;
  const newChat = () => ({ id: crypto.randomUUID(), messages: [], draft: null, typed: '', busy: false, failed: '' });
  let chat = newChat();

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const date = (d) => new Date(d).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
  const btn = (act, text, cls = '') => `<button type="button" class="pc-btn ${cls}" data-act="${act}">${text}</button>`;
  const known = (err) => err.code === 'P0001'; // mensajes de la base escritos para la persona
  const mine = () => db.processes.filter(p => p.requestedBy === me.id).sort((a, b) => b.id - a.id);

  // ── Entrada ──
  const card = (title, text, body) => `<section class="pc-new"><div class="pc-new-head"><p>${esc(company || 'Dotacian')}</p><h1 tabindex="-1">${title}</h1><p>${text}</p></div>${body}</section>`;
  const error = () => note ? `<p class="pd-error" role="alert">${esc(note)}</p>` : '';
  const submit = (text) => `<button class="pc-btn primary big" ${busy ? 'disabled' : ''}>${busy ? 'Un momento…' : text}</button>`;

  function vEntrada() {
    if (step === 'cerrado') return card('Este enlace no está activo', 'Pídele a Compras de tu empresa el enlace vigente.', '');
    if (step === 'correo') return card('Pídele a Dot lo que necesitas', 'Dot ordena tu solicitud y se la entrega a Compras.', `<form class="pc-new-body pc-form" data-form="correo">
      <label>Correo de trabajo<input type="email" name="email" required maxlength="200" autocomplete="email" placeholder="nombre@empresa.com" value="${esc(email)}"></label>
      <p class="pc-muted">Te enviaremos un código para entrar. No necesitas contraseña.</p>${error()}${submit('Enviar código')}</form>`);
    if (step === 'codigo') return card('Revisa tu correo', `Enviamos un código a ${esc(email)}.`, `<form class="pc-new-body pc-form" data-form="codigo">
      <label>Código<input name="code" class="pd-code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,12}" maxlength="12" title="Los números que llegaron a tu correo"></label>
      ${error()}${submit('Entrar')}<div class="pd-links">${btn('resend', 'Enviar otro código', 'small')}${btn('other', 'Usar otro correo', 'small')}</div></form>`);
    return card('¿Quién hace la solicitud?', 'Compras verá estos datos y tu correo.', `<form class="pc-new-body pc-form" data-form="datos">
      <label>Nombre y apellido<input name="name" required maxlength="80" autocomplete="name"></label>
      <label>Área<input name="area" required maxlength="60" placeholder="Ej.: Ventas"></label>${error()}${submit('Continuar')}</form>`);
  }

  // ── Conversación ──
  const TRIES = ['Necesito 10 computadores para mi equipo de ventas', '¿En qué va mi última solicitud?', '¿Cuáles son las políticas de compra?'];
  const STATE = { solicitud: 'Compras busca opciones', documentos: 'Se reúnen los documentos del proveedor', aprobacion: 'Espera aprobación', contrato: 'Aprobada, en contrato', cerrado: 'Contratada', cancelado: 'Cancelada' };
  const ASKED = { pendiente: 'espera respuesta de Compras', aceptada: 'aceptada', rechazada: 'no aceptada' };
  const diff = (p, list) => `<ul class="pc-diff">${list.map(([k, v]) => { const old = p.brief.find(b => b[0].toLowerCase() === k.toLowerCase()); return `<li><span>${esc(k)}</span><p>${old ? `<del>${esc(old[1])}</del> ` : ''}<ins>${esc(v)}</ins></p></li>`; }).join('')}</ul>`;

  function vChat() {
    const last = chat.messages.length - 1;
    const proposal = (c) => {
      const p = db.processes.find(x => x.id === c.number);
      return !p ? '' : `<div class="pc-proposal"><b>${c.kind === 'cambio' ? 'Pedir un cambio' : 'Pedir que se cancele'}</b><small>#${p.id} · ${esc(p.title)}</small>${c.kind === 'cambio' ? diff(p, c.changes) : ''}${c.reason ? `<p>${esc(c.reason)}</p>` : ''}${btn('change', 'Enviar petición a Compras', 'primary')}</div>`;
    };
    const bubble = (m, i) => `<li class="${m.role === 'user' ? 'user' : 'dot'}"><p>${esc(m.text)}</p>${m.change && i === last ? proposal(m.change) : ''}</li>`;
    const d = chat.draft;
    const missing = d ? d.fields.filter(f => !f[1].trim()).length : 0;
    const ficha = d ? `<form class="pc-card pc-ficha pc-form" data-form="ficha"><fieldset ${chat.busy || busy ? 'disabled' : ''}><legend>Tu solicitud</legend>
        <p class="pc-muted">${missing ? `${missing} ${missing === 1 ? 'dato queda' : 'datos quedan'} por confirmar. Puedes enviarla así.` : 'Está completa. Revísala antes de enviarla.'}</p>
        <label>Título<input data-ficha="title" maxlength="120" required value="${esc(d.title)}"></label>
        ${d.fields.map(([k, v], i) => `<label>${esc(k)}<input data-ficha="${i}" maxlength="300" autocomplete="off" placeholder="Por confirmar" value="${esc(v)}"></label>`).join('')}
        <button class="pc-btn primary big">Enviar a Compras</button></fieldset></form>`
      : '<section class="pc-card pc-ficha"><h2>Tu solicitud</h2><p class="pc-muted">Cuando pidas algo, Dot irá llenando aquí la ficha. Tú la revisas y la envías.</p></section>';
    const rows = mine().map(p => {
      const c = db.changes.filter(x => x.processId === p.id).pop();
      return `<li><b>${esc(p.title)}</b><span>${STATE[p.stage] || ''}</span><small>#${p.id} · ${date(p.dates.solicitud)}${c ? ` · Petición de ${c.kind === 'cambio' ? 'cambio' : 'cancelación'} ${ASKED[c.status]}${c.response ? `: ${esc(c.response)}` : ''}` : ''}</small></li>`;
    }).join('');
    return `<header class="pc-head"><div><h1>Habla con Dot</h1><p>Pide una compra a ${esc(company)}, pregunta en qué va o consulta las políticas.</p></div><div class="pc-head-r">${last >= 0 ? btn('new', 'Nueva conversación') : ''}</div></header>
      <div class="pc-dot ${d ? 'has-ficha' : ''}"><section class="pc-card pc-chat" aria-label="Conversación con Dot">
        <ol class="pc-thread" id="pd-thread" tabindex="0" aria-label="Mensajes">
          ${last < 0 ? `<li class="dot"><p>Hola, ${esc(me.name.split(' ')[0])}. Soy Dot, el asistente de Compras. ¿Qué necesitas?</p></li>` : chat.messages.map(bubble).join('')}
          ${chat.busy ? '<li class="dot"><p class="pc-typing">Dot está escribiendo…</p></li>' : ''}
          ${chat.failed ? `<li class="fail"><p>${esc(chat.failed)}</p><div>${btn('retry', 'Reintentar', 'small')}</div></li>` : ''}</ol>
        ${last < 0 ? `<div class="pc-tries">${TRIES.map(t => `<button type="button" data-act="try">${t}</button>`).join('')}</div>` : ''}
        ${error()}
        <form class="pc-composer" data-form="mensaje"><label class="pc-sr" for="pd-say">Mensaje para Dot</label>
          <textarea id="pd-say" rows="2" maxlength="2000" required placeholder="Escribe con tus palabras">${esc(chat.typed)}</textarea>
          <button class="pc-btn primary" ${chat.busy ? 'disabled' : ''}>Enviar</button></form>
        <p class="pc-muted pc-note">Dot usa inteligencia artificial y puede equivocarse. Revisa la ficha antes de enviarla.</p>
      </section>${ficha}</div>
      ${rows ? `<section class="pc-card pd-list"><h2>Mis solicitudes</h2><ul>${rows}</ul></section>` : ''}`;
  }

  function render(focus) {
    document.getElementById('pd-me').innerHTML = me && step !== 'cerrado' ? `<span>${esc(me.email)}</span>${btn('out', 'Salir', 'small')}` : '';
    app.innerHTML = step === 'chat' ? vChat() : vEntrada();
    const box = document.getElementById('pd-thread');
    if (box) box.scrollTop = box.scrollHeight;
    const el = focus && app.querySelector(focus);
    if (el) el.focus({ preventScroll: true });
  }
  const show = (next) => { step = next; note = ''; render(next === 'chat' ? '#pd-say' : next === 'cerrado' ? 'h1' : 'input'); };

  // Ejecuta un paso; si falla, muestra el motivo en la misma pantalla
  async function run(fallback, fn) {
    if (busy) return;
    busy = true; note = ''; render();
    try { await fn(); } catch (err) {
      console.error('Dot:', err);
      note = known(err) ? `${err.message}.` : err.status === 429 ? 'Pediste varios códigos seguidos. Espera un minuto e inténtalo de nuevo.' : fallback;
    }
    busy = false;
    render(step === 'chat' ? '#pd-say' : 'input');
  }

  async function sendCode() {
    // La función "cuentas" comprueba el correo y le crea su cuenta: el registro público está cerrado
    const { error: denied } = await sb.functions.invoke('cuentas', { body: { action: 'dot_acceso', slug, email } });
    if (denied) {
      const res = denied.context instanceof Response ? denied.context : null;
      const body = res && await res.json().catch(() => null);
      throw Object.assign(new Error((body && body.error) || denied.message), body && body.error && res.status < 500 ? { code: 'P0001' } : {});
    }
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    if (error) throw error;
    step = 'codigo';
  }

  // Con sesión: comprueba el acceso y abre el chat, o pide nombre y área la primera vez
  async function enter(user, name, area) {
    const { data, error } = await sb.rpc('purchase_link_enter', { p_slug: slug, p_name: name || null, p_area: area || null });
    if (error) {
      if (error.code === 'P0001') { await leave(); note = `${error.message}.`; return; }
      throw error;
    }
    me = { id: user.id, email: user.email, name: data.name || '' };
    if (!data.role) { step = 'datos'; return; }
    store = window.PortalStore(sb, data.company_id);
    db = await store.load();
    const saved = await store.chat().catch(err => { console.warn('No se recuperó la conversación:', err); });
    chat = Object.assign(newChat(), saved);
    step = 'chat';
  }
  async function leave() {
    await sb.auth.signOut({ scope: 'local' });
    me = store = db = null; chat = newChat(); step = 'correo'; note = '';
  }

  function dotSays(m) {
    chat.messages.push({ role: 'dot', ...m });
    document.getElementById('pd-live').textContent = m.text;
  }
  async function say(text, again) {
    if (chat.busy || busy) return;
    const c = chat; // si empieza otra conversación, esta respuesta se descarta
    if (!again) c.messages.push({ role: 'user', text });
    Object.assign(c, { typed: '', busy: true, failed: '' }); note = '';
    render('#pd-say');
    try {
      const r = await store.say(c.id, text, c.draft);
      if (c !== chat) return;
      c.draft = r.draft; c.busy = false;
      dotSays({ text: r.message, change: r.change });
    } catch (err) {
      console.error('Dot:', err);
      if (c !== chat) return;
      c.busy = false;
      c.failed = err.known ? `${err.message}.` : 'No pude responder. Inténtalo de nuevo.';
    }
    render('#pd-say');
  }
  const sendFicha = () => run('No se pudo enviar. Inténtalo de nuevo.', async () => {
    const d = chat.draft;
    const n = await store.rpc('dot_send', { p_company: store.companyId, p_chat: chat.id, p_title: d.title.trim(), p_category: d.category, p_brief: d.fields.map(([k, v]) => [k, v.trim() || 'Por confirmar']) });
    chat.draft = null;
    dotSays({ text: `Listo, Compras ya tiene tu solicitud. Quedó con el número #${n}.`, sent: n });
    db = await store.load();
  });
  const sendChange = () => run('No se pudo enviar. Inténtalo de nuevo.', async () => {
    const c = chat.messages[chat.messages.length - 1].change;
    const p = db.processes.find(x => x.id === c.number);
    await store.rpc('request_change', { p_process: p.uuid, p_kind: c.kind, p_changes: c.changes, p_reason: c.reason, p_chat: chat.id });
    dotSays({ text: `Envié tu petición sobre la #${p.id} a Compras. Nada cambia hasta que la acepten.` });
    db = await store.load();
  });

  const acts = {
    try: (e) => say(e.textContent),
    retry: () => say(chat.messages.filter(m => m.role === 'user').pop().text, true),
    new: () => { chat = newChat(); show('chat'); },
    change: sendChange,
    other: () => show('correo'),
    resend: () => run('No pudimos enviar el código. Inténtalo de nuevo.', sendCode),
    out: () => run('No se pudo cerrar la sesión.', leave),
  };
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) acts[b.dataset.act](b); });
  document.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.dataset.form;
    const data = Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, v.trim()]));
    if (f === 'mensaje' && chat.typed.trim()) say(chat.typed.trim());
    if (f === 'ficha' && chat.draft.title.trim()) sendFicha();
    if (f === 'correo') { email = data.email.toLowerCase(); run('No pudimos enviar el código. Inténtalo de nuevo.', sendCode); }
    if (f === 'codigo') run('El código no es correcto o ya venció.', async () => {
      const { data: r, error } = await sb.auth.verifyOtp({ email, token: data.code.replace(/\s/g, ''), type: 'email' });
      if (error) throw error;
      await enter(r.user);
    });
    if (f === 'datos' && data.name && data.area) run('No pudimos guardar tus datos. Inténtalo de nuevo.', () => enter(me, data.name, data.area));
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'pd-say') { chat.typed = e.target.value; return; }
    const at = e.target.dataset.ficha;
    if (at !== undefined && chat.draft) { if (at === 'title') chat.draft.title = e.target.value; else chat.draft.fields[+at][1] = e.target.value; }
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.id === 'pd-say' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!chat.busy) e.target.form.requestSubmit(); }
  });

  async function init() {
    const { data, error } = await sb.rpc('purchase_link_info', { p_slug: slug });
    if (error && error.code !== 'PGRST202') throw error; // PGRST202: falta ejecutar la migración
    if (!data) return show('cerrado');
    company = data;
    document.title = `Pide a Compras · ${company}`;
    const { data: { session } } = await sb.auth.getSession();
    step = 'correo';
    if (session) await enter(session.user);
    render(step === 'chat' ? '#pd-say' : 'input');
  }
  init().catch(err => {
    console.error('Error al abrir el enlace:', err);
    app.innerHTML = '<div class="pc-empty"><h3>No pudimos abrir el chat</h3><p>Revisa tu conexión y recarga la página.</p></div>';
  });
})();
