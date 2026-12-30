/* Portal de compras — alta de proveedores: Compras invita, el proveedor sube sus documentos en
   /proveedor y Compras revisa el perfil que se llenó con ellos. Con datos reales deciden las
   funciones de supabase_migration_alta_proveedores.sql; sin esa migración, los proveedores
   se agregan a mano como siempre. */
window.PortalAltas = function (ui) {
  const F = window.PerfilProveedor;
  const { esc, date, chip, btn, dialog } = ui;
  const STATUS = { enviada: ['info', 'Esperando documentos'], en_revision: ['warn', 'Por revisar'], devuelta: ['info', 'En corrección'] };
  const FILES = { constancia: 'Constancia de Situación Fiscal', acta: 'Acta Constitutiva' };

  const ready = () => !!ui.db().invites; // null = falta ejecutar la migración
  const open = () => (ui.db().invites || []).filter(i => STATUS[i.status]);
  const toReview = () => open().filter(i => i.status === 'en_revision').length;
  const byId = (id) => ui.db().invites.find(i => i.id === id);
  const expired = (i) => i.status !== 'en_revision' && new Date(i.expires) < Date.now();
  const url = (i) => `${location.origin}/proveedor#${i.token}`;

  // ── Lista de altas en curso ──
  function list() {
    if (!ready() || !open().length) return '';
    const order = { en_revision: 0, devuelta: 1, enviada: 2 };
    const rows = open().sort((a, b) => order[a.status] - order[b.status]).map(i => {
      const data = `data-id="${i.id}"`;
      const act = !ui.canBuy() ? '' : i.status === 'en_revision' ? btn('alta-review', 'Revisar', 'small primary', data) : (expired(i) ? '' : btn('alta-share', 'Compartir enlace', 'small', data)) + btn('alta-cancel', 'Cancelar', 'small', data);
      return `<tr><td><b>${esc(i.profile.legal_name || i.contact)}</b><small>${esc(i.email)}</small></td><td>${expired(i) ? chip('bad', 'Enlace vencido') : chip(...STATUS[i.status])}</td><td>${date(i.submitted || i.at)}</td><td><div class="pv-actions">${act}</div></td></tr>`;
    }).join('');
    return `<section class="pv-invites"><h2 class="pc-h2">Altas en curso</h2>${ui.table(['Proveedor', 'Estado', 'Fecha', '<span class="pc-sr">Acción</span>'], rows)}</section>`;
  }

  // Un proveedor de la lista sin documentos verificados se puede invitar a completarlos
  const canInvite = (v) => ready() && ui.canBuy() && !v.verified && !open().some(i => i.providerId === v.id || (v.email && i.email === v.email.toLowerCase()));
  const invited = (v) => ready() && open().some(i => i.providerId === v.id);

  // ── Ventanas ──
  const frame = (title, body) => {
    dialog.innerHTML = `<div class="pc-dlg-head"><h2 id="pc-dialog-title">${esc(title)}</h2><button type="button" class="pc-x" data-act="close" aria-label="Cerrar">✕</button></div><div class="pc-form pv-review">${body}</div>`;
    if (!dialog.open) dialog.showModal();
  };

  function invite(v) {
    ui.openForm('Invitar proveedor', 'Solo sube su constancia y su acta. Su perfil se llena solo y él lo aprueba.', [
      ['contact', 'Contacto', `required maxlength="80" value="${esc(v && v.contact !== 'Por confirmar' ? v.contact : '')}"`],
      ['email', 'Correo', `type="email" required maxlength="200" value="${esc(v ? v.email : '')}"`]], 'Crear invitación', (d) => {
      if (ui.live()) {
        return ui.send('invite_provider', { p_company: ui.live().companyId, p_contact: d.contact, p_email: d.email, p_provider: v ? v.id : null }, 'Invitación creada', 'Falta enviarle el enlace.',
          (token) => { ui.render(); share(ui.db().invites.find(i => i.token === token)); });
      }
      const i = { id: 'i' + Date.now(), token: 'ejemplo', providerId: v ? v.id : null, contact: d.contact, email: d.email.toLowerCase(), status: 'enviada', profile: {}, note: '', files: {}, at: new Date().toISOString(), expires: new Date(Date.now() + 30 * 86400000).toISOString() };
      ui.db().invites.push(i); dialog.close(); ui.commit('Invitación creada', 'Falta enviarle el enlace.'); share(i);
    });
  }

  function share(i) {
    const text = (i.status === 'devuelta' ? `Hola, ${i.contact}. Tu registro como proveedor necesita una corrección: ${i.note}\n\nCorrígelo aquí:`
      : `Hola, ${i.contact}. Te invitamos a registrarte como nuestro proveedor. Solo sube tu Constancia de Situación Fiscal y tu Acta Constitutiva: tu perfil se llena solo y tú lo apruebas. No necesitas crear una cuenta.\n\nRegístrate aquí:`) + `\n${url(i)}`;
    const mail = `mailto:${encodeURIComponent(i.email)}?subject=${encodeURIComponent('Regístrate como nuestro proveedor')}&body=${encodeURIComponent(text)}`;
    frame('Envía el enlace', !ui.live() ? '<p class="pc-muted">En los datos de ejemplo no se crea un enlace real.</p>' : `<p class="pc-muted">El mensaje ya está escrito. Es personal: quien tenga el enlace puede ver y enviar este registro. Vence el ${date(i.expires)}.</p>
      <div class="pc-copy"><span>${esc(url(i))}</span>${btn('alta-copy', 'Copiar', 'small', `data-id="${i.id}"`)}</div>
      <div class="pc-dlg-foot"><a class="pc-btn" href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Enviar por WhatsApp</a><a class="pc-btn primary" href="${esc(mail)}">Enviar por correo</a></div>`);
  }

  // Perfil con sus archivos. Marca lo que no coincide con lo que se leyó en el documento
  function profile(p, files) {
    const read = (f) => ((files[f[2]] || {}).data || {})[f[0]];
    const cell = (f) => {
      const v = p[f[0]], doc = read(f);
      if (!v && !doc) return '';
      return `<div class="${f[3].long ? 'wide' : ''}"><dt>${f[1]}</dt><dd>${esc(F.show(f, v) || 'Sin dato')}${f[2] && f[0] !== 'sells' && files[f[2]] && doc !== v ? `<span class="pv-diff">${doc ? `El documento dice: ${esc(F.show(f, doc))}` : 'Lo escribió el proveedor: no se leyó en el documento'}</span>` : ''}</dd></div>`;
    };
    const warn = [];
    if (F.isOld(p.issued_on)) warn.push('La constancia tiene más de 3 meses.');
    if (p.tax_status && !/^activo/i.test(p.tax_status)) warn.push(`Su estatus en el SAT es “${esc(p.tax_status)}”.`);
    if (files.acta && p.person_type === 'moral' && !F.sameName(p.legal_name, files.acta.data.acta_name)) warn.push(`El acta es de otra razón social: “${esc(files.acta.data.acta_name)}”.`);
    return warn.map(w => `<p class="pc-warn">${w}</p>`).join('')
      + `<div class="pv-actions">${Object.entries(FILES).filter(([k]) => files[k]).map(([k, t]) => btn('alta-file', `Ver ${k}`, 'small', `data-path="${esc(files[k].path)}" title="${t}"`)).join('')}</div>`
      + F.GROUPS.map(([title, fields]) => { const html = fields.map(cell).join(''); return html ? `<h3>${title}</h3><dl class="pc-brief">${html}</dl>` : ''; }).join('');
  }

  const review = (i) => frame('Revisar proveedor', `<p class="pc-muted">Compara el perfil con los archivos. Al aprobarlo queda en tu lista de proveedores.</p>${profile(i.profile, i.files)}
    <div class="pc-dlg-foot">${btn('alta-return', 'Pedir corrección', '', `data-id="${i.id}"`)}${btn('alta-approve', 'Aprobar proveedor', 'primary', `data-id="${i.id}"`)}</div>`);

  // ── Ejemplo: mismas reglas que purchase_review_invite ──
  function demoApprove(i) {
    const db = ui.db(), p = i.profile;
    let v = db.providers.find(x => x.id === i.providerId || x.rfc === p.rfc);
    if (!v) { v = { id: 'v' + Date.now(), name: p.legal_name, stage: 'basico', docs: [] }; db.providers.push(v); }
    const until = new Date(p.issued_on + 'T12:00:00'); until.setMonth(until.getMonth() + 3);
    const mine = [{ name: 'Registro fiscal', status: 'recibido', expires: until.toISOString() }];
    if (p.person_type === 'moral') mine.push({ name: 'Registro de la empresa', status: 'recibido', expires: null, permanent: true });
    Object.assign(v, { rfc: p.rfc, person: p.person_type, profile: p, verified: new Date().toISOString(), category: p.sells, contact: p.contact_name, email: p.contact_email, files: i.files,
      docs: [...mine, ...v.docs.filter(d => !['Registro fiscal', 'Registro de la empresa'].includes(d.name))] });
    i.status = 'aprobada';
    ui.sync(v.id);
  }

  const actions = {
    'alta-invite': (e) => invite(e.dataset.id && ui.provider(e.dataset.id)),
    'alta-share': (e) => share(byId(e.dataset.id)),
    'alta-copy': (e) => navigator.clipboard.writeText(url(byId(e.dataset.id))).then(() => { e.textContent = 'Copiado'; }, () => { e.textContent = 'No se pudo copiar'; }),
    'alta-review': (e) => review(byId(e.dataset.id)),
    'alta-profile': (e) => { const v = ui.provider(e.dataset.id); frame(v.name, profile(v.profile, v.files || {})); },
    'alta-file': async (e) => {
      if (!ui.live()) return ui.toast('Archivo de ejemplo', 'Con datos reales aquí se abre el documento.');
      const tab = window.open('', '_blank'); // se abre antes de esperar, o el navegador la bloquea
      if (tab) tab.opener = null;
      try { const link = await ui.live().fileUrl(e.dataset.path); if (tab) tab.location = link; else location.href = link; } catch (err) { if (tab) tab.close(); ui.showError(err); }
    },
    'alta-cancel': (e) => {
      const i = byId(e.dataset.id);
      if (!confirm(`¿Cancelar la invitación de ${i.contact}? Su enlace deja de funcionar.`)) return;
      if (ui.live()) return ui.send('cancel_invite', { p_invite: i.id }, 'Invitación cancelada', 'El enlace ya no funciona.');
      i.status = 'cancelada'; ui.commit('Invitación cancelada', 'El enlace ya no funciona.');
    },
    'alta-return': (e) => {
      const i = byId(e.dataset.id);
      ui.openForm('Pedir corrección', 'El proveedor verá tu explicación al abrir su enlace.', [['note', 'Qué debe corregir', 'required maxlength="600"']], 'Devolver', (d) => {
        if (ui.live()) return ui.send('review_invite', { p_invite: i.id, p_approve: false, p_note: d.note }, 'Registro devuelto', 'Avísale con su enlace.', () => { ui.render(); share(byId(i.id)); });
        Object.assign(i, { status: 'devuelta', note: d.note }); dialog.close(); ui.commit('Registro devuelto', 'Avísale con su enlace.');
      });
    },
    'alta-approve': (e) => {
      const i = byId(e.dataset.id);
      if (ui.live()) return ui.send('review_invite', { p_invite: i.id, p_approve: true, p_note: null }, 'Proveedor aprobado', `${i.profile.legal_name} ya está en tu lista.`);
      demoApprove(i); dialog.close(); ui.commit('Proveedor aprobado', `${i.profile.legal_name} ya está en tu lista.`);
    },
  };
  return { ready, list, toReview, canInvite, invited, actions };
};
