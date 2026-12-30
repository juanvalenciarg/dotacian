/* Portal de compras — navegación, vistas y acciones. Reglas y datos de ejemplo en
   portal-data.js; datos reales en portal-store.js. Sin las tablas en Supabase se usa el ejemplo. */
(function () {
  const D = window.PortalData;
  const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
  const app = document.getElementById('pc-app');
  const dialog = document.getElementById('pc-dialog');
  let db = D.load();
  let live = null;        // PortalStore cuando hay sesión y tablas; null = datos de ejemplo
  let role = 'compras';   // perfil: compras | aprobador | area
  let me = { name: 'Tú', area: 'Ventas' };
  let filter = {};        // filtro activo por módulo
  let draft = null;       // solicitud que se está escribiendo: { text, category, title, fields, priority } o { sent: número }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const price = (p) => p.amount ? money(p.amount) + (p.monthly ? ' al mes' : '') : 'Por definir';
  const date = (d) => new Date(d).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
  const daysSince = (d) => Math.max(0, Math.floor((Date.now() - new Date(d)) / D.DAY));
  const ago = (d) => { const n = daysSince(d); return n === 0 ? 'Hoy' : n === 1 ? '1 día' : n + ' días'; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const byId = (id) => db.processes.find(p => p.id === Number(id));
  const provider = (id) => db.providers.find(v => v.id === id);
  const provName = (p) => (provider(p.providerId) || {}).name || p.providerName || '';
  const canBuy = () => role === 'compras';
  const stageName = (s) => (D.STAGES.find(x => x[0] === s) || [])[1] || 'Cancelada';
  const isArea = () => db.view === 'area';
  const active = () => db.processes.filter(p => !['cerrado', 'cancelado'].includes(p.stage));
  const hasOptions = (p) => !live || p.options.length > 0; // en el ejemplo las opciones ya vienen dadas
  const openClauses = (p) => p.clauses.filter(c => c.status === 'abierta');

  const I = {
    procesos: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    solicitudes: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/>',
    proveedores: '<path d="M18 22V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v18"/><path d="M10 22v-4h4v4M10 7h.01M14 7h.01M10 11h.01M14 11h.01M3 22h18"/>',
    documentos: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    aprobaciones: '<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/>',
    contratos: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    pagos: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
    politica: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  };
  const svg = (p, n = 20) => `<svg width="${n}" height="${n}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
  const MODULES = { procesos: 'Procesos', solicitudes: 'Solicitudes', proveedores: 'Proveedores', documentos: 'Documentos', aprobaciones: 'Aprobaciones', contratos: 'Contratos', pagos: 'Pagos', politica: 'Política' };

  // ── Rutas: /app/<módulo>?id=…  (en local, portal.html?m=<módulo>) ──
  const staticFile = location.pathname.endsWith('.html');
  const url = (m, id) => staticFile ? `${location.pathname}?m=${m}${id ? '&id=' + id : ''}` : `/app/${m}${id ? '?id=' + id : ''}`;
  function route() {
    const q = new URLSearchParams(location.search);
    let m = staticFile ? q.get('m') : location.pathname.split('/')[2];
    if (!MODULES[m] || (m === 'politica' && !politica.available())) m = isArea() ? 'solicitudes' : 'procesos';
    if (isArea()) m = 'solicitudes';
    return { m, id: q.get('id') };
  }
  function go(m, id) { history.pushState(null, '', url(m, id)); render(); window.scrollTo(0, 0); }

  // ── Piezas ──
  const TURN = { empresa: ['warn', 'Tu empresa'], proveedor: ['info', 'Proveedor'] };
  const chip = (cls, text) => `<span class="pc-chip ${cls}">${esc(text)}</span>`;
  const turnChip = (p) => { const t = TURN[D.turn(p)]; return t ? chip(t[0], t[1]) : p.stage === 'cancelado' ? chip('bad', 'Cancelada') : chip('ok', 'Cerrado'); };
  const DOC = { vigente: ['ok', 'Vigente'], por_vencer: ['warn', 'Por vencer'], vencido: ['bad', 'Vencido'], falta: ['bad', 'Falta'], solicitado: ['info', 'Solicitado'] };
  const docChip = (d) => chip(...DOC[D.docState(d)]);
  const btn = (act, text, cls = '', data = '') => `<button type="button" class="pc-btn ${cls}" data-act="${act}" ${data}>${text}</button>`;
  const head = (title, sub, right = '') => `<header class="pc-head"><div><h1>${esc(title)}</h1><p>${sub}</p></div><div class="pc-head-r">${right}</div></header>`;
  const empty = (title, text, action = '') => `<div class="pc-empty"><h3>${title}</h3><p>${text}</p>${action}</div>`;
  const kpi = (label, value, note, cls = '') => `<div class="pc-kpi"><span>${label}</span><b>${value}</b><em class="${cls}">${note}</em></div>`;
  const filters = (m, list) => `<div class="pc-filters" role="group" aria-label="Filtrar">${list.map(([k, t, n]) => `<button type="button" data-act="filter" data-m="${m}" data-k="${k}" aria-pressed="${(filter[m] || 'todos') === k}">${t} <span>${n}</span></button>`).join('')}</div>`;
  const table = (heads, rows) => `<div class="pc-card pc-scroll"><table class="pc-table"><thead><tr>${heads.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const cancelled = (list) => { const n = list.filter(p => p.stage === 'cancelado').length; return n ? [['cancelado', 'Cancelados', n]] : []; };
  const link = (m, id, text) => `<a href="${url(m, id)}" data-go="${m}" data-id="${id || ''}">${text}</a>`;

  // ── Procesos ──
  function insights() {
    const out = [];
    active().filter(p => p.stage === 'aprobacion').slice(0, 1).forEach(p => out.push(['Aprobaciones', `<b>${esc(p.title)}</b> espera una decisión desde hace ${ago(p.dates.aprobacion).toLowerCase()}.`, link('aprobaciones', '', 'Revisar')]));
    db.providers.forEach(v => v.docs.filter(d => D.docState(d) === 'vencido').slice(0, 1).forEach(d => out.push(['Documentos', `<b>${esc(d.name)}</b> de ${esc(v.name)} está vencido.`, link('documentos', '', 'Solicitar actualización')])));
    active().filter(p => p.stage === 'contrato' && openClauses(p).length).slice(0, 1).forEach(p => out.push(['Contratos', `${openClauses(p).length === 1 ? 'Queda <b>1 cláusula</b>' : `Quedan <b>${openClauses(p).length} cláusulas</b>`} por acordar en ${esc(p.title)}.`, link('contratos', p.id, 'Ver cambios')]));
    db.processes.filter(p => p.stage !== 'cancelado' && tramos.overdue(p.exception)).slice(0, 1).forEach(p => out.push(['Compras urgentes', `Vencieron los soportes de <b>${esc(p.title)}</b>.`, link('procesos', p.id, 'Completar')]));
    const asks = db.changes.filter(c => c.status === 'pendiente').length;
    if (asks) out.push(['Peticiones', `${asks === 1 ? '<b>1 petición</b> de cambio espera' : `<b>${asks} peticiones</b> de cambio esperan`} tu respuesta.`, link('solicitudes', '', 'Responder')]);
    const asked = active().filter(p => p.stage === 'solicitud');
    const pend = asked.filter(hasOptions).length;
    const bare = asked.length - pend;
    if (bare) out.push(['Solicitudes', `${bare === 1 ? '<b>1 solicitud</b> espera' : `<b>${bare} solicitudes</b> esperan`} opciones de proveedores.`, link('solicitudes', '', 'Agregar opciones')]);
    if (pend) out.push(['Solicitudes', `${pend === 1 ? '<b>1 solicitud</b> está lista' : `<b>${pend} solicitudes</b> están listas`} para elegir opción.`, link('solicitudes', '', 'Comparar opciones')]);
    return out;
  }

  function vProcesos(id) {
    if (id) return vDetalle(byId(id));
    const list = active();
    const t = { empresa: 0, proveedor: 0 };
    list.forEach(p => t[D.turn(p)]++);
    const contract = list.filter(p => p.stage === 'contrato');
    const approvals = list.filter(p => p.stage === 'aprobacion').length;
    // Promedio de días por etapa: etapas terminadas + lo que lleva la actual
    const avg = D.STAGES.slice(0, 4).map(([s, name], i) => {
      const d = db.processes.filter(p => p.dates[s] && p.stage !== 'cancelado').map(p => {
        const next = D.STAGES.slice(i + 1).map(x => p.dates[x[0]]).find(Boolean);
        return ((next ? new Date(next) : Date.now()) - new Date(p.dates[s])) / D.DAY;
      });
      return [name, d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : 0];
    });
    const max = Math.max(1, ...avg.map(a => a[1]));
    const f = filter.procesos || 'todos';
    const shown = f === 'todos' ? list : ['cerrado', 'cancelado'].includes(f) ? db.processes.filter(p => p.stage === f) : list.filter(p => D.turn(p) === f);
    const rows = shown.map(p => `<tr><td>${link('procesos', p.id, `<b>${esc(p.title)}</b>`)}<small>#${p.id}${p.providerId ? ' · ' + esc(provName(p)) : ''}</small></td><td>${esc(p.area)}</td><td>${stageName(p.stage)}</td><td>${ago(p.dates[p.stage])}</td><td>${turnChip(p)}</td></tr>`).join('');
    const total = Math.max(1, t.empresa + t.proveedor);
    const ins = insights();
    return head('Procesos de compra', `Todas las áreas · ${plural(list.length, 'proceso activo', 'procesos activos')}`, btn('new', '+ Nueva solicitud', 'primary')) + `
      <div class="pc-cols"><div class="pc-col">
        <div class="pc-kpis">
          ${kpi('Activos', list.length, plural(new Set(list.map(p => p.area)).size, 'área', 'áreas'))}
          ${kpi('Esperan a tu empresa', t.empresa, plural(approvals, 'aprobación', 'aprobaciones'), t.empresa ? 'warn' : '')}
          ${kpi('Esperan al proveedor', t.proveedor, plural(list.filter(p => p.stage === 'documentos').length, 'con documentos', 'con documentos'))}
          ${kpi('En contrato', contract.length, plural(contract.filter(p => openClauses(p).length < 2).length, 'por cerrar', 'por cerrar'))}
        </div>
        <div class="pc-panels">
          <section class="pc-card"><h2>Días por etapa <small>Promedio</small></h2>
            ${avg.map(([n, v]) => `<div class="pc-bar"><span>${n}</span><i><u class="${v === max ? 'slow' : ''}" style="width:${v / max * 100}%"></u></i><b>${v}</b></div>`).join('')}
          </section>
          <section class="pc-card"><h2>A quién le toca</h2>
            <div class="pc-split" aria-hidden="true"><i style="flex:${t.proveedor / total}"></i><i class="w" style="flex:${t.empresa / total}"></i></div>
            <p class="pc-leg"><i></i>Proveedor <b>${t.proveedor}</b></p><p class="pc-leg w"><i></i>Tu empresa <b>${t.empresa}</b></p>
          </section>
        </div>
        ${filters('procesos', [['todos', 'Activos', list.length], ['empresa', 'Le toca a tu empresa', t.empresa], ['proveedor', 'Le toca al proveedor', t.proveedor], ['cerrado', 'Contratados', db.processes.filter(p => p.stage === 'cerrado').length], ...cancelled(db.processes)])}
        ${rows ? table(['Proceso', 'Área', 'Etapa', 'En esta etapa', 'Le toca a'], rows) : empty(db.processes.length ? 'No hay procesos aquí' : 'Aún no hay procesos de compra', db.processes.length ? 'Cambia el filtro o crea una solicitud nueva.' : 'Crea la primera solicitud para empezar.')}
      </div>
      <aside class="pc-ai" aria-label="Pendientes"><h2>Qué mover hoy</h2>
        ${ins.length ? ins.map(([k, t2, a]) => `<div class="pc-insight"><small>${k}</small><p>${t2}</p>${a}</div>`).join('') : '<p class="pc-muted">Todo está al día.</p>'}
        <button type="button" class="pc-ask" data-act="new">¿Qué necesitas comprar?</button>
      </aside></div>`;
  }

  const briefHtml = (brief) => `<dl class="pc-brief">${brief.map(([k, v]) => `<div${String(v).length > 60 ? ' class="wide"' : ''}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;

  const logHtml = (log) => [...log].reverse().map(l => `<li><time>${date(l.at)}</time><span>${esc(l.text)}${l.by ? ` <small>${esc(l.by)}</small>` : ''}</span></li>`).join('');
  async function loadLog(p) {
    const log = await live.events(p.uuid);
    const box = document.getElementById('pc-log');
    if (box && route().id === String(p.id)) box.innerHTML = logHtml(log);
  }

  function vDetalle(p) {
    if (!p) return head('Proceso no encontrado', 'Puede que se haya restablecido el ejemplo.') + `<p>${link('procesos', '', 'Volver a procesos')}</p>`;
    const at = D.STAGES.findIndex(s => s[0] === p.stage);
    const v = provider(p.providerId);
    const next = {
      solicitud: ['Elige una opción para iniciar la compra.', link('solicitudes', p.id, 'Comparar opciones')],
      documentos: [v && `Faltan documentos de ${esc(v.name)}.`, link('documentos', '', 'Ver documentos')],
      aprobacion: ['La compra espera una decisión.', link('aprobaciones', '', 'Ir a aprobaciones')],
      contrato: [openClauses(p).length ? `${plural(openClauses(p).length, 'cláusula', 'cláusulas')} por acordar.` : 'Todo está acordado. Falta cerrar el contrato.', link('contratos', p.id, 'Abrir contrato')],
      cancelado: [`Se canceló el ${date(p.dates.cancelado || p.dates.solicitud)}.`, ''],
      cerrado: ['El proceso terminó y el contrato está acordado.', link('contratos', p.id, 'Ver contrato')],
    }[p.stage];
    return `<p class="pc-back">${link('procesos', '', 'Procesos')}</p>` + head(p.title, `#${p.id} · ${esc(p.area)} · Pedido por ${esc(p.by)}`, turnChip(p)) + `
      <ol class="pc-steps">${D.STAGES.map(([s, n], i) => `<li class="${i < at || p.stage === 'cerrado' ? 'done' : i === at ? 'now' : ''}" ${i === at ? 'aria-current="step"' : ''}><b>${n}</b><span>${p.dates[s] ? date(p.dates[s]) : 'Pendiente'}</span></li>`).join('')}</ol>
      <div class="pc-next"><p>${next[0]}</p>${next[1]}</div>
      <div class="pc-panels even">
        <section class="pc-card"><h2>Ficha de la solicitud</h2>${briefHtml(p.brief)}</section>
        <section class="pc-card"><h2>Proveedor</h2>${v ? `<p><b>${esc(v.name)}</b></p><p class="pc-muted">${price(p)}</p><ul class="pc-list">${v.docs.map(d => `<li><span>${esc(d.name)}</span>${docChip(d)}</li>`).join('')}</ul>` : '<p class="pc-muted">Se define al elegir una opción.</p>'}</section>
        ${tramos.detail(p)}
        <section class="pc-card wide"><h2>Historial</h2><ul class="pc-log" id="pc-log">${live ? '' : logHtml(p.log)}</ul></section>
      </div>`;
  }

  // ── Solicitudes ──
  function vSolicitudes(id) {
    if (id === 'nueva') return vNueva();
    const p = id && byId(id);
    if (p) return vOpciones(p);
    const base = isArea() ? db.processes.filter(x => x.area === me.area) : db.processes;
    const pend = base.filter(x => x.stage === 'solicitud');
    const moving = base.filter(x => !['solicitud', 'cancelado'].includes(x.stage));
    const asks = isArea() ? [] : db.changes.filter(c => c.status === 'pendiente');
    const f = filter.solicitudes || 'todos';
    const shown = [...(f === 'pendientes' ? pend : f === 'curso' ? moving : f === 'cancelado' ? base.filter(x => x.stage === f) : base)].sort((a, b) => b.id - a.id);
    const rows = shown.map(x => `<tr><td>${link('solicitudes', x.id, `<b>${esc(x.title)}</b>`)}<small>#${x.id}</small></td><td>${esc(x.area)}<small>${esc(x.by)}</small></td><td>${date(x.dates.solicitud)}</td><td>${x.stage === 'solicitud' ? (hasOptions(x) ? chip('warn', 'Por elegir') : chip('info', 'Buscando opciones')) : x.stage === 'cerrado' ? chip('ok', 'Contratada') : x.stage === 'cancelado' ? chip('bad', 'Cancelada') : chip('info', 'En ' + stageName(x.stage).toLowerCase())}${pendingChange(x.id) ? '<small>Con petición de cambio</small>' : ''}</td></tr>`).join('');
    const policy = !canBuy() || isArea() ? '' : `<section class="pc-card pc-policy"><div><h2>Política de compras</h2><p class="pc-muted">Define qué recibe cada solicitud y quién decide.</p></div>
        ${tramos.policy() ? '' : `<label>Opciones por solicitud<select data-set="options">${[3, 4, 5].map(n => `<option ${db.policy.options === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`}
        <label>Quién elige<select data-set="chooser"><option value="compras" ${db.policy.chooser === 'compras' ? 'selected' : ''}>Compras</option><option value="area" ${db.policy.chooser === 'area' ? 'selected' : ''}>El área que pide</option></select></label>${dotOn() ? btn('rules', 'Escribir políticas') : ''}${db.link ? btn('dot-link', 'Enlace para las áreas') : ''}${live ? btn('team', 'Perfiles del equipo') : ''}${politica.available() ? link('politica', '', 'Política por tipo de compra') : ''}</section>`;
    return head(isArea() ? 'Mis solicitudes' : 'Solicitudes', isArea() ? `${me.area === 'Sin área' ? '' : `Área de ${esc(me.area)}. `}Escribe lo que necesitas y sigue aquí cada compra.` : `Lo que piden las áreas · ${plural(pend.length, 'por elegir', 'por elegir')}`, isArea() ? '' : btn('new', '+ Nueva solicitud', 'primary')) + (isArea() ? `<section class="pc-card pc-ask-card">${askBox()}</section>` : policy) +
      (asks.length ? `<section class="pc-asks"><h2 class="pc-h2">Peticiones por responder</h2>${asks.map(c => changeCard(c, true)).join('')}</section>` : '') +
      filters('solicitudes', [['todos', 'Todas', base.length], ['pendientes', 'Por elegir', pend.length], ['curso', 'En proceso', moving.length], ...cancelled(base)]) +
      (rows ? table(['Solicitud', 'Área', 'Fecha', 'Estado'], rows) : empty('Aún no hay solicitudes aquí', 'Aquí verás el avance de cada compra que pidas.', isArea() ? '' : btn('new', 'Nueva solicitud', 'primary')));
  }

  const maxOptions = () => tramos.policy() ? tramos.maxOptions() : db.policy.options;
  const optionsOf = (p) => live ? p.options : D.CATALOG[p.category].options.slice(0, maxOptions()).map(([name, why, amount, monthly], i) => ({ id: i, name, why, amount, monthly }));
  function vOpciones(p) {
    const opts = optionsOf(p);
    const ruled = !!tramos.policy(); // con política activa manda el tramo, no el número fijo de opciones
    const missing = maxOptions() - opts.length;
    const byArea = db.policy.chooser === 'area';
    const edit = live && canBuy();
    const can = byArea === isArea() && role !== 'aprobador' && !(isArea() && (ruled ? !opts.length : missing > 0));
    const note = isArea() && (ruled ? !opts.length : missing > 0) ? 'Compras está buscando opciones. Aparecerán aquí.'
      : can ? (opts.length ? 'Elige una para iniciar el proceso.' : 'Agrega las opciones que encontraste.')
      : byArea ? 'Según la política, elige el área que pidió.' : 'Según la política, elige el departamento de compras.';
    const body = p.stage === 'cancelado' ? `<section class="pc-card"><h2>Estado</h2><p>La solicitud se canceló el ${date(p.dates.cancelado || p.dates.solicitud)}.</p></section>` : p.stage !== 'solicitud'
      ? `<section class="pc-card"><h2>Estado</h2><p>La compra ya está en <b>${stageName(p.stage).toLowerCase()}</b> con ${esc(provName(p))}.</p>${isArea() ? '' : `<p>${link('procesos', p.id, 'Abrir el proceso')}</p>`}</section>`
      : `<section><div class="pc-ap-top"><div><h2 class="pc-h2">Opciones para decidir</h2><p class="pc-muted">${note}${edit && !ruled && missing > 0 && opts.length ? ` ${missing === 1 ? 'Falta 1' : `Faltan ${missing}`} según la política.` : ''}</p></div>${edit && missing > 0 ? btn('new-option', '+ Agregar opción', '', `data-id="${p.id}"`) : ''}</div>
        <div class="pc-opts">${opts.map(o => `<article class="pc-card"><h3>${esc(o.name)}</h3><p>${esc(o.why)}</p><b>${money(o.amount)}${o.monthly ? ' al mes' : ''}</b>${ruled ? tramos.optionNote(p, o, opts) : ''}
          ${!can ? '' : ruled ? tramos.chooseButton(p, o, opts) : btn('choose', 'Elegir', 'primary', `data-id="${p.id}" data-i="${o.id}"`)}${edit || (!live && can) ? btn('contact', live ? 'Registrar petición de demo' : 'Pedir información o demo', '', `data-id="${p.id}" data-i="${o.id}"`) : ''}${edit ? btn('drop-option', 'Quitar', '', `data-i="${o.id}"`) : ''}</article>`).join('')}</div></section>`;
    return `<p class="pc-back">${link('solicitudes', '', isArea() ? 'Mis solicitudes' : 'Solicitudes')}</p>` + head(p.title, `#${p.id} · ${esc(p.area)} · ${esc(p.by)} · ${date(p.dates.solicitud)}`, dotOn() && isArea() && D.canChange(p, 'cancelacion') && !pendingChange(p.id) ? btn('dot-edit', 'Pedir un cambio', '', `data-id="${p.id}"`) : '') +
      `<div class="pc-req">${db.changes.filter(c => c.processId === p.id).slice(-5).reverse().map(c => changeCard(c)).join('')}<section class="pc-card"><h2>Ficha</h2>${briefHtml(p.brief)}</section>${ruled && p.stage === 'solicitud' && canBuy() && !isArea() ? tramos.typePicker(p) : ''}${body}</div>`;
  }

  // ── Nueva solicitud: escribir, revisar la ficha y enviar ──
  const TRIES = ['10 computadores para mi equipo de ventas', 'Un software de RH', 'Contratar un CRM', 'Una agencia para un evento en Cancún en enero'];
  const askBox = () => `<form class="pc-ask-box" data-form="ask">
      <label for="pc-need">${dotOn() && !draft ? 'Escríbele a Dot' : '¿Qué necesitas comprar?'}</label>
      <textarea id="pc-need" name="text" rows="3" maxlength="1000" required placeholder="Escríbelo con tus palabras. Ej.: necesito 10 computadores para mi equipo de ventas, para enero.">${esc((draft && draft.text) || '')}</textarea>
      <div class="pc-tries">${TRIES.map(t => `<button type="button" data-act="try">${t}</button>`).join('')}</div>
      <button class="pc-btn primary big">Continuar</button></form>`;
  const newHead = (title, text) => `<header class="pc-new-head"><p>${esc(me.name === 'Tú' ? 'Nueva solicitud' : `Hola, ${me.name}`)}</p><h1>${title}</h1><span>${text}</span></header>`;

  function vNueva() {
    if (dotOn() && !draft) return vDot();
    const back = `<p class="pc-back">${link('solicitudes', '', isArea() ? 'Mis solicitudes' : 'Solicitudes')}</p>`;
    if (draft && draft.sent) {
      const area = db.policy.chooser === 'area';
      const steps = canBuy() && !isArea() ? ['Agrega las opciones de proveedores.', area ? 'El área que pide elige una.' : 'Elige la mejor para iniciar la compra.']
        : [`Compras busca hasta ${maxOptions()} opciones.`, area ? 'Las verás en tu solicitud y eliges una.' : 'Las verás en tu solicitud y Compras elige una.'];
      return back + `<div class="pc-new">${newHead('Solicitud enviada', `Quedó registrada con el número ${esc(draft.sent)}.`)}
        <div class="pc-new-body"><h2 class="pc-h2">Qué sigue</h2><ol class="pc-after">${steps.map(t => `<li>${t}</li>`).join('')}</ol>
          <div class="pc-new-foot">${btn('restart', 'Hacer otra solicitud')}<a class="pc-btn primary big" href="${url('solicitudes', draft.sent)}" data-go="solicitudes" data-id="${esc(draft.sent)}">Ver mi solicitud</a></div></div></div>`;
    }
    if (!draft || !draft.fields) return back + `<div class="pc-new">${newHead('Pide lo que necesitas', 'Compras recibe tu solicitud ya organizada.')}<div class="pc-new-body">${askBox()}</div></div>`;
    return back + `<div class="pc-new">${newHead('Revisa tu solicitud', 'Completa lo que sepas. Lo que dejes vacío le llega a compras como “Por confirmar”.')}
      <form class="pc-new-body pc-form" data-form="request">
        <blockquote class="pc-quote"><p>${esc(draft.text)}</p><button type="button" data-act="rewrite">Cambiar</button></blockquote>
        <label>Título<input name="title" data-draft="title" maxlength="120" required value="${esc(draft.title)}"></label>
        ${draft.fields.map((f, i) => `<label>${f.question}<input name="f${i}" data-draft="${i}" maxlength="300" autocomplete="off" value="${esc(f.value)}"></label>`).join('')}
        <fieldset class="pc-pick"><legend>¿Qué pesa más al elegir?</legend>${D.PRIORITIES.map(p => `<label><input type="radio" name="priority" data-draft="priority" value="${p}" ${draft.priority === p ? 'checked' : ''}><span>${p}</span></label>`).join('')}</fieldset>
        <button class="pc-btn primary big">Enviar a compras</button>
      </form></div>`;
  }
  function openRequest(text) { draft = D.readRequest(text); go('solicitudes', 'nueva'); focusNew('.pc-new-head h1'); }
  function focusNew(sel) { const el = app.querySelector(sel); if (!el) return; if (el.tagName === 'H1') el.tabIndex = -1; el.focus({ preventScroll: true }); }
  const draftBrief = () => [...draft.fields.map(f => [f.key, f.value.trim() || 'Por confirmar']), ['Pesa más', draft.priority || 'Por confirmar'], ['Pedido original', draft.text]];
  function sendRequest() {
    const title = draft.title.trim();
    if (!title) return;
    const done = (n) => { draft = { sent: n }; render(); window.scrollTo(0, 0); focusNew('.pc-new-head h1'); };
    if (live) return send('create_request', { p_company: live.companyId, p_title: title, p_category: draft.category, p_brief: draftBrief() }, 'Solicitud enviada', 'Compras ya puede ver la ficha.', done);
    done(addExample(title, draft.category, draftBrief()));
  }
  function addExample(title, category, brief) {
    const id = Math.max(1000, ...db.processes.map(p => p.id)) + 1;
    const now = new Date().toISOString();
    db.processes.push({ id, title, area: isArea() ? me.area : 'Compras', by: me.name, category, stage: 'solicitud', providerId: null, amount: 0, monthly: false, clauses: [], options: [], brief, dates: { solicitud: now }, log: [{ at: now, text: `${me.name} creó la solicitud` }] });
    D.save(db);
    return id;
  }

  // ── Dot: conversación a la izquierda, ficha a la derecha ──
  const newChat = () => ({ id: crypto.randomUUID(), messages: [], draft: null, typed: '', busy: false, failed: '' });
  let chat = newChat();
  const demoReply = window.PortalDotDemo(D);
  const dotOn = () => !live || db.dot; // sin la migración de Dot se usa el formulario
  const pendingChange = (id) => db.changes.find(c => c.processId === id && c.status === 'pendiente');

  const changeRows = (p, list, compare) => `<ul class="pc-diff">${list.map(([k, v]) => { const old = compare && p && p.brief.find(b => b[0].toLowerCase() === k.toLowerCase()); return `<li><span>${esc(k)}</span><p>${old ? `<del>${esc(old[1])}</del> ` : ''}<ins>${esc(v)}</ins></p></li>`; }).join('')}</ul>`;
  const CHANGE = { pendiente: ['warn', 'Espera a Compras'], aceptada: ['ok', 'Aceptada'], rechazada: ['bad', 'No aceptada'] };
  function changeCard(c, titled) {
    const p = byId(c.processId);
    const open = c.status === 'pendiente';
    const name = c.kind === 'cambio' ? 'Cambio en la ficha' : 'Cancelar la solicitud';
    return `<article class="pc-card pc-change"><div class="pc-ap-top"><div><h2>${titled ? link('solicitudes', p.id, `${name} · ${esc(p.title)}`) : name}</h2><p class="pc-muted">${titled ? `#${p.id} · ` : ''}${esc(c.by)} · ${date(c.at)}</p></div>${chip(...CHANGE[c.status])}</div>
      ${c.kind === 'cambio' ? changeRows(p, c.changes, open) : ''}${c.reason ? `<p class="pc-text">${esc(c.reason)}</p>` : ''}${c.response ? `<p class="pc-text"><b>Compras:</b> ${esc(c.response)}</p>` : ''}
      ${open && canBuy() && !isArea() ? `<div class="pc-acts">${D.canChange(p, c.kind) ? '' : '<span class="pc-muted">La compra ya avanzó y no admite esta petición.</span>'}${btn('change-no', 'No aceptar', '', `data-id="${c.id}"`)}${D.canChange(p, c.kind) ? btn('change-yes', c.kind === 'cambio' ? 'Aceptar cambio' : 'Cancelar solicitud', 'primary', `data-id="${c.id}"`) : ''}</div>` : ''}</article>`;
  }

  const DOT_TRIES = () => ['Necesito 10 computadores para mi equipo de ventas', 'Una agencia para un evento en Cancún', '¿En qué va mi última solicitud?', '¿Cuáles son las políticas de compra?'];
  function vDot() {
    const last = chat.messages.length - 1;
    const bubble = (m, i) => `<li class="${m.role}"><p>${esc(m.text)}</p>${m.sent ? link('solicitudes', m.sent, 'Ver la solicitud') : ''}${m.change && i === last && byId(m.change.number) ? proposal(m.change) : ''}</li>`;
    const proposal = (c) => { const p = byId(c.number); return `<div class="pc-proposal"><b>${c.kind === 'cambio' ? 'Pedir un cambio' : 'Pedir que se cancele'}</b><small>#${p.id} · ${esc(p.title)}</small>${c.kind === 'cambio' ? changeRows(p, c.changes, true) : ''}${c.reason ? `<p>${esc(c.reason)}</p>` : ''}${btn('dot-change', 'Enviar petición a Compras', 'primary')}</div>`; };
    const d = chat.draft;
    const missing = d ? d.fields.filter(f => !f[1].trim()).length : 0;
    const ficha = d ? `<form class="pc-card pc-ficha pc-form" data-form="dot-send"><fieldset ${chat.busy ? 'disabled' : ''}><legend>Tu solicitud</legend>
        <p class="pc-muted">${missing ? `${plural(missing, 'dato queda', 'datos quedan')} por confirmar. Puedes enviarla así.` : 'Está completa. Revísala antes de enviarla.'}</p>
        <label>Título<input data-ficha="title" maxlength="120" required value="${esc(d.title)}"></label>
        ${d.fields.map(([k, v], i) => `<label>${esc(k)}<input data-ficha="${i}" maxlength="300" autocomplete="off" placeholder="Por confirmar" value="${esc(v)}"></label>`).join('')}
        <button class="pc-btn primary big">Enviar a Compras</button></fieldset></form>`
      : '<section class="pc-card pc-ficha"><h2>Tu solicitud</h2><p class="pc-muted">Cuando pidas algo, Dot irá llenando aquí la ficha. Tú la revisas y la envías.</p></section>';
    return `<p class="pc-back">${link('solicitudes', '', isArea() ? 'Mis solicitudes' : 'Solicitudes')}</p>` +
      head('Habla con Dot', 'Pide una compra, pregunta en qué va o consulta las políticas.', last >= 0 ? btn('dot-new', 'Nueva conversación') : '') + `
      <div class="pc-dot ${d ? 'has-ficha' : ''}"><section class="pc-card pc-chat" aria-label="Conversación con Dot">
        <ol class="pc-thread" id="pc-thread" tabindex="0" aria-label="Mensajes">
          ${last < 0 ? `<li class="dot"><p>Hola${me.name === 'Tú' || me.name === 'Usuario' ? '' : `, ${esc(me.name.split(' ')[0])}`}. Soy Dot, de Compras. ¿Qué necesitas?</p></li>` : chat.messages.map(bubble).join('')}
          ${chat.busy ? '<li class="dot"><p class="pc-typing">Dot está escribiendo…</p></li>' : ''}
          ${chat.failed ? `<li class="fail"><p>${esc(chat.failed)}</p><div>${btn('dot-retry', 'Reintentar', 'small')}${btn('dot-form', 'Usar el formulario', 'small')}</div></li>` : ''}</ol>
        ${last < 0 ? `<div class="pc-tries">${DOT_TRIES().map(t => `<button type="button" data-act="dot-try">${t}</button>`).join('')}</div>` : ''}
        <form class="pc-composer" data-form="dot"><label class="pc-sr" for="pc-say">Mensaje para Dot</label>
          <textarea id="pc-say" rows="2" maxlength="2000" required placeholder="Escribe con tus palabras">${esc(chat.typed)}</textarea>
          <button class="pc-btn primary" ${chat.busy ? 'disabled' : ''}>Enviar</button></form>
        ${live ? '' : '<p class="pc-muted pc-note">En este ejemplo Dot sigue un guion. Con los datos de tu empresa conversa con inteligencia artificial.</p>'}
      </section>${ficha}</div>`;
  }

  const onDot = () => { const r = route(); return r.m === 'solicitudes' && r.id === 'nueva' && !draft; };
  function showDot() {
    if (!onDot()) return;
    render();
    const box = document.getElementById('pc-thread');
    if (box) box.scrollTop = box.scrollHeight;
    focusNew('#pc-say');
  }
  function openDot(typed) {
    draft = null;
    if (typed) chat.typed = typed;
    go('solicitudes', 'nueva');
    showDot();
  }
  function dotSays(m) {
    chat.messages.push({ role: 'dot', ...m });
    document.getElementById('pc-live').textContent = m.text;
  }
  async function sayToDot(text, again) {
    if (chat.busy) return;
    const c = chat; // si empieza otra conversación, esta respuesta se descarta
    if (!again) c.messages.push({ role: 'user', text });
    Object.assign(c, { typed: '', busy: true, failed: '' });
    if (onDot()) showDot(); else openDot();
    try {
      const r = live ? await live.say(c.id, text, c.draft) : await new Promise(ok => setTimeout(() => ok(demoReply(c, text, db, isArea() ? me.area : '')), 500));
      if (c !== chat) return;
      c.draft = r.draft;
      c.busy = false;
      dotSays({ text: r.message, change: r.change });
    } catch (err) {
      console.error('Dot:', err);
      if (c !== chat) return;
      c.busy = false;
      c.failed = err.known ? `${err.message}.` : 'No pude responder. Inténtalo de nuevo o usa el formulario.';
    }
    showDot();
  }
  function sendFicha() {
    const d = chat.draft;
    const title = d.title.trim();
    if (!title || chat.busy) return;
    const brief = d.fields.map(([k, v]) => [k, v.trim() || 'Por confirmar']);
    const done = (n) => { chat.draft = null; chat.asking = null; dotSays({ text: `Listo, Compras ya tiene tu solicitud. Quedó con el número #${n}.`, sent: n }); showDot(); };
    if (live) return send('dot_send', { p_company: live.companyId, p_chat: chat.id, p_title: title, p_category: d.category, p_brief: brief }, 'Solicitud enviada', 'Compras ya puede ver la ficha.', done);
    done(addExample(title, d.category, brief));
  }
  function sendChange() {
    const c = chat.messages[chat.messages.length - 1].change;
    const p = byId(c.number);
    const done = () => { dotSays({ text: `Envié tu petición sobre la #${p.id} a Compras. Nada cambia hasta que la acepten.` }); showDot(); };
    if (live) return send('request_change', { p_process: p.uuid, p_kind: c.kind, p_changes: c.changes, p_reason: c.reason, p_chat: chat.id }, 'Petición enviada', 'Compras la revisará.', done);
    db.changes.push({ id: 'c' + Date.now(), processId: p.id, kind: c.kind, changes: c.changes, reason: c.reason, by: me.name, status: 'pendiente', response: '', at: new Date().toISOString() });
    D.save(db); done();
  }
  function resolveChange(id, ok, note) {
    const c = db.changes.find(x => x.id === id);
    const title = ok ? (c.kind === 'cambio' ? 'Cambio aceptado' : 'Solicitud cancelada') : 'Petición no aceptada';
    const text = ok && c.kind === 'cambio' ? 'La ficha quedó actualizada.' : 'El área lo verá en su solicitud.';
    if (live) return send('resolve_change', { p_change: id, p_accept: ok, p_note: note }, title, text);
    D.resolveChange(db, c, ok, note);
    if (dialog.open) dialog.close();
    commit(title, text);
  }
  function openRules() {
    dialog.innerHTML = `<div class="pc-dlg-head"><h2 id="pc-dialog-title">Políticas de compra</h2><button type="button" class="pc-x" data-act="close" aria-label="Cerrar">✕</button></div>
      <form class="pc-form" data-form="rules"><p class="pc-muted">Dot responde las dudas de las áreas solo con este texto. Puede consultarlo cualquier persona con acceso al portal o al enlace de Dot.</p>
        <label>Políticas<textarea name="rules" rows="12" maxlength="20000" placeholder="Ej.: montos que necesitan aprobación, plazos para pedir, qué se compra y qué no.">${esc(db.policy.rules || '')}</textarea></label>
        <div class="pc-dlg-foot">${btn('close', 'Cancelar')}<button class="pc-btn primary">Guardar políticas</button></div></form>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('textarea').focus();
  }
  function saveRules(rules) {
    if (live) return send('set_rules', { p_company: live.companyId, p_rules: rules }, 'Políticas guardadas', 'Dot ya responde con este texto.');
    db.policy.rules = rules; dialog.close(); commit('Políticas guardadas', 'Dot ya responde con este texto.');
  }

  const linkUrl = () => `${location.origin}/pedir/${db.link.slug}`;
  function openLink() {
    const l = db.link;
    dialog.innerHTML = `<div class="pc-dlg-head"><h2 id="pc-dialog-title">Enlace para las áreas</h2><button type="button" class="pc-x" data-act="close" aria-label="Cerrar">✕</button></div>
      <form class="pc-form" data-form="link"><p class="pc-muted">Quien tenga el enlace y un correo autorizado puede pedirle a Dot sin tener cuenta. Entra con un código que llega a su correo y ve solo sus solicitudes.</p>
        <div class="pc-copy"><span>${esc(linkUrl())}</span>${btn('copy-link', 'Copiar', 'small')}</div>
        <label class="pc-check"><input type="checkbox" name="enabled" ${l.enabled ? 'checked' : ''}>Enlace activo</label>
        <label>Dominios autorizados<input name="domains" placeholder="empresa.com" value="${esc(l.domains.join(', '))}"></label>
        <label>Correos autorizados<textarea name="emails" rows="4" placeholder="Para personas con un correo de otro dominio. Sepáralos con comas o líneas.">${esc(l.emails.join('\n'))}</textarea></label>
        <div class="pc-dlg-foot">${btn('close', 'Cancelar')}<button class="pc-btn primary">Guardar enlace</button></div></form>`;
    if (!dialog.open) dialog.showModal();
  }
  function saveLink(data) {
    const list = (s) => s.split(/[\s,;]+/).filter(Boolean);
    const on = data.enabled === 'on';
    send('set_link', { p_company: live.companyId, p_enabled: on, p_domains: list(data.domains), p_emails: list(data.emails) }, on ? 'Enlace activo' : 'Enlace apagado', on ? 'Ya puedes compartirlo con las áreas.' : 'Nadie puede entrar con él.');
  }

  // ── Proveedores ──
  function vProveedores() {
    const auto = altas.ready();
    const rows = db.providers.map(v => {
      const ok = v.docs.filter(D.docOk).length;
      const n = active().filter(p => p.providerId === v.id).length;
      const data = `data-id="${v.id}"`;
      const stage = auto && v.verified ? chip('ok', 'Registrado') : auto ? chip('info', altas.invited(v) ? 'Invitado' : 'Sin registrar') : v.stage === 'basico' ? chip('info', '1 · Ficha básica') : D.docsReady(v) ? chip('ok', '2 · Completo') : chip('warn', '2 · Datos formales');
      const act = v.verified ? btn('alta-profile', 'Ver perfil', 'small', data)
        : altas.canInvite(v) ? btn('alta-invite', 'Invitar a registrarse', 'small', data)
        : !auto && live && canBuy() && !v.contact ? btn('edit-provider', 'Completar ficha', 'small', data)
        : !auto && v.stage === 'basico' ? !canBuy() ? '' : btn('formal', 'Pedir datos formales', 'small', data) : v.docs.length ? link('documentos', '', 'Ver documentos') : '';
      return `<tr><td><b>${esc(v.name)}</b><small>${esc([v.category, v.rfc].filter(Boolean).join(' · '))}</small></td><td>${esc(v.contact || 'Por confirmar')}<small>${esc(v.email || 'Sin correo')}</small></td><td>${stage}</td><td>${v.docs.length ? `${ok} de ${v.docs.length}` : 'Aún no se piden'}</td><td>${n}</td><td>${act}</td></tr>`;
    }).join('');
    const right = !canBuy() ? '' : auto ? `<div class="pv-actions">${btn('new-provider', 'Agregar a mano')}${btn('alta-invite', '+ Invitar proveedor', 'primary')}</div>` : btn('new-provider', '+ Agregar proveedor', 'primary');
    return head('Proveedores', auto ? 'Invítalos con un enlace. Suben sus documentos, su perfil se llena solo y tú lo revisas.' : 'El alta tiene dos etapas: ficha básica para empezar y datos formales cuando la compra avanza.', right) + altas.list()
      + (!rows ? empty('Aún no hay proveedores', auto ? 'Invita al primero, o elige una opción en una solicitud y se creará solo.' : 'Agrega uno, o elige una opción en una solicitud y se creará solo.') : table(['Proveedor', 'Contacto', 'Alta', 'Documentos', 'Procesos activos', '<span class="pc-sr">Acción</span>'], rows));
  }
  // Formulario en ventana: fields = [nombre, etiqueta, atributos o { opciones }]
  let onForm = null;
  function openForm(title, intro, fields, submit, handler) {
    onForm = handler;
    dialog.innerHTML = `<div class="pc-dlg-head"><h2 id="pc-dialog-title">${esc(title)}</h2><button type="button" class="pc-x" data-act="close" aria-label="Cerrar">✕</button></div>
      <form class="pc-form" data-form="dialog"><p class="pc-muted">${esc(intro)}</p>
        ${fields.map(([n, label, a]) => `<label>${esc(label)}${typeof a === 'object' ? `<select name="${n}">${Object.entries(a).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('')}</select>` : `<input name="${n}" ${a}>`}</label>`).join('')}
        <div class="pc-dlg-foot">${btn('close', 'Cancelar')}<button class="pc-btn primary">${esc(submit)}</button></div></form>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('.pc-form input, .pc-form select').focus();
  }
  const tomorrow = () => { const d = new Date(Date.now() + D.DAY); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const MONEY = 'type="number" min="0" max="999999999999" step="0.01" inputmode="decimal" required';
  const MONTHLY = { no: 'Pago único', si: 'Pago mensual' };

  function drawTeam(team) {
    const R = { area: 'Área usuaria', aprobador: 'Aprobador', compras: 'Compras' };
    dialog.innerHTML = `<div class="pc-dlg-head"><h2 id="pc-dialog-title">Perfiles del equipo</h2><button type="button" class="pc-x" data-act="close" aria-label="Cerrar">✕</button></div>
      <div class="pc-form"><p class="pc-muted">Área usuaria pide y ve lo de su área. Aprobador ve todo y decide. Compras hace todo.</p>
      ${team.map(u => `<form class="pc-member" data-form="member" data-id="${u.user_id}"><div><b>${esc(u.name || u.email)}</b><small>${esc(u.email)}</small></div>
        <label><span class="pc-sr">Perfil</span><select name="role" ${u.is_owner ? 'disabled' : ''}>${Object.entries(R).map(([k, t]) => `<option value="${k}" ${k === u.role ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label><span class="pc-sr">Área</span><input name="area" maxlength="60" placeholder="Área" value="${esc(u.area)}"></label><button class="pc-btn small">Guardar</button></form>`).join('')}</div>`;
    if (!dialog.open) dialog.showModal();
  }

  // ── Documentos ──
  function vDocumentos() {
    const all = db.providers.flatMap(v => v.docs.map((d, i) => ({ v, d, i, s: D.docState(d) })));
    const order = { vencido: 0, falta: 1, solicitado: 2, por_vencer: 3, vigente: 4 };
    const need = all.filter(x => x.s !== 'vigente');
    const f = filter.documentos || 'todos';
    const shown = (f === 'pendientes' ? need : f === 'vigentes' ? all.filter(x => x.s === 'vigente') : all).sort((a, b) => order[a.s] - order[b.s]);
    const rows = shown.map(({ v, d, i, s }) => {
      const data = `data-id="${v.id}" data-i="${i}"`;
      const file = (v.files || {})[{ 'Registro fiscal': 'constancia', 'Registro de la empresa': 'acta' }[d.name]];
      const act = (file && d.status === 'recibido' ? btn('alta-file', 'Ver archivo', 'small', `data-path="${esc(file.path)}"`) + ' ' : '') + (!canBuy() ? '' : s === 'solicitado' ? btn('doc-in', 'Marcar recibido', 'small', data) : s === 'vigente' ? '' : btn('doc-ask', s === 'falta' ? 'Solicitar' : 'Solicitar actualización', 'small', data));
      return `<tr><td><b>${esc(d.name)}</b></td><td>${esc(v.name)}</td><td>${d.permanent ? 'No vence' : d.expires ? date(d.expires) : 'Sin documento'}</td><td>${chip(...DOC[s])}</td><td>${act}</td></tr>`;
    }).join('');
    return head('Documentos', 'Lo que ya entregó un proveedor se reutiliza en todos sus procesos.') +
      filters('documentos', [['todos', 'Todos', all.length], ['pendientes', 'Por atender', need.length], ['vigentes', 'Vigentes', all.length - need.length]]) +
      (rows ? table(['Documento', 'Proveedor', 'Vence', 'Estado', '<span class="pc-sr">Acción</span>'], rows) : empty('No hay documentos aquí', all.length ? 'Cambia el filtro para ver los demás.' : 'Se piden cuando una compra avanza con un proveedor.'));
  }

  // ── Aprobaciones ──
  function vAprobaciones() {
    const list = active().filter(p => p.stage === 'aprobacion');
    return head('Aprobaciones', list.length ? `${plural(list.length, 'compra espera', 'compras esperan')} una decisión` : 'No hay decisiones pendientes') +
      (list.length ? `<div class="pc-approvals">${list.map(p => `<article class="pc-card"><div class="pc-ap-top"><div><h2>${link('procesos', p.id, esc(p.title))}</h2><p class="pc-muted">${esc(p.area)} · Pedido por ${esc(p.by)} · Espera desde hace ${ago(p.dates.aprobacion).toLowerCase()}</p></div><b>${price(p)}</b></div>
        ${pendingChange(p.id) ? `<p class="pc-warn">El área pidió ${pendingChange(p.id).kind === 'cambio' ? 'un cambio en la ficha' : 'cancelar esta compra'}. ${link('solicitudes', p.id, 'Ver la petición')}</p>` : ''}${tramos.exceptionHtml(p)}${briefHtml([['Proveedor', provName(p)], ...p.brief])}${tramos.stepList(p)}
        ${!tramos.turn(p) ? '<p class="pc-muted">Este paso le corresponde a otra persona.</p></article>' : `${tramos.approvalNote(p) ? `<p class="pc-warn">${tramos.approvalNote(p)}</p>` : ''}<label>Comentario <span>(obligatorio para devolver)</span><textarea id="note-${p.id}" rows="2" maxlength="400"></textarea></label>
        <div class="pc-acts">${btn('reject', 'Devolver a solicitud', '', `data-id="${p.id}"`)}${btn('approve', tramos.next(p) ? 'Aprobar este paso' : 'Aprobar compra', 'primary', `data-id="${p.id}"`)}</div></article>`}`).join('')}</div>`
        : empty('Todo aprobado', 'Cuando un proveedor complete sus documentos, la compra aparecerá aquí.'));
  }

  // ── Contratos ──
  const inContract = (p) => ['contrato', 'cerrado'].includes(p.stage);
  function vContratos(id) {
    const p = id && byId(id);
    if (p && inContract(p)) return vContrato(p);
    const list = db.processes.filter(inContract);
    const rows = list.map(x => `<tr><td>${link('contratos', x.id, `<b>${esc(x.title)}</b>`)}<small>#${x.id}</small></td><td>${esc(provName(x))}</td><td>${price(x)}</td><td>${x.clauses.length - openClauses(x).length} de ${x.clauses.length}</td><td>${x.stage === 'cerrado' ? chip('ok', 'Versión final') : openClauses(x).length ? turnChip(x) : chip('info', 'Listo para cerrar')}</td></tr>`).join('');
    return head('Contratos', 'Cada cambio con su autor y su respuesta, hasta la versión final.') + (rows ? table(['Contrato', 'Proveedor', 'Valor', 'Cambios resueltos', 'Estado'], rows) : empty('Aún no hay contratos', 'Aparecen cuando se aprueba una compra.'));
  }
  function vContrato(p) {
    const who = { empresa: 'tu empresa', proveedor: provName(p) };
    const final = p.stage === 'cerrado';
    const open = openClauses(p).length;
    const C = { abierta: ['warn', 'Por acordar'], aceptada: ['ok', 'Aceptado'], rechazada: ['bad', 'Se mantiene el original'] };
    return `<p class="pc-back">${link('contratos', '', 'Contratos')}</p>` + head(p.title, `${esc(provName(p))} · ${price(p)}`, final ? chip('ok', 'Versión final') : open ? chip('warn', plural(open, 'por acordar', 'por acordar')) : !canBuy() ? chip('info', 'Listo para cerrar') : btn('close-contract', 'Cerrar contrato', 'primary', `data-id="${p.id}"`)) +
      `<div class="pc-contract">${!p.clauses.length ? empty('Sin cambios registrados', final ? 'Se acordó la versión original.' : 'Registra lo que cada parte quiere cambiar, o cierra el contrato si ya están de acuerdo.') : ''}${live && canBuy() && !final ? `<div>${btn('new-clause', '+ Registrar cambio', '', `data-id="${p.id}"`)}</div>` : ''}${p.clauses.map((c, i) => `<article class="pc-card ${c.status === 'abierta' ? 'open' : ''}"><div class="pc-ap-top"><h2>${esc(c.title)}</h2>${chip(...C[c.status])}</div>
        <p class="pc-text">${esc(c.before)}${c.status === 'aceptada' && final ? esc(c.ins) : c.status === 'rechazada' ? esc(c.del || 'No se agrega al contrato.') : `${c.del ? `<del>${esc(c.del)}</del> ` : ''}<ins>${esc(c.ins)}</ins>`}${esc(c.after)}</p>
        <div class="pc-acts"><span class="pc-muted">Propuesto por ${esc(who[c.by])}</span>${c.status !== 'abierta' || !canBuy() ? '' : c.by === 'proveedor' ? btn('clause', 'Rechazar', '', `data-id="${p.id}" data-i="${i}" data-s="rechazada"`) + btn('clause', 'Aceptar cambio', 'primary', `data-id="${p.id}" data-i="${i}" data-s="aceptada"`) : live ? btn('clause', 'No lo aceptó', '', `data-id="${p.id}" data-i="${i}" data-s="rechazada"`) + btn('clause', 'El proveedor aceptó', 'primary', `data-id="${p.id}" data-i="${i}" data-s="aceptada"`) : btn('clause', 'Simular respuesta del proveedor', '', `data-id="${p.id}" data-i="${i}" data-s="aceptada"`)}</div></article>`).join('')}</div>`;
  }

  // ── Pagos ──
  function vPagos() {
    const list = [...db.payments].sort((a, b) => new Date(a.date) - new Date(b.date));
    const soon = list.filter(x => x.status !== 'cancelado' && new Date(x.date) - Date.now() < 90 * D.DAY);
    const P = { pendiente: ['warn', 'Por decidir'], renovar: ['ok', 'Se renueva'], cancelado: ['bad', 'No se renueva'] };
    const rows = list.map(x => `<tr><td><b>${esc(x.name)}</b><small>${esc(x.provider)}</small></td><td>${date(x.date)}<small>${new Date(x.date) < Date.now() ? 'Ya pasó' : 'En ' + plural(Math.floor((new Date(x.date) - Date.now()) / D.DAY), 'día', 'días')}</small></td><td>${money(x.amount)}</td><td>${chip(...P[x.status])}</td><td><div class="pc-acts">${!canBuy() ? '' : x.status === 'pendiente' ? btn('pay', 'No renovar', 'small', `data-id="${x.id}" data-s="cancelado"`) + btn('pay', 'Renovar', 'small', `data-id="${x.id}" data-s="renovar"`) : btn('pay', 'Cambiar decisión', 'small', `data-id="${x.id}" data-s="pendiente"`)}</div></td></tr>`).join('');
    return head('Pagos recurrentes', 'Decide cada renovación antes de que se cobre. Dotacian no ejecuta pagos.', live && canBuy() ? btn('new-payment', '+ Agregar pago', 'primary') : '') +
      `<div class="pc-kpis three">${kpi('Próximos 90 días', money(soon.reduce((a, x) => a + x.amount, 0)), plural(soon.length, 'pago', 'pagos'))}${kpi('Por decidir', list.filter(x => x.status === 'pendiente').length, 'renovaciones', 'warn')}${kpi('No se renuevan', list.filter(x => x.status === 'cancelado').length, 'decididas')}</div>` +
      (rows ? table(['Pago', 'Fecha', 'Monto', 'Decisión', '<span class="pc-sr">Acción</span>'], rows) : empty('Aún no hay pagos', 'Al cerrar un contrato mensual, su pago aparece aquí.'));
  }

  // ── La política aplicada a cada solicitud (portal-tramos.js) ──
  function demoChoose(p, i, exception) {
    tramos.demoStart(p, optionsOf(p)[i], exception);
    D.choose(db, p, i); D.save(db); if (!isArea()) go('procesos', p.id); else render(); showToast('Opción elegida', p.stage === 'documentos' ? 'Se pidieron los documentos al proveedor.' : 'El proveedor ya tenía todo vigente. Pasa a aprobación.');
  }
  const tramos = window.PortalTramos({ esc, money, date, chip, btn, openForm, send, byId, demoChoose, options: (p) => optionsOf(p), afterChoose: (id) => isArea() ? render() : go('procesos', id), approvers: () => live ? db.flow && db.flow.approvers : db.approvers, render: () => render(), commit: (...a) => commit(...a), showError: (e) => showError(e), toast: (...a) => showToast(...a), closeDialog: () => { if (dialog.open) dialog.close(); }, canBuy, db: () => db, live: () => live, me: () => me });

  // ── Política por tipo de compra (portal-politica.js) ──
  const politica = window.PortalPolitica({ esc, money, date, chip, btn, head, empty, openForm, send, render: () => render(), commit: (...a) => commit(...a), toast: (...a) => showToast(...a), closeDialog: () => { if (dialog.open) dialog.close(); }, canBuy, db: () => db, live: () => live, me: () => me, tramos: () => tramos });

  const altas = window.PortalAltas({ esc, date, chip, btn, table, dialog, openForm, send, provider, render: () => render(), commit: (...a) => commit(...a), showError: (e) => showError(e), toast: (...a) => showToast(...a), sync: (id) => D.syncDocs(db, id), canBuy, db: () => db, live: () => live });

  const VIEWS = { procesos: vProcesos, solicitudes: vSolicitudes, proveedores: vProveedores, documentos: vDocumentos, aprobaciones: vAprobaciones, contratos: vContratos, pagos: vPagos, politica: politica.view };

  function render() {
    const { m, id } = route();
    const count = { proveedores: altas.toReview(), solicitudes: active().filter(p => p.stage === 'solicitud').length + db.changes.filter(c => c.status === 'pendiente').length, aprobaciones: active().filter(p => p.stage === 'aprobacion').length, documentos: db.providers.flatMap(v => v.docs).filter(d => ['vencido', 'falta'].includes(D.docState(d))).length };
    document.getElementById('pc-nav').innerHTML = Object.entries(MODULES).filter(([k]) => isArea() ? k === 'solicitudes' : k !== 'politica' || politica.available()).map(([k, t]) => `<a href="${url(k)}" data-go="${k}" class="nav-item ${k === m ? 'active' : ''}" ${k === m ? 'aria-current="page"' : ''}><span class="nav-icon">${svg(I[k])}</span><span class="nav-label">${isArea() ? 'Mis solicitudes' : t}</span>${!isArea() && count[k] ? `<span class="pc-count">${count[k]}</span>` : ''}</a>`).join('');
    document.getElementById('pc-view').innerHTML = live ? '' : [['compras', 'Compras'], ['area', 'Área usuaria']].map(([k, t]) => `<button type="button" data-act="view" data-k="${k}" aria-pressed="${db.view === k}">${t}</button>`).join('');
    document.title = `${isArea() ? 'Mis solicitudes' : MODULES[m]} | Dotacian`;
    document.querySelector('.pc-demo').hidden = !!live;
    app.innerHTML = VIEWS[m](id);
    if (live && m === 'procesos' && id && byId(id)) loadLog(byId(id)).catch(showError);
    document.getElementById('app-layout-wrapper').classList.remove('sidebar-open');
  }
  const showError = (err) => {
    console.error(err);
    const text = /fetch|network/i.test(err.message) ? 'Revisa tu conexión e inténtalo de nuevo.' : err.message;
    const foot = dialog.open && dialog.querySelector('.pc-dlg-foot');
    if (!foot) return showToast('No se pudo completar', esc(text), 'error');
    // Con una ventana abierta el aviso quedaría detrás: se muestra dentro
    let box = dialog.querySelector('.pd-error');
    if (!box) { foot.insertAdjacentHTML('beforebegin', '<p class="pd-error" role="alert"></p>'); box = dialog.querySelector('.pd-error'); }
    box.textContent = text;
  };
  let busy = false;
  // Datos reales: llama la función, vuelve a leer todo y avisa. Devuelve false si falló.
  async function send(fn, args, title, text, after) {
    if (busy) return false;
    busy = true;
    app.setAttribute('aria-busy', 'true'); dialog.setAttribute('aria-busy', 'true');
    try {
      const result = await live.rpc(fn, args);
      db = await live.load();
      if (dialog.open) dialog.close();
      if (after) after(result); else render();
      showToast(title, esc(typeof text === 'function' ? text(result) : text));
      return true;
    } catch (err) { showError(err); return false; } finally { busy = false; app.removeAttribute('aria-busy'); dialog.removeAttribute('aria-busy'); }
  }
  const commit = (title, text) => { D.save(db); render(); if (title) showToast(title, esc(text || '')); };

  const ACTIONS = {
    menu: () => document.getElementById('app-layout-wrapper').classList.toggle('sidebar-open'),
    close: () => dialog.close(),
    reset: () => { if (confirm('¿Restablecer los datos de ejemplo? Se borrará lo que cambiaste en este navegador.')) { db = D.reset(); filter = {}; chat = newChat(); go(isArea() ? 'solicitudes' : 'procesos'); } },
    view: (e) => { chat = newChat(); db.view = e.dataset.k; D.save(db); go(isArea() ? 'solicitudes' : 'procesos'); },
    filter: (e) => { filter[e.dataset.m] = e.dataset.k; render(); },
    new: () => { if (dotOn()) return openDot(); if (draft && draft.sent) draft = null; go('solicitudes', 'nueva'); focusNew('#pc-need'); },
    'dot-try': (e) => sayToDot(e.textContent),
    'dot-new': () => { if (chat.draft && !confirm('¿Empezar otra conversación? Se descarta la solicitud que no has enviado.')) return; chat = newChat(); showDot(); },
    'dot-retry': () => sayToDot(chat.messages.filter(m => m.role === 'user').pop().text, true),
    'dot-form': () => { const m = chat.messages.filter(x => x.role === 'user').pop(); draft = D.readRequest(m.text); chat.failed = ''; render(); focusNew('.pc-new-head h1'); },
    'dot-edit': (e) => openDot(`Quiero cambiar la solicitud #${e.dataset.id}: `),
    'dot-change': () => sendChange(),
    'change-yes': (e) => { const c = db.changes.find(x => x.id === e.dataset.id); if (c.kind === 'cambio' || confirm('¿Cancelar esta solicitud? El proceso termina y no se puede reabrir.')) resolveChange(c.id, true, null); },
    'change-no': (e) => openForm('No aceptar la petición', 'El área verá tu explicación.', [['note', 'Por qué no se acepta', 'required maxlength="400"']], 'Responder', (d) => resolveChange(e.dataset.id, false, d.note)),
    rules: () => openRules(),
    'dot-link': () => openLink(),
    'copy-link': (e) => navigator.clipboard.writeText(linkUrl()).then(() => { e.textContent = 'Copiado'; }, () => { e.textContent = 'No se pudo copiar'; }),
    restart: () => { draft = null; if (dotOn()) return showDot(); render(); focusNew('#pc-need'); },
    rewrite: () => { draft = { text: draft.text }; render(); focusNew('#pc-need'); },
    try: (e) => { const box = app.querySelector('#pc-need'); box.value = e.textContent; box.focus(); },
    choose: (e) => demoChoose(byId(e.dataset.id), +e.dataset.i),
    contact: (e) => { const p = byId(e.dataset.id); const n = D.CATALOG[p.category].options[+e.dataset.i][0]; p.log.push({ at: new Date().toISOString(), text: `Se registró una petición de información o demo a ${n}` }); commit('Petición registrada', `En este ejemplo no se envía ningún mensaje a ${n}.`); },
    'new-provider': () => openForm('Agregar proveedor', 'Solo lo básico. Los datos legales y fiscales se piden después.', [['name', 'Empresa', 'required maxlength="80"'], ['category', 'Qué vende', 'required maxlength="60"'], ['contact', 'Contacto', 'required maxlength="80"'], ['email', 'Correo', 'type="email" required maxlength="120"']], 'Agregar proveedor', (d) => {
      if (live) return send('add_provider', { p_company: live.companyId, p_name: d.name, p_category: d.category, p_contact: d.contact, p_email: d.email }, 'Proveedor agregado', 'Quedó con su ficha básica.');
      db.providers.push({ id: 'v' + Date.now(), ...d, stage: 'basico', docs: [] }); dialog.close(); commit('Proveedor agregado', 'Quedó con su ficha básica.');
    }),
    formal: (e) => { const v = provider(e.dataset.id); D.requestFormal(v); commit('Datos formales solicitados', `${v.name} pasa a la segunda etapa.`); },
    'doc-ask': (e) => { const v = provider(e.dataset.id); Object.assign(v.docs[+e.dataset.i], { status: 'solicitado' }); commit('Documento solicitado', `Le toca a ${v.name}.`); },
    'doc-in': (e) => { const v = provider(e.dataset.id); Object.assign(v.docs[+e.dataset.i], { status: 'recibido', expires: D.iso(365) }); const n = D.syncDocs(db, v.id); commit('Documento recibido', n ? `${v.name} completó todo. Su compra pasa a aprobación.` : 'Quedó vigente por un año.'); },
    approve: (e) => { const p = byId(e.dataset.id); const note = document.getElementById('note-' + p.id).value.trim(); if (tramos.next(p) && !tramos.demoApprove(p, note)) return commit('Paso aprobado', 'Sigue el siguiente responsable.'); D.moveTo(p, 'contrato', 'Se aprobó la compra' + (note ? `: ${note}` : '')); commit('Compra aprobada', 'Ahora sigue el contrato.'); },
    reject: (e) => {
      const p = byId(e.dataset.id); const box = document.getElementById('note-' + p.id); const note = box.value.trim();
      if (!note) { box.focus(); showToast('Falta el comentario', 'Explica qué debe cambiar para devolver la compra.', 'error'); return; }
      const start = p.dates.solicitud; p.providerId = null; p.amount = 0; p.dates = { solicitud: start }; p.stage = 'solicitud'; tramos.demoReturn(p); p.log.push({ at: new Date().toISOString(), text: `Se devolvió a solicitud: ${note}` });
      commit('Compra devuelta', 'Vuelve a Solicitudes para elegir otra opción.');
    },
    clause: (e) => { const p = byId(e.dataset.id); const c = p.clauses[+e.dataset.i]; c.status = e.dataset.s; p.log.push({ at: new Date().toISOString(), text: `${c.title}: cambio ${c.status === 'aceptada' ? 'aceptado' : 'rechazado'}` }); commit('Cambio registrado', openClauses(p).length ? 'Aún quedan puntos por acordar.' : 'Todo está acordado. Ya puedes cerrar el contrato.'); },
    'close-contract': (e) => { const p = byId(e.dataset.id); D.close(db, p); commit('Contrato cerrado', p.monthly ? 'Su pago recurrente ya aparece en Pagos.' : 'La versión final quedó guardada.'); },
    pay: (e) => { db.payments.find(x => x.id === e.dataset.id).status = e.dataset.s; commit('Decisión guardada', 'Puedes cambiarla cuando quieras.'); },
    ...politica.actions,
    ...tramos.actions,
    ...altas.actions,
  };

  // Mismas acciones con datos reales; las que no están aquí sirven para los dos casos
  const doc = (e) => provider(e.dataset.id).docs[+e.dataset.i];
  const LIVE = {
    'new-option': (e) => { const p = byId(e.dataset.id); openForm('Agregar opción', p.title, [['name', 'Proveedor', 'required maxlength="80"'], ['why', 'Por qué es buena opción', 'required maxlength="160"'], ['amount', 'Precio', MONEY], ['monthly', 'Forma de pago', MONTHLY]], 'Agregar opción', (d) => send('add_option', { p_process: p.uuid, p_provider: d.name, p_detail: d.why, p_amount: Number(d.amount), p_monthly: d.monthly === 'si' }, 'Opción agregada', 'Ya aparece en la solicitud.')); },
    'drop-option': (e) => send('remove_option', { p_option: e.dataset.i }, 'Opción quitada', 'Puedes agregar otra.'),
    choose: (e) => send('choose', { p_option: e.dataset.i }, 'Opción elegida', (stage) => stage === 'aprobacion' ? 'El proveedor ya tenía todo vigente. Pasa a aprobación.' : 'Sigue reunir los documentos del proveedor.', () => isArea() ? render() : go('procesos', e.dataset.id)),
    contact: (e) => send('log_contact', { p_option: e.dataset.i }, 'Petición registrada', 'Queda en el historial. El mensaje al proveedor lo envías tú.'),
    'edit-provider': (e) => { const v = provider(e.dataset.id); openForm('Completar ficha', v.name, [['category', 'Qué vende', 'required maxlength="60"'], ['contact', 'Contacto', 'required maxlength="80"'], ['email', 'Correo', 'type="email" required maxlength="120"']], 'Guardar ficha', (d) => send('update_provider', { p_provider: v.id, p_category: d.category, p_contact: d.contact, p_email: d.email }, 'Ficha guardada', `${v.name} ya tiene contacto.`)); },
    formal: (e) => send('request_formal', { p_provider: e.dataset.id }, 'Datos formales pendientes', 'Sus documentos ya aparecen en Documentos.'),
    'doc-ask': (e) => send('request_document', { p_document: doc(e).id }, 'Documento pendiente', 'Quedó marcado como solicitado.'),
    'doc-in': (e) => { const d = doc(e); openForm('Documento recibido', `${d.name} de ${provider(e.dataset.id).name}`, [['expires', 'Vence el', `type="date" min="${tomorrow()}" required`]], 'Marcar recibido', (f) => send('receive_document', { p_document: d.id, p_expires: f.expires }, 'Documento recibido', (n) => n ? 'El proveedor completó todo. Su compra pasa a aprobación.' : 'Quedó registrado con su vencimiento.')); },
    approve: (e) => decide(e, true),
    reject: (e) => decide(e, false),
    'new-clause': (e) => { const p = byId(e.dataset.id); openForm('Registrar cambio', 'Escribe el texto actual y cómo quedaría.', [['title', 'Cláusula', 'required maxlength="80"'], ['original', 'Texto actual (vacío si es nuevo)', 'maxlength="1000"'], ['proposed', 'Texto propuesto', 'required maxlength="1000"'], ['by', 'Quién lo propone', { proveedor: 'El proveedor', empresa: 'Tu empresa' }]], 'Registrar cambio', (d) => send('add_clause', { p_process: p.uuid, p_title: d.title, p_original: d.original, p_proposed: d.proposed, p_by: d.by }, 'Cambio registrado', 'Queda por acordar.')); },
    clause: (e) => send('resolve_clause', { p_clause: byId(e.dataset.id).clauses[+e.dataset.i].id, p_accept: e.dataset.s === 'aceptada' }, 'Respuesta registrada', 'El contrato quedó actualizado.'),
    'close-contract': (e) => {
      const p = byId(e.dataset.id);
      const close = (day) => send('close', { p_process: p.uuid, p_first_payment: day }, 'Contrato cerrado', p.monthly ? 'Su pago recurrente ya aparece en Pagos.' : 'La versión final quedó guardada.');
      if (p.monthly) openForm('Cerrar contrato', 'Después de cerrarlo no se pueden registrar más cambios.', [['day', 'Próximo pago', 'type="date" required']], 'Cerrar contrato', (d) => close(d.day));
      else if (confirm('¿Cerrar el contrato? Después no se pueden registrar más cambios.')) close(null);
    },
    'new-payment': () => openForm('Agregar pago', 'Un pago recurrente que ya tienes contratado.', [['name', 'Qué se paga', 'required maxlength="80"'], ['provider', 'Proveedor', 'required maxlength="80"'], ['amount', 'Monto', MONEY], ['due', 'Próxima fecha', `type="date" min="${tomorrow()}" required`]], 'Agregar pago', (d) => send('add_payment', { p_company: live.companyId, p_name: d.name, p_provider: d.provider, p_amount: Number(d.amount), p_due: d.due }, 'Pago agregado', 'Decide si se renueva antes de la fecha.')),
    pay: (e) => send('set_payment', { p_payment: e.dataset.id, p_status: e.dataset.s }, 'Decisión guardada', 'Puedes cambiarla cuando quieras.'),
    team: () => live.rpc('team', { p_company: live.companyId }).then(drawTeam).catch(showError),
  };
  function decide(e, ok) {
    const p = byId(e.dataset.id); const box = document.getElementById('note-' + p.id); const note = box.value.trim();
    if (!ok && !note) { box.focus(); showToast('Falta el comentario', 'Explica qué debe cambiar para devolver la compra.', 'error'); return; }
    if (ok && tramos.turn(p) === 'respaldo' && !note) { box.focus(); showToast('Falta el comentario', 'Explica por qué apruebas como respaldo.', 'error'); return; }
    const more = ok && (p.approvals || []).filter(a => a.status === 'pendiente').length > 1;
    send('decide', { p_process: p.uuid, p_approve: ok, p_note: note }, more ? 'Paso aprobado' : ok ? 'Compra aprobada' : 'Compra devuelta', more ? 'Sigue el siguiente responsable.' : ok ? 'Ahora sigue el contrato.' : 'Vuelve a Solicitudes para elegir otra opción.');
  }
  async function saveMember(form, d) {
    try {
      await live.rpc('set_member', { p_company: live.companyId, p_user: form.dataset.id, p_role: d.role || 'compras', p_area: d.area.trim() });
      showToast('Perfil guardado', 'Se aplica cuando esa persona vuelva a abrir el portal.');
    } catch (err) { showError(err); }
  }

  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-go]');
    if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); go(a.dataset.go, a.dataset.id); return; }
    const b = e.target.closest('[data-act]');
    const run = b && ((live && LIVE[b.dataset.act]) || ACTIONS[b.dataset.act]);
    if (run) run(b);
  });
  document.addEventListener('change', (e) => {
    const k = e.target.dataset.set;
    if (!k) return;
    if (live) {
      const next = { ...db.policy, [k]: k === 'options' ? Number(e.target.value) : e.target.value };
      send('set_policy', { p_company: live.companyId, p_options: next.options, p_chooser: next.chooser }, 'Política actualizada', 'Se aplica a las solicitudes por elegir.').then(ok => { if (!ok) render(); });
      return;
    }
    db.policy[k] = k === 'options' ? Number(e.target.value) : e.target.value;
    commit('Política actualizada', 'Se aplica a las solicitudes por elegir.');
  });
  document.addEventListener('submit', (e) => {
    const f = e.target.dataset.form;
    if (!f) return;
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    if (f === 'dialog') onForm(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.trim()])));
    if (f === 'member') saveMember(e.target, data);
    if (f === 'ask' && data.text.trim()) { if (dotOn() && !draft) sayToDot(data.text.trim()); else openRequest(data.text.trim()); }
    if (f === 'dot' && chat.typed.trim()) sayToDot(chat.typed.trim());
    if (f === 'dot-send') sendFicha();
    if (f === 'rules') saveRules(data.rules.trim());
    if (f === 'link') saveLink(data);
    if (f === 'request') sendRequest();
  });
  // Lo escrito se conserva si la persona cambia de pantalla
  document.addEventListener('input', (e) => {
    if (e.target.id === 'pc-say') { chat.typed = e.target.value; return; }
    const at = e.target.dataset.ficha;
    if (at !== undefined && chat.draft) { if (at === 'title') chat.draft.title = e.target.value; else chat.draft.fields[+at][1] = e.target.value; return; }
    const k = e.target.dataset.draft;
    if (k === undefined || !draft) return;
    if (k === 'title' || k === 'priority') draft[k] = e.target.value; else draft.fields[+k].value = e.target.value;
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.id === 'pc-say' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!chat.busy) e.target.form.requestSubmit(); }
  });
  window.addEventListener('popstate', render);

  // ── Sesión: igual que el resto del portal. En local se puede ver sin cuenta. ──
  async function init() {
    window._supabase = supabase.createClient('https://awuhvewotmwelurmjvmu.supabase.co', 'sb_publishable_4WG86Fal8RQ3tV0sNXZIow_hikHt0Aq', { auth: { storageKey: 'dotacian-client-token', multiTab: false } });
    const { data: { session } } = await window._supabase.auth.getSession();
    if (!session && !LOCAL) { location.href = window.clientLoginUrl() + '?reason=no_session'; return; }
    if (session) {
      const companyId = await resolveCompanyId(window._supabase, session.user.id);
      const store = window.PortalStore(window._supabase, companyId);
      const ctx = await store.rpc('context', { p_company: companyId }).catch(err => {
        if (err.code === 'PGRST202') return null; // falta ejecutar la migración: se muestra el ejemplo
        throw err;
      });
      if (ctx && !ctx.role) { app.innerHTML = empty('Tu cuenta no tiene una empresa asociada', 'Pide a quien administra Dotacian en tu empresa que te agregue.'); return; }
      if (ctx) { role = ctx.role; me = { name: ctx.name, area: ctx.area || 'Sin área' }; db = await store.load(); live = store; if (db.dot) { const saved = await store.chat().catch(err => { console.warn('No se recuperó la conversación:', err); }); if (saved) Object.assign(chat, saved); } }
    }
    render();
  }
  init().catch(err => { console.error('Error al abrir el portal:', err); if (LOCAL && !live) render(); else app.innerHTML = '<div class="pc-empty"><h3>No pudimos abrir el portal</h3><p>Revisa tu conexión y recarga la página.</p></div>'; });
})();
