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

  async function load() {
    const [ctx, processes, options, providers, documents, clauses, payments] = await Promise.all([
      rpc('context', { p_company: companyId }), rows('processes', 'number'), rows('options', 'created_at'), rows('providers', 'name'),
      rows('documents', 'position'), rows('clauses', 'created_at'), rows('payments', 'due_on'),
    ]);
    const opts = group(options, 'process_id'), cls = group(clauses, 'process_id'), docs = group(documents, 'provider_id');
    return {
      ctx,
      view: ctx.role === 'area' ? 'area' : 'compras',
      policy: { options: ctx.options, chooser: ctx.chooser },
      processes: processes.map(p => ({
        id: p.number, uuid: p.id, title: p.title, area: p.area, by: p.requested_by_name, category: p.category, brief: p.brief, stage: p.stage, dates: p.stage_dates,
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

  return { companyId, load, rpc, events };
};
