/* Invitaciones de empresas y administradores (admin.empresas.html y admin.empresa.html).
   La función "cuentas" crea la cuenta y devuelve la llave una sola vez: aquí se arma el
   mensaje para enviarla. Ver supabase_migration_invitaciones.sql. */
window.Invitaciones = (function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const date = (d) => new Date(d).toLocaleDateString('es-MX', { day: 'numeric', month: 'long' });

  async function call(sb, body) {
    const { data, error } = await sb.functions.invoke('cuentas', { body });
    if (!error) return data;
    const res = error.context instanceof Response ? error.context : null;
    const reply = res && await res.json().catch(() => null);
    throw new Error((reply && reply.error) || 'No pudimos conectar con el servicio de invitaciones. Inténtalo de nuevo');
  }

  // { user_id: vencimiento } de quienes no han activado su cuenta
  async function pending(sb) {
    const { data, error } = await sb.rpc('admin_pending_invites');
    if (error) { console.warn('No se cargaron las invitaciones pendientes:', error.message); return {}; }
    return Object.fromEntries((data || []).map(i => [i.user_id, i.expires_at]));
  }
  const badge = (expires) => !expires ? '' : new Date(expires) < new Date()
    ? '<span class="inv-badge late">Invitación vencida</span>' : '<span class="inv-badge">Sin activar</span>';

  // Muestra el enlace con el mensaje ya escrito. Es la única vez que se puede ver
  function share(i) {
    const url = `${location.origin}/activar.html#${i.token}`;
    const text = `Hola, ${i.name}. Ya está listo el acceso de ${i.company} a Dotacian.\n\nCrea tu contraseña aquí:\n${url}\n\nEl enlace es personal y vence el ${date(i.expires_at)}.`;
    const mail = `mailto:${encodeURIComponent(i.email)}?subject=${encodeURIComponent('Activa tu cuenta de Dotacian')}&body=${encodeURIComponent(text)}`;
    const d = document.createElement('dialog');
    d.className = 'inv-dialog';
    d.setAttribute('aria-labelledby', 'inv-title');
    d.innerHTML = `<h2 id="inv-title">Falta enviar la invitación</h2>
      <p>Envía este enlace a <b>${esc(i.email)}</b> para que cree su contraseña. Vence el ${date(i.expires_at)}.</p>
      <div class="inv-link"><input readonly aria-label="Enlace de invitación" value="${esc(url)}"><button type="button" class="btn" data-copy>Copiar</button></div>
      <p class="inv-note">Quien tenga el enlace puede activar la cuenta: envíalo solo a esa persona. Al cerrar no podrás verlo otra vez, pero puedes crear uno nuevo.</p>
      <div class="inv-foot"><button type="button" class="btn" data-close>Cerrar</button><a class="btn" href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">WhatsApp</a><a class="btn btn-primary" href="${esc(mail)}">Enviar por correo</a></div>`;
    d.addEventListener('click', async (e) => {
      if (e.target.closest('[data-close]')) d.close();
      const copy = e.target.closest('[data-copy]');
      if (!copy) return;
      const input = d.querySelector('input');
      try { await navigator.clipboard.writeText(input.value); copy.textContent = 'Copiado'; } catch { input.select(); }
    });
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
  }

  async function renew(sb, userId, button) {
    if (button) button.disabled = true;
    try { share(await call(sb, { action: 'reenviar', user_id: userId })); }
    finally { if (button) button.disabled = false; }
  }

  const style = document.createElement('style');
  style.textContent = `
    .inv-badge { display: inline-block; margin-left: .4rem; padding: .15rem .5rem; border-radius: 999px; background: #E0F2FE; color: #075985; font-size: .7rem; font-weight: 700; }
    .inv-badge.late { background: #FEE2E2; color: #991B1B; }
    .inv-dialog { width: min(520px, calc(100vw - 2rem)); box-sizing: border-box; margin: auto; padding: 1.75rem; border: 0; border-radius: 1.25rem; box-shadow: 0 25px 50px -12px rgba(0,0,0,.25); color: #334155; font-size: .9rem; line-height: 1.5; }
    .inv-dialog::backdrop { background: rgba(15,23,42,.5); }
    .inv-dialog h2 { margin: 0 0 .5rem; font-size: 1.25rem; color: #0F172A; }
    .inv-dialog p { margin: 0 0 1rem; overflow-wrap: anywhere; }
    .inv-link { display: flex; gap: .5rem; margin-bottom: 1rem; }
    .inv-link input { flex: 1; min-width: 0; padding: .6rem .75rem; border: 1px solid #CBD5E1; border-radius: .6rem; font-size: .85rem; color: #0F172A; background: #F8FAFC; }
    .inv-dialog .inv-note { font-size: .8rem; color: #64748B; }
    .inv-foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; }
    .inv-dialog .btn { width: auto; margin: 0; padding: .6rem 1rem; border: 1px solid #CBD5E1; border-radius: .6rem; background: #fff; color: #0F172A; font: 600 .85rem/1.2 inherit; font-family: inherit; text-decoration: none; cursor: pointer; }
    .inv-dialog .btn.btn-primary { background: #0F172A; border-color: #0F172A; color: #fff; }`;
  document.head.append(style);

  return { call, pending, badge, share, renew };
})();
