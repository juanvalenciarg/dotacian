/* Portal de compras — política de la empresa (/app/politica).
   Compras marca qué tipos de compra maneja, completa los datos de cada uno y otra persona aprueba.
   Las reglas de "qué falta" se repiten en purchase_policy_missing (supabase_migration_politica_compras.sql):
   si cambias un dato obligatorio aquí, cámbialo también allá.
   Cómo se aplica a las solicitudes: portal-tramos.js y supabase_migration_politica_solicitudes.sql. */
window.PolicyRules = (function () {
  // fields: [clave, pregunta, opciones o ejemplo]. Todos son obligatorios
  const TYPES = {
    servicios: { name: 'Servicios', hint: 'Limpieza, mantenimiento, agencias', fields: [['validador', 'Área que valida la entrega', 'Ej.: Operaciones'], ['sitio', '¿El proveedor lleva personal a tus instalaciones?', ['Sí', 'No']]], reqs: ['Alcance', 'Entregables', 'Contrato'] },
    uniformes: { name: 'Uniformes', hint: 'Dotación, calzado, protección', fields: [['responsable', 'Área responsable', 'Ej.: Recursos Humanos'], ['frecuencia', 'Frecuencia de dotación', ['Trimestral', 'Cuatrimestral', 'Semestral', 'Anual', 'Según ingresos']]], reqs: ['Ficha técnica', 'Tallas', 'Muestra aprobada'] },
    hardware: { name: 'Hardware', hint: 'Redes, periféricos, componentes', fields: [['validador', 'Área técnica que valida', 'Ej.: TI']], reqs: ['Especificación técnica', 'Garantía'] },
    computo: { name: 'Equipos de cómputo', hint: 'Laptops, escritorio, servidores', fields: [['validador', 'Área técnica que valida', 'Ej.: TI'], ['perfiles', 'Perfiles de equipo por puesto', 'Ej.: Ventas, ultraligera; Diseño, alto rendimiento']], reqs: ['Configuración estándar', 'Garantía', 'Registro como activo'] },
    merchandise: { name: 'Merchandise', hint: 'Promocionales, regalos, impresos', fields: [['marca', 'Quién aprueba el uso de marca', 'Ej.: Marketing']], reqs: ['Arte aprobado', 'Muestra', 'Cantidad mínima'] },
    software: { name: 'Software', hint: 'Licencias, suscripciones, sistemas', fields: [['seguridad', 'Quién revisa la seguridad', 'Ej.: TI'], ['aviso', 'Aviso antes de la renovación', ['30 días', '60 días', '90 días']]], reqs: ['Número de licencias', 'Vigencia', 'Tratamiento de datos'] },
  };
  const CUSTOM = [['responsable', 'Área responsable', 'Ej.: Administración']];
  const ROUTES = { jefe: 'Jefe directo', centro: 'Centro de costo', centro_finanzas: 'Centro de costo y Finanzas', centro_finanzas_direccion: 'Centro de costo, Finanzas y Dirección' };
  // Las claves de ROUTES son sus pasos unidos con _: la base de datos los separa igual
  const STEPS = { jefe: 'Jefe directo', centro: 'Centro de costo', finanzas: 'Finanzas', direccion: 'Dirección', urgente: 'Compras urgentes' };
  const routeSteps = (route) => route.split('_');
  const TIERS = ['Menor', 'Estándar', 'Relevante', 'Estratégica'];
  const ATTACH = [[], [], ['Comparativo', 'Contrato'], ['Comparativo', 'Contrato', 'Caso de negocio']];

  // Montos en MXN, sin impuestos. Son un punto de partida por validar con clientes piloto
  const blank = () => ({
    types: [], custom: [], details: {},
    tiers: [{ max: 10000, quotes: 1, route: 'jefe' }, { max: 100000, quotes: 2, route: 'centro' }, { max: 500000, quotes: 3, route: 'centro_finanzas' }, { max: null, quotes: 3, route: 'centro_finanzas_direccion' }],
    urgent: { on: true, max: 50000, approver: '' },
  });

  const typeOf = (c, id) => TYPES[id] || { ...(c.custom.find(x => x.id === id) || { name: id }), hint: 'Creado por tu empresa', fields: CUSTOM, reqs: [] };
  const allTypes = (c) => [...Object.keys(TYPES), ...c.custom.map(x => x.id)];
  const positive = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

  // Cada tramo empieza donde termina el anterior: no puede haber huecos ni cruces
  function tiersError(tiers) {
    let from = 0;
    for (let i = 0; i < 4; i++) {
      const t = tiers[i];
      if (!Number.isInteger(t.quotes) || t.quotes < 1 || t.quotes > 5 || !ROUTES[t.route]) return 'Completa cotizaciones y aprobación';
      if (i < 3) {
        if (!positive(t.max)) return `Indica hasta qué monto llega ${TIERS[i]}`;
        if (t.max <= from) return `El límite de ${TIERS[i]} debe ser mayor que el anterior`;
        from = t.max;
      }
    }
    return '';
  }
  const tiersWarning = (tiers) => tiers.findIndex((t, i) => i && t.quotes < tiers[i - 1].quotes);

  // Lista de datos obligatorios: { label, ok, at }. at = id de la sección en pantalla
  function checks(c) {
    const out = [{ label: 'Elige al menos un tipo de compra', ok: c.types.length > 0, at: 'tipos' }];
    const err = tiersError(c.tiers);
    out.push({ label: `Montos y aprobaciones: ${err}`, ok: !err, at: 'montos' });
    c.types.forEach(id => {
      const t = typeOf(c, id), d = c.details[id] || {};
      t.fields.forEach(([k, q]) => out.push({ label: `${t.name}: ${q}`, ok: !!String(d[k] || '').trim(), at: 'tipo-' + id, type: id }));
      if (d.tiers) { const e = tiersError(d.tiers); out.push({ label: `${t.name}: ${e}`, ok: !e, at: 'tipo-' + id, type: id }); }
    });
    if (c.urgent.on) {
      out.push({ label: 'Compras urgentes: monto máximo', ok: positive(c.urgent.max), at: 'urgentes' });
      out.push({ label: 'Compras urgentes: quién autoriza', ok: !!c.urgent.approver.trim(), at: 'urgentes' });
    }
    return out;
  }
  const missing = (c) => checks(c).filter(x => !x.ok);
  function percent(list) {
    return list.length ? Math.floor(list.filter(x => x.ok).length / list.length * 100) : 0;
  }
  const progress = (c) => c.types.length ? percent(checks(c)) : 0;

  // Qué pide la política para una compra. null si falta el monto o los tramos no son válidos
  function evaluate(c, type, amount) {
    const d = (c.types.includes(type) && c.details[type]) || {};
    const tiers = d.tiers || c.tiers;
    if (!(amount >= 0) || tiersError(tiers)) return null;
    const i = tiers.findIndex(t => t.max === null || amount < t.max);
    const reqs = c.types.includes(type) ? [...typeOf(c, type).reqs] : [];
    if (type === 'servicios' && d.sitio === 'Sí') reqs.push('Registro REPSE, si aplica');
    return { tier: i, name: TIERS[i], quotes: tiers[i].quotes, route: ROUTES[tiers[i].route], routeKey: tiers[i].route, needs: [...new Set([...ATTACH[i], ...reqs])], own: !!d.tiers };
  }

  // Tipo de compra de una solicitud. Igual que purchase_type_for
  function typeFor(p) {
    if (p.policyType) return p.policyType;
    if (['software', 'crm'].includes(p.category)) return 'software';
    if (p.category === 'equipos') return 'computo';
    if (/uniforme|dotaci[oó]n|calzado|playera|camisa|overol/i.test(p.title)) return 'uniformes';
    return /merch|promocional|souvenir/i.test(p.title) ? 'merchandise' : 'servicios';
  }
  const yearly = (amount, monthly) => amount * (monthly ? 12 : 1);
  function ruleFor(c, p, amount, monthly) {
    const r = evaluate(c, typeFor(p), yearly(amount, monthly));
    return { ...r, steps: routeSteps(r.routeKey) };
  }

  return { TYPES, ROUTES, STEPS, routeSteps, typeFor, yearly, ruleFor, TIERS, blank, typeOf, allTypes, tiersError, tiersWarning, checks, missing, percent, progress, evaluate };
})();

