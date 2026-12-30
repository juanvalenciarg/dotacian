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
    const [rules, changes, allowed] = await Promise.all([
      sb.from('purchase_policies').select('rules').eq('company_id', companyId).maybeSingle(),
      sb.from('purchase_change_requests').select('*').eq('company_id', companyId).order('created_at'),
      sb.rpc('purchase_dot_allowed', { p_company: companyId }), // lo decide Dotacian (supabase_migration_dot_admin.sql)
    ]);
    const error = rules.error || changes.error;
    if (error && ['42703', '42P01', 'PGRST204', 'PGRST205'].includes(error.code)) return null;
    if (error) fail(error);
    return { allowed: allowed.error ? allowed.error.code === 'PGRST202' : allowed.data, rules: (rules.data && rules.data.rules) || '', changes: changes.data };
  }

  // Enlace externo de Dot (supabase_migration_dot_enlace.sql). Solo lo ve Compras; null = la empresa no tiene
  async function dotLink() {
    const { data, error } = await sb.from('purchase_dot_links').select('slug, enabled, domains, emails').eq('company_id', companyId).maybeSingle();
    if (error && !['42P01', 'PGRST205'].includes(error.code)) fail(error);
    return data || null;
  }

  // Versiones de la política (supabase_migration_politica_compras.sql). null = todavía no se ejecutó
  async function policyVersions() {
    const { data, error } = await sb.from('purchase_policy_versions').select('*').eq('company_id', companyId).order('number');
    if (error && ['42P01', 'PGRST205'].includes(error.code)) return null;
    if (error) fail(error);
    return data.map(v => ({ id: v.id, number: v.number, status: v.status, config: v.config, reason: v.reason, by: v.edited_by_name, at: v.updated_at, decidedBy: v.decided_by_name, note: v.decision_note, activatedAt: v.activated_at }));
  }

  // La política aplicada a las solicitudes (supabase_migration_politica_solicitudes.sql). null = todavía no se ejecutó
  async function flow() {
    const missing = (e) => ['PGRST202', '42P01', 'PGRST205'].includes(e.code);
    try {
      const [policy, approvals, turns, approvers] = await Promise.all([
        rpc('active_policy', { p_company: companyId }), rows('approvals', 'position'), rpc('my_turns', { p_company: companyId }),
        rpc('approver_list', { p_company: companyId }).catch(e => { if (e.code === 'P0001') return []; throw e; }), // un área no ve esta lista
      ]);
      return { policy, approvers, approvals: group(approvals, 'process_id'), turns: Object.fromEntries(turns.map(t => [t.process_id, t.mode])) };
    } catch (e) { if (missing(e)) return null; throw e; }
  }

  // Altas de proveedores (supabase_migration_alta_proveedores.sql). null = todavía no se ejecutó
  async function onboarding() {
    const [invites, files] = await Promise.all([
      sb.from('purchase_provider_invites').select('*').eq('company_id', companyId).order('created_at'),
      sb.from('purchase_provider_files').select('*').eq('company_id', companyId),
    ]);
    const error = invites.error || files.error;
    if (error && ['42P01', 'PGRST205'].includes(error.code)) return null;
    if (error) fail(error);
    const byKind = (list) => Object.fromEntries((list || []).sort((a, b) => a.created_at < b.created_at ? -1 : 1).map(f => [f.kind, { name: f.file_name, path: f.path, data: f.data }]));
    const ofInvite = group(files.data, 'invite_id'), ofProvider = group(files.data.filter(f => f.provider_id), 'provider_id');
    return {
      files: (id) => byKind(ofProvider[id]),
      invites: invites.data.map(i => ({ id: i.id, token: i.token, providerId: i.provider_id, contact: i.contact_name, email: i.email, status: i.status, profile: i.profile, note: i.note || '', files: byKind(ofInvite[i.id]), at: i.created_at, submitted: i.submitted_at, expires: i.expires_at })),
    };
  }
  // Enlace temporal a un archivo privado
  async function fileUrl(path) {
    const { data, error } = await sb.storage.from('provider-docs').createSignedUrl(path, 300);
    if (error) fail(error);
    return data.signedUrl;
  }

  async function load() {
    const [ctx, processes, options, providers, documents, clauses, payments, dot, dotUrl, versions, rules, altas] = await Promise.all([
      rpc('context', { p_company: companyId }), rows('processes', 'number'), rows('options', 'created_at'), rows('providers', 'name'),
      rows('documents', 'position'), rows('clauses', 'created_at'), rows('payments', 'due_on'), dotData(), dotLink(), policyVersions(), flow(), onboarding(),
    ]);
    const number = Object.fromEntries(processes.map(p => [p.id, p.number]));
    const opts = group(options, 'process_id'), cls = group(clauses, 'process_id'), docs = group(documents, 'provider_id');
    return {
      ctx,
      dot: !!dot && dot.allowed,
      link: dotUrl,
      versions,
      flow: rules,
      invites: altas && altas.invites,
      view: ctx.role === 'area' ? 'area' : 'compras',
      policy: { options: ctx.options, chooser: ctx.chooser, rules: dot ? dot.rules : '' },
      changes: (dot ? dot.changes : []).map(c => ({ id: c.id, processId: number[c.process_id], kind: c.kind, changes: c.changes, reason: c.reason, by: c.requested_by_name, status: c.status, response: c.response || '', at: c.created_at })),
      processes: processes.map(p => ({
        id: p.number, uuid: p.id, title: p.title, area: p.area, by: p.requested_by_name, requestedBy: p.requested_by, category: p.category, brief: p.brief, stage: p.stage, dates: p.stage_dates,
        providerId: p.provider_id, providerName: p.provider_name, amount: Number(p.amount), monthly: p.monthly, log: [],
        policyType: p.policy_type, tier: p.policy_tier, turn: rules && rules.turns[p.id],
        exception: p.policy_exception && { kind: p.policy_exception.kind, reason: p.policy_exception.reason, due: p.policy_exception.due_at, done: p.policy_exception.completed_at },
        approvals: ((rules && rules.approvals[p.id]) || []).map(a => ({ step: a.step, status: a.status, by: a.decided_by_name, at: a.decided_at, note: a.note })),
        options: (opts[p.id] || []).map(o => ({ id: o.id, name: o.provider_name, why: o.detail || '', amount: Number(o.amount), monthly: o.monthly })),
        clauses: (cls[p.id] || []).map(c => ({ id: c.id, title: c.title, before: '', del: c.original, ins: c.proposed, after: '', by: c.proposed_by, status: c.status })),
      })),
      providers: providers.map(v => ({
        id: v.id, name: v.name, category: v.category || '', contact: v.contact_name || '', email: v.contact_email || '', stage: v.formal_requested_at ? 'completo' : 'basico',
        rfc: v.rfc || '', person: v.person_type, profile: v.profile || {}, verified: v.verified_at, files: altas ? altas.files(v.id) : {},
        docs: (docs[v.id] || []).map(d => ({ id: d.id, name: d.name, status: d.status, expires: endOfDay(d.expires_on), permanent: !!d.permanent })),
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

  return { companyId, load, rpc, events, chat, say, fileUrl };
};
