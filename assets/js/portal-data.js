/* ==========================================================================
   Portal de compras — datos de ejemplo y reglas del proceso.
   Por ahora todo vive en localStorage. Cuando existan las tablas en Supabase
   solo hay que reemplazar load() y save(); las reglas no cambian.

   Un proceso pasa por: solicitud → documentos → aprobacion → contrato → cerrado
   ========================================================================== */
window.PortalData = (function () {
  const KEY = 'dotacian_portal_compras_v1';
  const DAY = 86400000;
  const iso = (n) => new Date(Date.now() + n * DAY).toISOString();

  const STAGES = [
    ['solicitud', 'Solicitud'], ['documentos', 'Documentos'],
    ['aprobacion', 'Aprobación'], ['contrato', 'Contrato'], ['cerrado', 'Contratado'],
  ];
  const DOCS = ['Registro fiscal', 'Registro de la empresa', 'Certificado bancario', 'Póliza de seguro'];

  // Qué pregunta la solicitud según lo que el área necesita: [nombre en la ficha, pregunta]
  const CATALOG = {
    equipos: {
      label: 'Equipos', re: /comput|laptop|port[aá]til|celular|monitor|impresora|tablet|equipos?\b/i,
      ask: [['Cantidad', '¿Cuántos necesitas?'], ['Tipo', '¿Qué tipo de equipo prefieres? ¿Lo usarán fuera de la oficina?'], ['Uso', '¿Qué programas o tareas van a realizar?'], ['Lugar', '¿En qué ciudad y país se entregan?']],
      options: [['TecnoRed', 'Compra directa, entrega inmediata', 168000], ['Rentek', 'Renta a 36 meses con reemplazo', 6400, true], ['Segunda Línea', 'Equipos reacondicionados, menor costo', 97000], ['Ofimax Pro', 'Incluye instalación en sitio', 181000], ['NubeTec', 'Renta flexible sin plazo mínimo', 7900, true]],
    },
    crm: {
      label: 'CRM', re: /\bcrm\b/i,
      ask: [['Situación actual', '¿Qué usan hoy para llevar los clientes?'], ['Conexiones', '¿Con qué herramientas debe conectarse?'], ['Usuarios', '¿Cuántas personas lo van a usar?'], ['Países', '¿En qué países lo van a usar?']],
      options: [['Ventia', 'Conecta correo, WhatsApp y facturación', 21000, true], ['ClienteUno', 'El más fácil de adoptar', 16500, true], ['Embudo', 'Menor costo por usuario', 11000, true], ['Relaciona', 'Reportes avanzados para gerencia', 26000, true], ['Trato', 'Implementación en dos semanas', 18200, true]],
    },
    software: {
      label: 'Software', re: /software|sistema|plataforma|licencia|n[oó]mina|\brh\b|app\b|aplicaci[oó]n/i,
      ask: [['Necesidad principal', '¿Qué quieres resolver primero con esta herramienta?'], ['Usuarios', '¿Cuántas personas la van a usar?'], ['Países', '¿En qué países la van a usar?']],
      options: [['Planta Digital', 'Cubre México y Colombia', 18400, true], ['Suma RH', 'Implementación más corta', 14900, true], ['Personas+', 'Soporte local por teléfono', 16800, true], ['Integra', 'Se conecta con tu contabilidad', 22500, true], ['Básico', 'Solo lo esencial, menor costo', 8700, true]],
    },
    evento: {
      label: 'Eventos', re: /evento|convenci[oó]n|congreso|feria|lanzamiento/i,
      ask: [['Tipo de evento', '¿Qué tipo de evento es y cuántas personas asistirán?'], ['Alcance', '¿Qué debe resolver la agencia: hotel, traslados, producción?'], ['Lugar', '¿En qué ciudad y país será?']],
      options: [['Caribe Eventos', 'Resuelve todo el alcance', 940000], ['Marea Producciones', 'Equipo propio en el destino', 870000], ['Escena', 'Producción destacada, sin hotel', 610000], ['Punto Central', 'Experiencia en convenciones de ventas', 1020000], ['Rumbo', 'Tarifas negociadas con hoteles', 795000]],
    },
    servicio: {
      label: 'Servicios', re: /.*/,
      ask: [['Alcance', '¿Qué debe incluir exactamente?'], ['Lugar', '¿Dónde se prestará el servicio o se hará la entrega?']],
      options: [['Grupo Norte', 'Cubre todo el alcance', 120000], ['Servia', 'Disponibilidad inmediata', 134000], ['Aliado', 'Menor costo, plazo más largo', 89000], ['Ágora', 'Equipo certificado', 147000], ['Práctico', 'Pago contra entrega', 111000]],
    },
  };

  // Lo que se pregunta siempre
  const ASK_ALWAYS = [
    ['Indispensable', '¿Qué no puede faltar?'],
    ['Fecha límite', '¿Para cuándo lo necesitas?'],
    ['Presupuesto', '¿Tienes un presupuesto aproximado?'],
  ];
  const PRIORITIES = ['Precio', 'Calidad', 'Entrega rápida', 'Buen soporte'];

  // Lee lo que la persona escribió para no volver a preguntarlo
  const MONTHS = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre';
  function readRequest(text) {
    const category = detect(text);
    const known = {};
    let rest = text;
    const take = (re) => { const m = rest.match(re); if (m) rest = rest.replace(m[0], ' '); return m && m[0].trim(); };
    known.Presupuesto = take(/\$\s?\d[\d.,]*\d|\$\s?\d/);
    known['Fecha límite'] = take(new RegExp(`(\\b\\d{1,2} de )?\\b(${MONTHS})\\b`, 'i'));
    take(/\b\d+\s+(d[ií]as?|semanas?|mes(es)?|años?)\b/i); // un plazo no es una cantidad
    const n = rest.match(/\b(?!20\d\d\b)\d{1,5}\b/);
    known.Cantidad = known.Usuarios = n && n[0];
    let title = text.split(/[.;\n]/)[0].replace(/^\s*(hola[,!]?\s*)?((necesit(o|amos)|quier(o|e)|queremos|me gustar[ií]a)\s+)?((comprar|contratar)\s+)?/i, '').trim();
    if (title.length > 70) title = title.slice(0, 70).replace(/\s+\S*$/, '');
    title = title ? title.charAt(0).toUpperCase() + title.slice(1) : 'Nueva solicitud';
    const fields = [...CATALOG[category].ask, ...ASK_ALWAYS].map(([key, question]) => ({ key, question, value: known[key] || '' }));
    return { text, category, title, fields, priority: '' };
  }

  const questions = (category) => [...CATALOG[category].ask, ...ASK_ALWAYS, ['Pesa más', `¿Qué pesa más al elegir: ${PRIORITIES.join(', ').toLowerCase()}?`]];
  const detect = (text) => ['crm', 'evento', 'software', 'equipos'].find(k => CATALOG[k].re.test(text)) || 'servicio';

  const clause = (id, title, before, del, ins, after, by, status) => ({ id, title, before, del, ins, after, by, status });
  const baseClauses = () => [
    clause('pago', 'Forma de pago', 'El cliente pagará cada factura dentro de los ', '45', '30', ' días siguientes a su recepción.', 'proveedor', 'abierta'),
    clause('renovacion', 'Renovación', 'El contrato se renovará por un año ', 'de forma automática', 'con aviso previo de 60 días', '.', 'empresa', 'abierta'),
  ];

  // Altas de ejemplo: una por revisar y otra que espera los documentos
  function invites() {
    const constancia = { rfc: 'EJN190412AB1', legal_name: 'EMPAQUES JACARANDA DEL NORTE', tax_regime: 'General de Ley Personas Morales', address: 'Av. Ejemplo 120, Col. Industrial, Monterrey, Nuevo León', zip: '64000', tax_status: 'ACTIVO', activity: 'Fabricación de envases de cartón', issued_on: iso(-9).slice(0, 10), sells: 'Empaques de cartón', doubtful: [] };
    const acta = { acta_name: 'EMPAQUES JACARANDA DEL NORTE, S.A. DE C.V.', incorporated_on: '2019-04-12', deed_number: '4821', notary: 'Notaría 12, Monterrey', purpose: 'Fabricar y vender empaques de cartón y plástico', legal_rep: 'Teresa Luna Prado', doubtful: [] };
    const { doubtful: a, ...fiscal } = constancia, { doubtful: b, acta_name: c, ...legal } = acta;
    return [
      { id: 'i1', token: 'ejemplo', providerId: null, contact: 'Marco Luna', email: 'marco@jacaranda.example', status: 'en_revision', note: '', at: iso(-2), submitted: iso(0), expires: iso(28),
        profile: { ...fiscal, ...legal, person_type: 'moral', contact_name: 'Marco Luna', contact_email: 'marco@jacaranda.example', contact_phone: '55 0000 0000' },
        files: { constancia: { name: 'constancia.pdf', path: '', data: constancia }, acta: { name: 'acta.pdf', path: '', data: acta } } },
      { id: 'i2', token: 'ejemplo', providerId: null, contact: 'Inés Robles', email: 'ines@robles.example', status: 'enviada', note: '', at: iso(-1), expires: iso(29), profile: {}, files: {} },
    ];
  }

  function seed() {
    const doc = (name, exp, status) => ({ name, expires: exp === null ? null : iso(exp), status: status || (exp === null ? 'falta' : 'recibido') });
    const full = (a = 300, b = 260, c = 190, d = 150) => [doc(DOCS[0], a), doc(DOCS[1], b), doc(DOCS[2], c), doc(DOCS[3], d)];
    const providers = [
      { id: 'v1', name: 'Planta Digital', category: 'Software', contact: 'Mariana Ortiz', email: 'mariana@plantadigital.example', stage: 'completo', docs: full() },
      { id: 'v2', name: 'Mantix', category: 'Mantenimiento', contact: 'Raúl Cano', email: 'raul@mantix.example', stage: 'completo', docs: [doc(DOCS[0], 210), doc(DOCS[1], 320), doc(DOCS[2], 22), doc(DOCS[3], -6)] },
      { id: 'v3', name: 'Estudio Norte', category: 'Marketing', contact: 'Paula Rivas', email: 'paula@estudionorte.example', stage: 'completo', docs: full(180, 340, 90, 75) },
      { id: 'v4', name: 'Ruta Segura', category: 'Logística', contact: 'Iván Soto', email: 'ivan@rutasegura.example', stage: 'completo', docs: [doc(DOCS[0], 240), doc(DOCS[1], null), doc(DOCS[2], 310), doc(DOCS[3], 120)] },
      { id: 'v5', name: 'Aula Viva', category: 'Capacitación', contact: 'Elena Mora', email: 'elena@aulaviva.example', stage: 'completo', docs: full(140, 200, 260, 330) },
      { id: 'v6', name: 'ClienteUno', category: 'Software', contact: 'Diego Lara', email: 'diego@clienteuno.example', stage: 'completo', docs: full(280, 300, 310, 290) },
      { id: 'v7', name: 'Limpia+', category: 'Servicios', contact: 'Carla Peña', email: 'carla@limpiamas.example', stage: 'basico', docs: [] },
    ];
    const P = (o) => Object.assign({ brief: [], options: [], providerId: null, clauses: [], log: [], monthly: false }, o);
    const processes = [
      P({ id: 1042, title: 'Software de nómina', area: 'Finanzas', by: 'Laura Gómez', category: 'software', stage: 'aprobacion', providerId: 'v1', amount: 18400, monthly: true, dates: { solicitud: iso(-12), documentos: iso(-10), aprobacion: iso(-1) }, brief: [['Necesidad', 'Nómina y vacaciones'], ['Personas', '120'], ['Países', 'México y Colombia'], ['Fecha límite', '28 de febrero']] }),
      P({ id: 1041, title: 'Mantenimiento de equipos', area: 'Operaciones', by: 'Jorge Pérez', category: 'servicio', stage: 'documentos', providerId: 'v2', amount: 9200, monthly: true, dates: { solicitud: iso(-6), documentos: iso(-3) }, brief: [['Alcance', 'Mantenimiento preventivo mensual'], ['Equipos', '34'], ['Lugar', 'Planta Norte']] }),
      P({ id: 1040, title: 'Agencia de marketing', area: 'Marketing', by: 'Andrea Mejía', category: 'servicio', stage: 'contrato', providerId: 'v3', amount: 45000, monthly: true, dates: { solicitud: iso(-24), documentos: iso(-21), aprobacion: iso(-11), contrato: iso(-5) }, clauses: baseClauses().map((c, i) => i ? c : Object.assign(c, { status: 'aceptada' })), brief: [['Alcance', 'Campañas digitales y contenido'], ['Duración', '12 meses']] }),
      P({ id: 1043, title: '10 computadores para ventas', area: 'Ventas', by: 'Carlos Ruiz', category: 'equipos', stage: 'solicitud', dates: { solicitud: iso(-1) }, brief: [['Tipo', 'Portátiles ligeros'], ['Uso', 'CRM y videollamadas'], ['Cantidad', '10'], ['Fecha límite', '15 de enero'], ['Presupuesto', 'Por confirmar']] }),
      P({ id: 1044, title: 'Agencia para evento en Cancún', area: 'Marketing', by: 'Andrea Mejía', category: 'evento', stage: 'solicitud', dates: { solicitud: iso(0) }, brief: [['Tipo de evento', 'Convención de ventas, 150 personas'], ['Alcance', 'Hotel, traslados y producción'], ['Fecha límite', 'Enero'], ['Presupuesto', '$1,000,000']] }),
      P({ id: 1039, title: 'Transporte entre sedes', area: 'Operaciones', by: 'Jorge Pérez', category: 'servicio', stage: 'documentos', providerId: 'v4', amount: 27500, monthly: true, dates: { solicitud: iso(-11), documentos: iso(-8) }, brief: [['Alcance', 'Dos rutas diarias entre sedes'], ['Lugar', 'Planta Norte y Centro']] }),
      P({ id: 1038, title: 'Capacitación en seguridad', area: 'Recursos Humanos', by: 'Sofía León', category: 'servicio', stage: 'aprobacion', providerId: 'v5', amount: 62000, dates: { solicitud: iso(-15), documentos: iso(-13), aprobacion: iso(-4) }, brief: [['Alcance', 'Curso presencial para 80 personas'], ['Fecha límite', 'Febrero']] }),
      P({ id: 1035, title: 'CRM para el equipo comercial', area: 'Ventas', by: 'Carlos Ruiz', category: 'crm', stage: 'cerrado', providerId: 'v6', amount: 16500, monthly: true, dates: { solicitud: iso(-60), documentos: iso(-57), aprobacion: iso(-49), contrato: iso(-44), cerrado: iso(-38) }, clauses: baseClauses().map(c => Object.assign(c, { status: 'aceptada' })), brief: [['Usuarios', '25'], ['Conexiones', 'Correo, WhatsApp y facturación']] }),
    ];
    processes.forEach(p => {
      const who = p.providerId && providers.find(v => v.id === p.providerId).name;
      const text = { solicitud: `${p.by} creó la solicitud con el agente`, documentos: `Compras eligió a ${who}`, aprobacion: `${who} completó sus documentos`, contrato: 'Se aprobó la compra', cerrado: 'Las dos partes acordaron la versión final' };
      p.log = Object.keys(p.dates).map(s => ({ at: p.dates[s], text: text[s] }));
    });
    return {
      view: 'compras', processes, providers, invites: invites(),
      policy: { options: 3, chooser: 'compras', rules: 'Las compras de más de $50,000 necesitan la aprobación de Finanzas.\nPide con al menos 15 días de anticipación. Los eventos, con 45 días.\nLos equipos de cómputo se compran con garantía mínima de un año.' },
      changes: [{ id: 'c1', processId: 1043, kind: 'cambio', changes: [['Cantidad', '12']], reason: 'Entran dos personas más al equipo.', by: 'Carlos Ruiz', status: 'pendiente', response: '', at: iso(0) }],
      payments: [
        { id: 'p1', name: 'Licencias de diseño', provider: 'Estudio Norte', amount: 18400, date: iso(24), status: 'pendiente' },
        { id: 'p2', name: 'Soporte técnico', provider: 'Mantix', amount: 9200, date: iso(46), status: 'pendiente' },
        { id: 'p3', name: 'CRM para el equipo comercial', provider: 'ClienteUno', amount: 198000, date: iso(71), status: 'pendiente' },
        { id: 'p4', name: 'Seguro de instalaciones', provider: 'Ruta Segura', amount: 54000, date: iso(140), status: 'pendiente' },
      ],
    };
  }

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved && saved.processes && saved.providers && saved.payments) return Object.assign({ changes: [], invites: invites() }, saved);
    } catch (e) { /* datos dañados: se empieza de nuevo */ }
    return seed();
  }
  const save = (db) => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { console.warn('No se pudo guardar:', e); } };
  const reset = () => { localStorage.removeItem(KEY); return seed(); };

  // Estado real de un documento según su vigencia
  function docState(d) {
    if (d.status !== 'recibido') return d.status; // falta | solicitado
    if (d.permanent) return 'vigente'; // el acta constitutiva no vence
    const days = (new Date(d.expires) - Date.now()) / DAY;
    return days < 0 ? 'vencido' : days < 30 ? 'por_vencer' : 'vigente';
  }
  const docOk = (d) => ['vigente', 'por_vencer'].includes(docState(d));
  const docsReady = (v) => !!v && v.docs.length > 0 && v.docs.every(docOk);

  // A quién le toca mover el proceso
  function turn(p) {
    if (p.stage === 'documentos') return 'proveedor';
    if (p.stage === 'contrato') {
      const open = p.clauses.filter(c => c.status === 'abierta');
      if (open.length && open.every(c => c.by === 'empresa')) return 'proveedor';
      return 'empresa';
    }
    return ['cerrado', 'cancelado'].includes(p.stage) ? null : 'empresa';
  }

  function moveTo(p, stage, text) {
    p.stage = stage;
    p.dates[stage] = new Date().toISOString();
    if (stage === 'contrato' && !p.clauses.length) p.clauses = baseClauses();
    p.log.push({ at: p.dates[stage], text });
  }

  // Si el proveedor ya tiene todo vigente, sus procesos no se detienen en Documentos
  function syncDocs(db, providerId) {
    const v = db.providers.find(x => x.id === providerId);
    if (!docsReady(v)) return 0;
    const list = db.processes.filter(p => p.providerId === providerId && p.stage === 'documentos');
    list.forEach(p => moveTo(p, 'aprobacion', `${v.name} tiene sus documentos completos`));
    return list.length;
  }

  function choose(db, p, i) {
    const [name, , amount, monthly] = CATALOG[p.category].options[i];
    let v = db.providers.find(x => x.name === name);
    if (!v) {
      v = { id: 'v' + Date.now(), name, category: CATALOG[p.category].label, contact: 'Por confirmar', email: '', stage: 'basico', docs: [] };
      db.providers.push(v);
    }
    requestFormal(v);
    Object.assign(p, { providerId: v.id, amount, monthly: !!monthly });
    moveTo(p, 'documentos', `Se eligió a ${name}`);
    syncDocs(db, v.id);
  }

  // Segunda etapa del alta: lo legal y fiscal se pide solo cuando la compra avanza
  function requestFormal(v) {
    if (v.stage === 'completo' && v.docs.length) return;
    v.stage = 'completo';
    // Lo que ya entregó en su alta se conserva. Una persona física no tiene acta constitutiva
    v.docs = DOCS.filter(name => !(name === DOCS[1] && v.person === 'fisica')).map(name => v.docs.find(d => d.name === name) || { name, expires: null, status: 'solicitado' });
  }

  // Compras responde a un cambio o cancelación. Mismas reglas que purchase_resolve_change
  const canChange = (p, kind) => !['cerrado', 'cancelado'].includes(p.stage) && (kind === 'cancelacion' || p.stage !== 'contrato');
  function resolveChange(db, c, accept, note) {
    const p = db.processes.find(x => x.id === c.processId);
    Object.assign(c, { status: accept ? 'aceptada' : 'rechazada', response: note || '' });
    if (accept && c.kind === 'cancelacion') return moveTo(p, 'cancelado', 'Se canceló la solicitud' + (c.reason ? `: ${c.reason}` : ''));
    if (accept) c.changes.forEach(([k, v]) => { const row = p.brief.find(b => b[0].toLowerCase() === k.toLowerCase()); if (row) row[1] = v; else p.brief.push([k, v]); });
    p.log.push({ at: new Date().toISOString(), text: accept ? `Compras aceptó el cambio. ${c.changes.map(x => x.join(': ')).join(' · ')}` : `Compras no aceptó ${c.kind === 'cambio' ? 'el cambio' : 'la cancelación'}: ${note}` });
  }

  function close(db, p) {
    moveTo(p, 'cerrado', 'Las dos partes acordaron la versión final');
    if (p.monthly) db.payments.push({ id: 'p' + Date.now(), name: p.title, provider: db.providers.find(v => v.id === p.providerId).name, amount: p.amount, date: iso(30), status: 'pendiente' });
  }

  return { KEY, DAY, STAGES, DOCS, CATALOG, PRIORITIES, questions, readRequest, load, save, reset, docState, docOk, docsReady, turn, moveTo, syncDocs, choose, requestFormal, close, canChange, resolveChange, iso };
})();
