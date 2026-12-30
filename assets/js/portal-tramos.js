/* Portal de compras — la política aplicada a las solicitudes: cotizaciones, excepciones y
   aprobación por pasos. Con datos reales deciden las funciones de
   supabase_migration_politica_solicitudes.sql; aquí se muestra lo mismo antes de intentarlo.
   Sin política activa, o sin esa migración, el portal funciona como siempre. */
window.PortalTramos = function (ui) {
  const R = window.PolicyRules;
  const { esc, money, date, chip, btn } = ui;
  const now = () => new Date().toISOString();

  // { number, config } o null
  function policy() {
    if (ui.live()) return (ui.db().flow && ui.db().flow.policy) || null;
    return (ui.db().versions || []).find(v => v.status === 'activa') || null;
  }
  const ready = () => !ui.live() || !!ui.db().flow; // el motor existe, con o sin política activa
  const rule = (p, o) => R.ruleFor(policy().config, p, o.amount, o.monthly);
  const have = (opts) => new Set(opts.map(o => o.name.trim().toLowerCase())).size;
  const maxOptions = () => ui.live() ? 5 : Math.max(ui.db().policy.options, ...policy().config.tiers.map(t => t.quotes));

  // ── En la solicitud ──
  function typePicker(p) {
    const c = policy().config, at = R.typeFor(p), known = c.types.includes(at);
    return `<section class="pc-card pc-policy"><div><h2>Política versión ${policy().number}</h2><p class="pc-muted">El monto de la opción que elijas define cotizaciones y aprobación. Un pago mensual cuenta por 12 meses.</p></div>
      <label>Tipo de compra<select data-tramo-type="${p.id}">${known ? '' : '<option value="" selected>Matriz general</option>'}${c.types.map(id => `<option value="${esc(id)}" ${id === at ? 'selected' : ''}>${esc(R.typeOf(c, id).name)}</option>`).join('')}</select></label></section>`;
  }
  function optionNote(p, o, opts) {
    const r = rule(p, o), n = have(opts);
    return `<div class="pt-rule">${chip(n >= r.quotes ? 'ok' : 'warn', n >= r.quotes ? 'Cotizaciones completas' : `Tiene ${n} de ${r.quotes} cotizaciones`)}<small>Compra ${r.name.toLowerCase()} · Aprueba: ${esc(r.route)}</small></div>`;
  }
  const meets = (p, o, opts) => have(opts) >= rule(p, o).quotes;
  function chooseButton(p, o, opts) {
    const data = `data-id="${p.id}" data-i="${o.id}"`;
    return meets(p, o, opts) ? btn('choose', 'Elegir', 'primary', data) : btn('tramo-exception', 'Elegir con excepción', '', data);
  }
  function askException(p, o) {
    const c = policy().config, total = R.yearly(o.amount, o.monthly), kinds = { unico: 'Solo hay un proveedor posible' };
    if (c.urgent.on && total <= c.urgent.max) kinds.urgente = `Es urgente (autoriza ${c.urgent.approver})`;
    const r = rule(p, o);
    ui.openForm('Elegir con excepción', `Este monto pide ${r.quotes} cotizaciones. Quien aprueba verá tu explicación.`, [['kind', 'Motivo', kinds], ['reason', 'Explicación', 'required maxlength="400"']], 'Elegir opción', (d) => {
      if (ui.live()) return ui.send('choose_exception', { p_option: o.id, p_kind: d.kind, p_reason: d.reason }, 'Opción elegida', 'La excepción quedó registrada.', () => ui.afterChoose(p.id));
      ui.closeDialog(); ui.demoChoose(p, o.id, d);
    });
  }
  // Datos de ejemplo: lo mismo que purchase_choose_with. Se llama antes de mover el proceso
  function demoStart(p, o, exception) {
    if (!policy()) return;
    const r = rule(p, o), urgent = exception && exception.kind === 'urgente';
    Object.assign(p, { tier: r.name, exception: exception ? { kind: exception.kind, reason: exception.reason } : null, approvals: (urgent ? ['urgente'] : r.steps).map(step => ({ step, status: 'pendiente' })) });
    p.log.push({ at: now(), text: `Política versión ${policy().number}, tramo ${r.name}${exception ? `. ${KIND[exception.kind]}: ${exception.reason}` : ''}` });
  }

  // ── Aprobación ──
  const KIND = { unico: 'Proveedor único', urgente: 'Compra urgente' };
  const steps = (p) => p.approvals || [];
  const next = (p) => steps(p).find(a => a.status === 'pendiente');
  const turn = (p) => !steps(p).length ? 'libre' : ui.live() ? p.turn || null : 'asignado';
  const names = (p, step) => (ui.approvers() || []).filter(a => a.step === step && (!a.area || a.area.toLowerCase() === p.area.toLowerCase())).map(a => a.name);
  function stepList(p) {
    if (!steps(p).length) return '';
    const at = next(p);
    return `<ol class="pt-steps">${steps(p).map(a => `<li><span><b>${R.STEPS[a.step]}</b><small>${esc(a.status === 'aprobada' ? [a.by, a.at && date(a.at), a.note].filter(Boolean).join(' · ') : names(p, a.step).join(', ') || 'Sin responsable asignado')}</small></span>${a.status === 'aprobada' ? chip('ok', 'Aprobado') : a === at && p.stage === 'aprobacion' ? chip('warn', 'En espera') : chip('', 'Pendiente')}</li>`).join('')}</ol>`;
  }
  const overdue = (x) => x && x.kind === 'urgente' && x.due && !x.done && new Date(x.due) < Date.now();
  function exceptionHtml(p) {
    const x = p.exception;
    return x ? `<p class="pc-warn"><b>${KIND[x.kind]}.</b> ${esc(x.reason)}${x.kind === 'urgente' && x.due ? ` ${x.done ? 'Soportes completos.' : `Los soportes ${overdue(x) ? 'vencieron' : 'vencen'} el ${date(x.due)}.`}` : ''}</p>` : '';
  }
  function detail(p) {
    if (!p.tier) return '';
    const x = p.exception;
    return `<section class="pc-card wide"><h2>Según la política <small>Compra ${esc(p.tier.toLowerCase())}</small></h2>${exceptionHtml(p)}${x && x.kind === 'urgente' && x.due && !x.done && ui.canBuy() ? `<p>${btn('tramo-done', 'Marcar soportes completos', 'small', `data-id="${p.id}"`)}</p>` : ''}${stepList(p)}</section>`;
  }
  const approvalNote = (p) => turn(p) === 'respaldo' ? 'Este paso no tiene responsable. Puedes aprobarlo como respaldo si explicas el motivo.' : '';
  // Datos de ejemplo. Devuelve true si ya aprobaron todos los pasos
  function demoApprove(p, note) {
    const a = next(p);
    if (!a) return true;
    Object.assign(a, { status: 'aprobada', by: ui.me().name, at: now(), note });
    p.log.push({ at: a.at, text: `${R.STEPS[a.step]} aprobó${note ? `: ${note}` : ''}` });
    if (next(p)) return false;
    if (p.exception && p.exception.kind === 'urgente') p.exception.due = new Date(Date.now() + 72 * 3600000).toISOString();
    return true;
  }
  const demoReturn = (p) => Object.assign(p, { tier: null, exception: null, approvals: [] });

  // ── Quién aprueba cada paso (en Política) ──
  const missingSteps = () => {
    if (!policy()) return [];
    const c = policy().config, used = new Set();
    [c.tiers, ...c.types.map(id => (c.details[id] || {}).tiers).filter(Boolean)].flat().forEach(t => R.routeSteps(t.route).forEach(s => used.add(s)));
    if (c.urgent.on) used.add('urgente');
    const on = (s) => (ui.approvers() || []).filter(a => a.step === s && a.valid !== false);
    return Object.keys(R.STEPS).filter(s => used.has(s) && !on(s).some(a => !a.area)).map(s => R.STEPS[s] + (on(s).length ? ' (solo cubre algunas áreas)' : ''));
  };
  function approversCard() {
    if (!ready()) return '';
    const list = ui.approvers() || [], miss = missingSteps();
    return `<section class="pc-card"><h2>Quién aprueba cada paso</h2><p class="pc-muted">Se puede cambiar sin crear otra versión.</p>
      ${miss.length ? `<p class="pc-warn pt-gap">Falta asignar: ${miss.join(', ')}. Donde falte alguien decide el dueño de la cuenta.</p>` : ''}
      ${list.length ? `<ul class="pc-list">${list.map(a => `<li><span>${esc(a.name)}<small class="pp-small">${R.STEPS[a.step]}${a.area ? ` · ${esc(a.area)}` : ''}${a.valid === false ? ' · Ya no puede aprobar' : ''}</small></span>${ui.canBuy() ? btn('tramo-drop', 'Quitar', 'small', `data-id="${a.id}" aria-label="Quitar a ${esc(a.name)} de ${R.STEPS[a.step]}"`) : ''}</li>`).join('')}</ul>` : ''}
      ${ui.canBuy() ? `<p class="pt-add">${btn('tramo-add', '+ Asignar persona', 'small')}</p>` : ''}</section>`;
  }
  function formApprover(people) {
    if (!Object.keys(people).length) return ui.toast('Nadie puede aprobar todavía', 'Dale a alguien el perfil Aprobador en Perfiles del equipo.', 'error');
    ui.openForm('Asignar persona', 'Solo aparecen personas con perfil Aprobador o Compras.', [['step', 'Paso', R.STEPS], ['user', 'Persona', people], ['area', 'Área (vacío = todas)', 'maxlength="60"']], 'Asignar', (d) => {
      if (ui.live()) return ui.send('add_approver', { p_company: ui.live().companyId, p_step: d.step, p_area: d.area, p_user: d.user }, 'Persona asignada', 'Ya puede decidir en ese paso.');
      const list = ui.db().approvers = ui.db().approvers || [];
      list.push({ id: 'a' + Date.now(), step: d.step, area: d.area, name: d.user });
      ui.closeDialog(); ui.commit('Persona asignada', 'Ya puede decidir en ese paso.');
    });
  }

  document.addEventListener('change', (e) => {
    const id = e.target.dataset.tramoType;
    if (!id || !e.target.value) return;
    const p = ui.byId(id);
    if (ui.live()) return ui.send('set_type', { p_process: p.uuid, p_type: e.target.value }, 'Tipo actualizado', 'Se revisaron los requisitos.').then(ok => { if (!ok) ui.render(); });
    p.policyType = e.target.value; ui.commit('Tipo actualizado', 'Se revisaron los requisitos.');
  });

  const actions = {
    'tramo-exception': (e) => { const p = ui.byId(e.dataset.id); askException(p, ui.options(p).find(o => String(o.id) === e.dataset.i)); },
    'tramo-add': () => {
      if (!ui.live()) return formApprover(Object.fromEntries([...new Set(ui.db().processes.map(p => p.by))].map(n => [n, n])));
      ui.live().rpc('team', { p_company: ui.live().companyId }).then(t => formApprover(Object.fromEntries(t.filter(u => u.role !== 'area').map(u => [u.user_id, u.name || u.email])))).catch(ui.showError);
    },
    'tramo-drop': (e) => {
      if (ui.live()) return ui.send('remove_approver', { p_approver: e.dataset.id }, 'Persona quitada', 'Ya no decide en ese paso.');
      ui.db().approvers = ui.db().approvers.filter(a => a.id !== e.dataset.id); ui.commit('Persona quitada', 'Ya no decide en ese paso.');
    },
    'tramo-done': (e) => {
      const p = ui.byId(e.dataset.id);
      if (ui.live()) return ui.send('complete_exception', { p_process: p.uuid }, 'Soportes completos', 'La excepción quedó cerrada.');
      p.exception.done = now(); p.log.push({ at: now(), text: 'Se completaron los soportes de la compra urgente' }); ui.commit('Soportes completos', 'La excepción quedó cerrada.');
    },
  };
  return { policy, ready, maxOptions, typePicker, optionNote, chooseButton, meets, demoStart, stepList, exceptionHtml, detail, turn, next, approvalNote, demoApprove, demoReturn, approversCard, overdue, actions };
};
