/* Sol & Travel · Recomendaciones (restaurantes y consejos) para admin.html
   Añade al final de cada reserva un bloque "Recomendaciones".
   Se guardan dentro de la propia reserva (campo "recomendaciones"), igual que
   los vuelos, hoteles, ciudades y actividades. No hay que cambiar el Apps Script. */
(function () {
  if (typeof renderDetail !== 'function' || typeof subBlock !== 'function') {
    console.warn('admin-recomendaciones.js: cárgalo DESPUÉS del script principal de admin.html');
    return;
  }

  const FIELDS = [
    {key: 'tipo', ph: 'Tipo', type: 'select', options: [
      {value: 'restaurante', label: 'Restaurante'},
      {value: 'consejo', label: 'Consejo'}
    ]},
    {key: 'titulo', ph: 'Nombre del restaurante o título del consejo'},
    {key: 'ciudad', ph: 'Ciudad'},
    {key: 'categoria', ph: 'Cocina o tema (ej. Ramen)'},
    {key: 'precio', ph: 'Precio (ej. €€)'},
    {key: 'enlace', ph: 'Enlace (Google Maps, web…)'},
    {key: 'descripcion', ph: 'Descripción: por qué lo recomiendas'}
  ];

  const line = v =>
    `<span class="opt-tag${v.tipo === 'consejo' ? ' rec' : ''}">${v.tipo === 'consejo' ? 'Consejo' : 'Restaurante'}</span>` +
    `<span class="t1">${escapeHtml(v.titulo || 'Sin título')}</span>` +
    `<span class="t2">${escapeHtml([v.ciudad, v.categoria, v.precio].filter(Boolean).join(' · '))}</span>` +
    (v.descripcion ? `<span class="t2">${escapeHtml(v.descripcion)}</span>` : '') +
    (v.enlace ? `<a href="${escapeHtml(v.enlace)}" target="_blank" rel="noopener">Abrir ↗</a>` : '');

  function addBlock() {
    const r = currentRes();
    const inner = document.querySelector('#detail .detail-inner');
    if (!r || !inner || document.getElementById('add-recomendaciones')) return;

    inner.insertAdjacentHTML('beforeend',
      subBlock('Recomendaciones', 'recomendaciones', r.recomendaciones || [], FIELDS, line));

    const form = document.getElementById('add-recomendaciones');
    form.addEventListener('submit', e => {
      e.preventDefault();
      const data = {};
      form.querySelectorAll('[data-key]').forEach(inp => { data[inp.dataset.key] = inp.value.trim(); });
      if (!data.titulo) { toast('Escribe el nombre del restaurante o el título del consejo.'); return; }
      if (!data.tipo) data.tipo = 'restaurante';
      data.id = uid();
      updateRes({recomendaciones: [...(r.recomendaciones || []), data]});
      renderDetail();
    });
    document.querySelectorAll('[data-rm="recomendaciones"]').forEach(btn => {
      btn.addEventListener('click', () => {
        updateRes({recomendaciones: (r.recomendaciones || []).filter(it => it.id !== btn.dataset.id)});
        renderDetail();
      });
    });
  }

  // Envuelve renderDetail para añadir el bloque cada vez que se pinta una reserva
  const baseRender = renderDetail;
  renderDetail = function () {
    const box = document.getElementById('detail');
    const top = box ? box.scrollTop : 0;
    baseRender.apply(this, arguments);
    addBlock();
    if (box) box.scrollTop = top;
  };

  // Si ya hay una reserva abierta cuando carga este archivo, pinta el bloque ya
  if (typeof selectedId !== 'undefined' && selectedId) renderDetail();
})();