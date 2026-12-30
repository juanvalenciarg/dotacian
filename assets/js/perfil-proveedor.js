/* Campos del perfil de un proveedor. Los comparten su página (/proveedor) y la revisión de Compras.
   Las mismas claves se validan en supabase_migration_alta_proveedores.sql */
window.PerfilProveedor = (function () {
  // [clave, etiqueta, documento de donde sale, { required, type, long }]
  const GROUPS = [
    ['Datos fiscales', [
      ['legal_name', 'Razón social', 'constancia', { required: true }], ['rfc', 'RFC', 'constancia', { required: true }],
      ['tax_regime', 'Régimen fiscal', 'constancia', { long: true }], ['address', 'Domicilio fiscal', 'constancia', { required: true, long: true }],
      ['zip', 'Código postal', 'constancia', { required: true }], ['tax_status', 'Estatus en el SAT', 'constancia', {}],
      ['activity', 'Actividad principal', 'constancia', { long: true }], ['issued_on', 'Fecha de la constancia', 'constancia', { required: true, type: 'date' }],
    ]],
    ['Datos de la empresa', [
      ['legal_rep', 'Representante legal', 'acta', {}], ['incorporated_on', 'Fecha de constitución', 'acta', { type: 'date' }],
      ['deed_number', 'Número de escritura', 'acta', {}], ['notary', 'Notario', 'acta', {}], ['purpose', 'Objeto social', 'acta', { long: true }],
    ]],
    ['Contacto', [
      ['sells', 'Qué vende', 'constancia', { required: true }], ['contact_name', 'Contacto', '', { required: true }],
      ['contact_email', 'Correo', '', { required: true, type: 'email' }], ['contact_phone', 'Teléfono', '', { type: 'tel' }],
    ]],
  ];
  const FIELDS = GROUPS.flatMap(g => g[1]);
  const isPerson = (rfc) => String(rfc || '').length === 13; // 12 caracteres: empresa; 13: persona física
  // "2026-12-01" es un día, no una hora: se lee en la hora local
  const show = (f, v) => f[3].type === 'date' && v ? new Date(v + 'T12:00:00').toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' }) : v;
  const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  // La constancia no incluye el tipo de sociedad ("S.A. de C.V."), el acta sí
  const sameName = (a, b) => { const x = plain(a), y = plain(b); return !x || !y || x.startsWith(y) || y.startsWith(x); };
  const isOld = (day) => { if (!day) return false; const d = new Date(day + 'T12:00:00'); d.setMonth(d.getMonth() + 3); return d < new Date(); };
  return { GROUPS, FIELDS, isPerson, show, sameName, isOld };
})();
