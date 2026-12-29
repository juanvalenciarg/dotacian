/* Portal de compras — datos reales en Supabase.
   Lee las tablas purchase_* (RLS por empresa y perfil) y escribe solo con funciones:
   ver supabase_migration_purchasing_portal.sql. Devuelve la misma forma que portal-data.js */
window.PortalStore = function (sb, companyId) {
  const fail = (error) => { const e = new Error(error.message); e.code = error.code; throw e; };

  async function rpc(name, args) {
    const { data, error } = await sb.rpc('purchase_' + name, args);
    if (error) fail(error);
    return data;
  }
  async function rows(table, order) {
    const { data, error } = await sb.from('purchase_' + table).select('*').eq('company_id', companyId).order(order);
    if (error) fail(error);
    return data;
  }
  const group = (list, key) => list.reduce((m, x) => ((m[x[key]] = m[x[key]] || []).push(x), m), {});
  // Las fechas sin hora se leen en la hora local, no en UTC
  const endOfDay = (d) => d && d + 'T23:59:59';

  // Lo que agrega supabase_migration_dot_compras.sql. null = todavía no se ejecutó
  async function dotData() {
    const [rules, changes] = await Promise.all([
      sb.from('purchase_policies').select('rules').eq('company_id', companyId).maybeSingle(),
      sb.from('purchase_change_requests').select('*').eq('company_id', companyId).order('created_at'),
    ]);
    const error = rules.error || changes.error;
    if (error && ['42703', '42P01', 'PGRST204', 'PGRST205'].includes(error.code)) return null;
    if (error) fail(error);
    return { rules: (rules.data && rules.data.rules) || '', changes: changes.data };
  }

  // Enlace externo de Dot (supabase_migration_dot_enlace.sql). Solo lo ve Compras; null = la empresa no tiene
  async function dotLink() {
    const { data, error } = await sb.from('purchase_dot_links').select('slug, enabled, domains, emails').eq('company_id', companyId).maybeSingle();
    if (error && !['42P01', 'PGRST205'].includes(error.code)) fail(error);
    return data || null;
  }

  async function load() {
    const [ctx, processes, options, providers, documents, clauses, payments, dot, dotUrl] = await Promise.all([
      rpc('context', { p_company: companyId }), rows('processes', 'number'), rows('options', 'created_at'), rows('providers', 'name'),
      rows('documents', 'position'), rows('clauses', 'created_at'), rows('payments', 'due_on'), dotData(), dotLink(),
    ]);
    const number = Object.fromEntries(processes.map(p => [p.id, p.number]));
    const opts = group(options, 'process_id'), cls = group(clauses, 'process_id'), docs = group(documents, 'provider_id');
    return {
      ctx,
      dot: !!dot,
      link: dotUrl,
      view: ctx.role === 'area' ? 'area' : 'compras',
      policy: { options: ctx.options, chooser: ctx.chooser, rules: dot ? dot.rules : '' },
      changes: (dot ? dot.changes : []).map(c => ({ id: c.id, processId: number[c.process_id], kind: c.kind, changes: c.changes, reason: c.reason, by: c.requested_by_name, status: c.status, response: c.response || '', at: c.created_at })),
      processes: processes.map(p => ({
        id: p.number, uuid: p.id, title: p.title, area: p.area, by: p.requested_by_name, requestedBy: p.requested_by, category: p.category, brief: p.brief, stage: p.stage, dates: p.stage_dates,
        providerId: p.provider_id, providerName: p.provider_name, amount: Number(p.amount), monthly: p.monthly, log: [],
        options: (opts[p.id] || []).map(o => ({ id: o.id, name: o.provider_name, why: o.detail || '', amount: Number(o.amount), monthly: o.monthly })),
        clauses: (cls[p.id] || []).map(c => ({ id: c.id, title: c.title, before: '', del: c.original, ins: c.proposed, after: '', by: c.proposed_by, status: c.status })),
      })),
      providers: providers.map(v => ({
        id: v.id, name: v.name, category: v.category || '', contact: v.contact_name || '', email: v.contact_email || '', stage: v.formal_requested_at ? 'completo' : 'basico',
        docs: (docs[v.id] || []).map(d => ({ id: d.id, name: d.name, status: d.status, expires: endOfDay(d.expires_on) })),
      })),
      payments: payments.map(x => ({ id: x.id, name: x.name, provider: x.provider_name || '', amount: Number(x.amount), date: endOfDay(x.due_on), status: x.status })),
    };
  }

  async function events(processId) {
    const { data, error } = await sb.from('purchase_events').select('text, created_at, actor_name').eq('process_id', processId).order('id');
    if (error) fail(error);
    return data.map(e => ({ at: e.created_at, text: e.text, by: e.actor_name }));
  }

  // Última conversación con Dot. Si ya no tiene una ficha en curso, dura un día
  async function chat() {
    const { data, error } = await sb.from('purchase_dot_messages').select('chat_id, role, text, data, created_at').eq('company_id', companyId).order('id', { ascending: false }).limit(40);
    if (error) fail(error);
    const last = data[0];
    if (!last) return null;
    const messages = data.filter(m => m.chat_id === last.chat_id).reverse().map(m => ({ role: m.role, text: m.text, change: m.data.change, sent: m.data.sent }));
    const saved = data.find(m => m.chat_id === last.chat_id && m.role === 'dot');
    const draft = (saved && saved.data.draft) || null;
    if (!draft && Date.now() - new Date(last.created_at) > 86400000) return null;
    return { id: last.chat_id, messages, draft };
  }

  // Le escribe a Dot (función dot-compras). Los errores con texto para la persona llevan known = true
  async function say(chatId, text, draft) {
    const { data, error } = await sb.functions.invoke('dot-compras', { body: { company_id: companyId, chat_id: chatId, text, draft } });
    if (!error) return data;
    const res = error.context instanceof Response ? error.context : null;
    const body = res && await res.json().catch(() => null);
    const e = new Error((body && body.error) || error.message);
    e.known = !!(res && res.status === 403 && body && body.error);
    throw e;
  }

  return { companyId, load, rpc, events, chat, say };
};
