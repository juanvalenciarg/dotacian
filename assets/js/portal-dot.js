/* Dot con datos de ejemplo: un guion sencillo que muestra cómo se arma la ficha.
   Con datos reales responde la función dot-compras de Supabase (portal-store.js → say).
   Las dos devuelven { message, draft: { title, category, fields: [[dato, valor]] }, change } */
window.PortalDotDemo = function (D) {
  const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const STAGE = {
    solicitud: 'Compras está reuniendo opciones', documentos: 'el proveedor está completando sus documentos',
    aprobacion: 'espera una aprobación', contrato: 'se está acordando el contrato', cerrado: 'ya está contratada', cancelado: 'está cancelada',
  };

  return function reply(chat, text, db, area) {
    const t = norm(text);
    const mine = db.processes.filter(p => !area || p.area === area);
    const n = t.match(/\b1\d{3}\b/);
    const target = n ? mine.find(p => p.id === +n[0]) : mine[mine.length - 1];
    const out = (message, extra) => Object.assign({ message, draft: chat.draft, change: null }, extra);

    if (!chat.asking) {
      if (/politica|regla|quien aprueba/.test(t)) return out(db.policy.rules ? `Esto dicen las políticas de Compras:\n${db.policy.rules}` : 'Compras todavía no ha escrito sus políticas. Pregúntale directamente.');
      if (/cancel|cambi|corrig|en que va|como va|estado de/.test(t) && !target) return out('No encuentro esa solicitud entre las tuyas. ¿Me das el número?');
      if (/en que va|como va|estado de/.test(t)) return out(`La #${target.id}, ${target.title}, está en esta etapa: ${STAGE[target.stage]}.`);
      if (/cancel|cambi|corrig/.test(t)) {
        const kind = /cancel/.test(t) ? 'cancelacion' : 'cambio';
        if (!D.canChange(target, kind)) return out(`La #${target.id} ya avanzó y no admite esa petición.`);
        if (db.changes.some(c => c.processId === target.id && c.status === 'pendiente')) return out(`La #${target.id} ya tiene una petición esperando respuesta de Compras.`);
        if (kind === 'cancelacion') return out(`Puedo pedirle a Compras que cancele la #${target.id}. ¿Lo confirmas?`, { change: { number: target.id, kind, changes: [], reason: '' } });
        const row = target.brief.find(b => t.includes(norm(b[0])));
        const value = text.match(/\s(?:a|por)\s+([^,;]+?)[.\s]*$/i);
        if (!row || !value) return out(`¿Qué dato cambio y cuál es el valor nuevo? Por ejemplo: “cambia ${target.brief[0][0].toLowerCase()} de la #${target.id} a …”.`);
        return out('Así quedaría el cambio. Si lo confirmas, se lo envío a Compras.', { change: { number: target.id, kind, changes: [[row[0], value[1]]], reason: '' } });
      }
    }

    const questions = (category) => Object.fromEntries(D.questions(category));
    const nextStep = (draft) => {
      const field = draft.fields.find(([k, v]) => !v && !chat.skipped.includes(k));
      chat.asking = field ? field[0] : null;
      return field ? questions(draft.category)[field[0]] : 'Ya tengo lo necesario. Revisa la ficha y envíala a Compras cuando esté lista.';
    };
    if (!chat.draft) {
      const r = D.readRequest(text);
      const draft = { title: r.title, category: r.category, fields: [...r.fields.map(f => [f.key, f.value]), ['Pesa más', '']] };
      chat.skipped = [];
      return out(`Entendido. ${nextStep(draft)}`, { draft });
    }
    const draft = JSON.parse(JSON.stringify(chat.draft));
    const field = draft.fields.find(f => f[0] === chat.asking);
    const unknown = /^(no (lo )?se|no tengo|aun no|todavia no|ni idea)/.test(t);
    if (field && !unknown) field[1] = text.slice(0, 300);
    else if (field) (chat.skipped = chat.skipped || []).push(field[0]);
    chat.skipped = chat.skipped || [];
    return out(`${unknown ? 'No hay problema, queda por confirmar.' : 'Anotado.'} ${nextStep(draft)}`, { draft });
  };
};