// ui = piezas y estado de portal.js
window.PortalPolitica = function (ui) {
  const R = window.PolicyRules;
  const { esc, money, date, chip, btn, head, empty } = ui;
  const copy = (x) => JSON.parse(JSON.stringify(x));
  let work = null, dirty = false, seen = null; // lo que se está editando
  const sim = { type: '', amount: '' };

  const versions = () => ui.db().versions || (ui.live() ? null : (ui.db().versions = []));
  const available = () => versions() !== null; // sin la migración, el módulo no aparece
  const by = (...s) => (versions() || []).find(v => s.includes(v.status));
  const open = () => by('borrador', 'revision');
  const canEdit = () => ui.canBuy() && !by('revision');

  function current() {
    if (ui.db() !== seen && !(ui.live() && dirty)) work = null;
    seen = ui.db();
    if (!work) { const v = open() || by('activa'); work = v ? copy(v.config) : R.blank(); dirty = false; }
    return work;
  }

  // ── Piezas ──
  const opts = (list, value) => Object.entries(list).map(([k, t]) => `<option value="${esc(k)}" ${k === String(value) ? 'selected' : ''}>${esc(t)}</option>`).join('');
  const QUOTES = { 1: '1', 2: '2', 3: '3', 4: '4', 5: '5' };
  function tierTable(tiers, path) {
    return `<div class="pc-scroll pp-tiers"><table class="pc-table"><thead><tr><th scope="col">Compra</th><th scope="col">Hasta menos de</th><th scope="col">Cotizaciones</th><th scope="col">Quién aprueba</th></tr></thead><tbody>
      ${tiers.map((t, i) => `<tr><td><b>${R.TIERS[i]}</b><small>Desde <span data-from="${path}.${i}">${money(i ? tiers[i - 1].max : 0)}</span></small></td>
        <td>${i === 3 ? 'Sin tope' : `<input type="number" min="1" step="any" inputmode="decimal" data-pol="${path}.${i}.max" aria-label="${R.TIERS[i]}: hasta menos de, en pesos" value="${t.max ?? ''}">`}</td>
        <td><select data-pol="${path}.${i}.quotes" aria-label="${R.TIERS[i]}: cotizaciones">${opts(QUOTES, t.quotes)}</select></td>
        <td><select data-pol="${path}.${i}.route" aria-label="${R.TIERS[i]}: quién aprueba">${opts(R.ROUTES, t.route)}</select></td></tr>`).join('')}</tbody></table></div>
      <p class="pp-note" data-tier-note="${path}">${tierNote(tiers)}</p>`;
  }
  function tierNote(tiers) {
    const err = R.tiersError(tiers), w = R.tiersWarning(tiers);
    return err ? `<span class="pp-err">${esc(err)}.</span>` : w > 0 ? `${R.TIERS[w]} pide menos cotizaciones que ${R.TIERS[w - 1]}. Revisa si es lo que buscas.` : '';
  }
  function field(c, id, [k, q, kind]) {
    const v = (c.details[id] || {})[k] || '';
    const attrs = `data-pol="details.${id}.${k}"`;
    return `<label>${esc(q)}${Array.isArray(kind) ? `<select ${attrs}><option value="">Elige una opción</option>${kind.map(o => `<option ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select>` : `<input ${attrs} maxlength="200" autocomplete="off" placeholder="${esc(kind)}" value="${esc(v)}">`}</label>`;
  }
  function typeCard(c, id) {
    const t = R.typeOf(c, id), own = (c.details[id] || {}).tiers;
    return `<section class="pc-card" id="pp-tipo-${id}" tabindex="-1"><h2>${esc(t.name)} <span data-type-chip="${id}">${typeChip(c, id)}</span></h2>
      <div class="pc-form pp-fields">${t.fields.map(f => field(c, id, f)).join('')}
        <label class="pc-check"><input type="checkbox" data-own="${id}" ${own ? 'checked' : ''}>Usar montos y aprobaciones propios</label></div>
      ${own ? tierTable(own, `details.${id}.tiers`) : ''}${t.reqs.length ? `<p class="pc-muted">Cada compra pide: ${t.reqs.join(', ').toLowerCase()}.</p>` : ''}</section>`;
  }
  function typeChip(c, id) {
    const n = R.missing(c).filter(x => x.type === id).length;
    return n ? chip('warn', n === 1 ? 'Falta 1 dato' : `Faltan ${n} datos`) : chip('ok', 'Completo');
  }
  function progressHtml(c) {
    const n = R.progress(c), miss = c.types.length ? R.missing(c) : R.missing(c).slice(0, 1);
    return `<div class="pp-top"><b>${n} %</b><div><h2>${n === 100 ? 'Tu política está completa' : 'Avance de tu política'}</h2><p class="pc-muted">${n === 100 ? (dirty || by('borrador') || !by('activa') ? 'Ya puede enviarse a aprobación.' : 'Es la versión activa.') : 'Completa los datos pendientes para enviarla a aprobación.'}</p></div></div>
      <div class="pp-bar" role="progressbar" aria-label="Avance de la política" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${n}"><i style="width:${n}%"></i></div>
      ${miss.length ? `<ul class="pp-miss">${miss.map(x => `<li><button type="button" data-act="pol-goto" data-at="${x.at}">${esc(x.label)}</button></li>`).join('')}</ul>` : ''}`;
  }
  function simHtml(c) {
    const amount = sim.amount === '' ? NaN : Number(sim.amount);
    if (!c.types.length) return '<p class="pc-muted">Elige primero tus tipos de compra.</p>';
    const r = R.evaluate(c, sim.type || c.types[0], amount);
    if (!r) return `<p class="pc-muted">${sim.amount === '' ? 'Escribe un monto para ver qué pide tu política.' : 'Revisa el monto y los límites de cada tramo.'}</p>`;
    return `<dl class="pc-brief"><div><dt>Tramo</dt><dd>${r.name}</dd></div><div><dt>Cotizaciones</dt><dd>${r.quotes}</dd></div><div><dt>Aprueba</dt><dd>${r.route}</dd></div>${r.needs.length ? `<div class="wide"><dt>Debe incluir</dt><dd>${esc(r.needs.join(', '))}</dd></div>` : ''}</dl>`;
  }
  const simBox = (c) => `<section class="pc-card pp-sim"><h2>Prueba tu política</h2><p class="pc-muted">No crea ninguna solicitud.</p><div class="pc-form pp-fields">
      <label>Tipo de compra<select data-sim="type">${c.types.map(id => `<option value="${id}" ${id === sim.type ? 'selected' : ''}>${esc(R.typeOf(c, id).name)}</option>`).join('')}</select></label>
      <label>Monto en MXN, sin impuestos<input type="number" min="0" step="any" inputmode="decimal" data-sim="amount" value="${esc(sim.amount)}"></label></div><div id="pp-sim" aria-live="polite">${simHtml(c)}</div></section>`;

  const STATUS = { borrador: ['warn', 'Borrador'], revision: ['info', 'En aprobación'], activa: ['ok', 'Activa'], reemplazada: ['', 'Reemplazada'] };
  function statusLine() {
    const a = by('activa'), o = open();
    const text = a ? `La versión ${a.number} está activa desde el ${date(a.activatedAt)}.` : 'Aún no hay una versión activa.';
    return text + (o ? ` Versión ${o.number}: ${STATUS[o.status][1].toLowerCase()}.` : '');
  }
  function review(v) {
    return `<section class="pc-card pp-review"><h2>Aprobar la versión ${v.number}</h2><p class="pc-muted">La envió ${esc(v.by || 'Compras')}${v.at ? ` el ${date(v.at)}` : ''}.${v.reason ? ` Motivo: ${esc(v.reason)}` : ''}</p>
      <p class="pc-muted">Quien editó la versión no la aprueba, salvo que nadie más pueda hacerlo. En ese caso debe explicar el motivo.</p>
      <label>Comentario <span>(obligatorio para devolver)</span><textarea id="pp-note" rows="2" maxlength="400"></textarea></label>
      <div class="pc-acts">${btn('pol-reject', 'Devolver')}${btn('pol-approve', 'Aprobar y activar', 'primary')}</div></section>`;
  }
  const history = () => versions().length ? `<section class="pc-card"><h2>Versiones</h2><ul class="pc-list">${[...versions()].sort((a, b) => b.number - a.number).map(v => `<li><span>Versión ${v.number}${v.reason ? ` · ${esc(v.reason)}` : ''}<small class="pp-small">${esc([v.by && `Editó ${v.by}`, v.decidedBy && v.activatedAt && `Aprobó ${v.decidedBy}`, v.note].filter(Boolean).join(' · '))}</small></span>${chip(...STATUS[v.status])}</li>`).join('')}</ul></section>` : '';

  function view() {
    if (!available()) return empty('La política aún no está disponible', 'Falta activar este módulo para tu empresa.');
    const c = current(), edit = canEdit(), rev = by('revision'), ready = R.progress(c) === 100;
    if (!ui.canBuy() && !versions().length) return head('Política de compras', 'Compras todavía no la ha configurado.') + empty('Aún no hay política', 'Aparecerá aquí cuando Compras la envíe a aprobación.');
    const acts = edit ? btn('pol-save', 'Guardar borrador', '', dirty ? '' : 'disabled') + btn('pol-submit', 'Enviar a aprobación', 'primary', ready && (dirty || by('borrador') || !by('activa')) ? '' : 'disabled') : '';
    const d = by('borrador');
    return head('Política de compras', statusLine(), `<div class="pc-acts" id="pp-acts">${acts}</div>`) +
      `${d && d.note ? `<p class="pc-warn">Se devolvió con este comentario: ${esc(d.note)}</p>` : ''}${rev ? review(rev) : ''}
      <div class="pc-cols"><fieldset class="pp-main" ${edit ? '' : 'disabled'}><legend class="pc-sr">Configuración de la política</legend>
        <section class="pc-card" id="pp-tipos" tabindex="-1"><h2>¿Qué compra tu empresa?</h2><p class="pc-muted">Marca todos los que apliquen. Solo te pediremos los datos de esos tipos.</p>
          <div class="pp-types">${R.allTypes(c).map(id => { const t = R.typeOf(c, id); return `<label><input type="checkbox" data-type="${id}" ${c.types.includes(id) ? 'checked' : ''}><span><b>${esc(t.name)}</b><small>${esc(t.hint)}</small></span></label>`; }).join('')}</div>
          ${edit ? btn('pol-custom', '+ Otro tipo', 'small') : ''}</section>
        <section class="pc-card" id="pp-montos" tabindex="-1"><h2>Montos y aprobaciones <small>MXN, sin impuestos</small></h2><p class="pc-muted">Se aplican a todos los tipos, salvo los que tengan montos propios. Son valores sugeridos: ajústalos a tu empresa.</p>${tierTable(c.tiers, 'tiers')}</section>
        ${c.types.map(id => typeCard(c, id)).join('')}
        <section class="pc-card" id="pp-urgentes" tabindex="-1"><h2>Compras urgentes</h2><div class="pc-form pp-fields">
          <label class="pc-check"><input type="checkbox" data-pol="urgent.on" ${c.urgent.on ? 'checked' : ''}>Permitir compras urgentes</label>
          ${c.urgent.on ? `<label>Monto máximo en MXN<input type="number" min="1" step="any" inputmode="decimal" data-pol="urgent.max" value="${c.urgent.max ?? ''}"></label><label>Quién autoriza<input data-pol="urgent.approver" maxlength="200" autocomplete="off" placeholder="Ej.: Dirección de Finanzas" value="${esc(c.urgent.approver)}"></label>` : ''}</div>
          ${c.urgent.on ? '<p class="pc-muted">Las cotizaciones y anexos se completan en las 72 horas siguientes.</p>' : ''}</section>
      </fieldset>
      <aside class="pp-side"><section class="pc-card" id="pp-progress">${progressHtml(c)}</section>${simBox(c)}${ui.tramos().approversCard()}${history()}
        <p class="pc-muted">${ui.tramos().ready() ? 'Al activarla, las solicitudes nuevas exigen las cotizaciones y aprobaciones de su tramo. Las compras que ya tienen proveedor elegido no cambian.' : 'Por ahora esta política orienta a tu equipo. Las solicitudes siguen usando las opciones y aprobaciones de siempre.'}</p></aside></div>`;
  }

  // ── Cambios: solo se redibuja lo que depende del dato, para no perder el foco ──
  function touch() {
    const was = dirty; dirty = true;
    const c = work, put = (sel, html) => { const el = document.querySelector(sel); if (el) el.innerHTML = html; };
    put('#pp-progress', progressHtml(c)); put('#pp-sim', simHtml(c));
    c.types.forEach(id => put(`[data-type-chip="${id}"]`, typeChip(c, id)));
    document.querySelectorAll('[data-from]').forEach(el => { const [path, i] = split(el.dataset.from); if (+i) el.textContent = money(get(path)[i - 1].max); });
    document.querySelectorAll('[data-tier-note]').forEach(el => { el.innerHTML = tierNote(get(el.dataset.tierNote)); });
    const save = document.querySelector('[data-act="pol-save"]'), submit = document.querySelector('[data-act="pol-submit"]');
    if (save) save.disabled = false;
    if (submit) submit.disabled = R.progress(c) !== 100;
    return was;
  }
  const split = (path) => { const at = path.lastIndexOf('.'); return [path.slice(0, at), path.slice(at + 1)]; };
  const get = (path) => path.split('.').reduce((o, k) => o[k], work);
  function redraw(sel) { ui.render(); const el = document.querySelector(sel); if (el) el.focus({ preventScroll: true }); }

  function onEdit(e) {
    const el = e.target, s = el.dataset;
    if (s.sim) { sim[s.sim] = el.value; document.getElementById('pp-sim').innerHTML = simHtml(work); return; }
    if (!s.pol && !s.type && !s.own) return;
    if (s.type) {
      work.types = R.allTypes(work).filter(id => id === s.type ? el.checked : work.types.includes(id));
      if (!work.types.includes(sim.type)) sim.type = '';
      dirty = true; return redraw(`[data-type="${s.type}"]`);
    }
    if (s.own) {
      const d = work.details[s.own] = work.details[s.own] || {};
      if (el.checked) d.tiers = copy(work.tiers); else delete d.tiers;
      dirty = true; return redraw(`[data-own="${s.own}"]`);
    }
    const [path, key] = split(s.pol);
    if (path.startsWith('details.')) { const id = path.split('.')[1]; work.details[id] = work.details[id] || {}; }
    get(path)[key] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (el.value === '' ? null : Number(el.value)) : key === 'quotes' ? Number(el.value) : el.value;
    if (el.type === 'checkbox') { dirty = true; return redraw(`[data-pol="${s.pol}"]`); }
    touch();
  }
  // Las casillas avisan con input y con change: se atiende una sola vez
  document.addEventListener('input', (e) => { if (e.target.type !== 'checkbox' && work) onEdit(e); });
  document.addEventListener('change', (e) => { if (e.target.type === 'checkbox' && work) onEdit(e); });
  window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

  // ── Guardar, enviar y decidir ──
  const now = () => new Date().toISOString();
  const reset = () => { work = null; dirty = false; };
  async function save(quiet) {
    if (ui.live()) return ui.send('policy_save', { p_company: ui.live().companyId, p_config: work }, 'Borrador guardado', 'La versión activa no cambia hasta que se apruebe.', () => { reset(); ui.render(); });
    let v = by('borrador');
    if (!v) { v = { id: 'pv' + Date.now(), number: Math.max(0, ...versions().map(x => x.number)) + 1, status: 'borrador' }; versions().push(v); }
    Object.assign(v, { config: copy(work), by: ui.me().name, at: now() });
    reset();
    ui.commit(quiet ? '' : 'Borrador guardado', 'La versión activa no cambia hasta que se apruebe.');
    return true;
  }
  async function submit() {
    if (R.progress(current()) !== 100) return;
    if ((dirty || !by('borrador')) && !await save(true)) return;
    const v = by('borrador');
    const go = (reason) => {
      if (ui.live()) return ui.send('policy_submit', { p_company: ui.live().companyId, p_reason: reason }, 'Política enviada', 'Otra persona debe aprobarla para activarla.', () => { reset(); ui.render(); });
      Object.assign(v, { status: 'revision', reason, note: '', at: now() }); reset(); ui.closeDialog(); ui.commit('Política enviada', 'Otra persona debe aprobarla para activarla.');
    };
    if (v.number === 1) return go('');
    ui.openForm('Enviar a aprobación', 'Explica qué cambia frente a la versión anterior.', [['reason', 'Motivo del cambio', 'required maxlength="300"']], 'Enviar', (d) => go(d.reason));
  }
  function decide(ok) {
    const box = document.getElementById('pp-note'), note = box.value.trim(), v = by('revision');
    if (!note && (!ok || !ui.live())) { box.focus(); ui.toast('Falta el comentario', ok ? 'Tú editaste esta versión: explica por qué la apruebas.' : 'Explica qué debe cambiar.', 'error'); return; }
    const title = ok ? 'Política activa' : 'Política devuelta', text = ok ? `La versión ${v.number} ya está vigente.` : 'Volvió a borrador con tu comentario.';
    if (ui.live()) return ui.send('policy_decide', { p_company: ui.live().companyId, p_approve: ok, p_note: note }, title, text, () => { reset(); ui.render(); });
    if (ok) { const old = by('activa'); if (old) old.status = 'reemplazada'; Object.assign(v, { status: 'activa', activatedAt: now(), decidedBy: ui.me().name, note }); } else Object.assign(v, { status: 'borrador', note });
    reset(); ui.commit(title, text);
  }

  const actions = {
    'pol-save': () => save(),
    'pol-submit': () => submit(),
    'pol-approve': () => decide(true),
    'pol-reject': () => decide(false),
    'pol-goto': (e) => { const el = document.getElementById('pp-' + e.dataset.at); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); const f = [...el.querySelectorAll('input, select')].find(x => !x.value && x.type !== 'checkbox'); (f || el).focus({ preventScroll: true }); },
    'pol-custom': () => ui.openForm('Otro tipo de compra', 'Aparecerá junto a los demás y ya quedará marcado.', [['name', 'Nombre', 'required maxlength="40"']], 'Agregar', (d) => {
      const c = current();
      if (R.allTypes(c).some(id => R.typeOf(c, id).name.toLowerCase() === d.name.toLowerCase())) return ui.toast('Ese tipo ya existe', 'Márcalo en la lista.', 'error');
      const id = 'x' + Date.now().toString(36);
      c.custom.push({ id, name: d.name }); c.types.push(id); dirty = true;
      ui.closeDialog(); redraw(`[data-type="${id}"]`);
    }),
  };
  return { view, actions, available };
};
