/* Activación de cuenta (/activar.html#<llave>): la persona invitada crea su contraseña y entra.
   La función "cuentas" valida la llave. Ver supabase_migration_invitaciones.sql. */
(function () {
  const app = document.getElementById('ac-app');
  const token = location.hash.slice(1);
  // detectSessionInUrl: la llave va después de # y no es una sesión
  const sb = supabase.createClient('https://awuhvewotmwelurmjvmu.supabase.co', 'sb_publishable_4WG86Fal8RQ3tV0sNXZIow_hikHt0Aq', { auth: { storageKey: 'dotacian-client-token', detectSessionInUrl: false } });
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const card = (kicker, title, text, body) => { app.innerHTML = `<section class="pc-new"><div class="pc-new-head"><p>${esc(kicker)}</p><h1 tabindex="-1">${title}</h1><p>${text}</p></div>${body}</section>`; };

  async function call(body) {
    const { data, error } = await sb.functions.invoke('cuentas', { body: { token, ...body } });
    if (!error) return data;
    const res = error.context instanceof Response ? error.context : null;
    const reply = res && await res.json().catch(() => null);
    throw Object.assign(new Error((reply && reply.error) || 'No pudimos conectar. Revisa tu conexión e inténtalo de nuevo'), { status: res && res.status });
  }

  function closed() {
    card('Dotacian', 'Este enlace ya no sirve', 'Venció, ya se usó o se creó uno más reciente. Si ya activaste tu cuenta, inicia sesión. Si no, pide otro enlace a quien te invitó.',
      '<div class="pc-new-body"><a class="pc-btn primary big" href="/login.es.html">Iniciar sesión</a></div>');
  }
  function failed() {
    card('Dotacian', 'No pudimos abrir tu invitación', 'Revisa tu conexión e inténtalo de nuevo.', '<div class="pc-new-body"><button type="button" class="pc-btn primary big" id="ac-retry">Reintentar</button></div>');
    document.getElementById('ac-retry').onclick = () => location.reload();
  }

  function form(invite) {
    card(invite.company, `Hola, ${esc(invite.name)}`, `Crea tu contraseña para entrar a Dotacian con ${esc(invite.email)}.`, `<form class="pc-new-body pc-form">
      <input type="email" name="email" autocomplete="username" value="${esc(invite.email)}" hidden readonly>
      <label>Contraseña<input type="password" name="password" required minlength="8" maxlength="72" autocomplete="new-password" aria-describedby="ac-help"></label>
      <p class="pc-muted" id="ac-help">Mínimo 8 caracteres.</p>
      <label>Repite la contraseña<input type="password" name="again" required maxlength="72" autocomplete="new-password"></label>
      <p class="pd-error" role="alert" hidden></p>
      <button class="pc-btn primary big">Activar cuenta</button></form>`);
    const f = app.querySelector('form'), alert = f.querySelector('[role=alert]'), button = f.querySelector('button');
    const say = (text) => { alert.textContent = text; alert.hidden = !text; };
    f.password.focus({ preventScroll: true });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      say('');
      const password = f.password.value;
      if (password !== f.again.value) { say('Las contraseñas no son iguales.'); f.again.focus(); return; }
      button.disabled = true; button.textContent = 'Un momento…';
      try {
        const { email } = await call({ action: 'activar', password });
        const { error } = await sb.auth.signInWithPassword({ email, password });
        // La cuenta ya quedó activa: si no se pudo entrar aquí, entra desde el inicio de sesión
        location.replace(error ? '/login.es.html' : '/app/home');
      } catch (err) {
        if (err.status === 404) return closed();
        say(`${err.message}.`);
        button.disabled = false; button.textContent = 'Activar cuenta';
      }
    });
  }

  if (!/^[0-9a-f]{64}$/.test(token)) return closed();
  call({ action: 'ver' }).then(form).catch(err => { if (err.status === 404) closed(); else { console.error('Activación:', err); failed(); } });
})();
