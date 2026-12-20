(() => {
  'use strict';

  const params = new URLSearchParams(location.search);
  let slug = (params.get('v') || '').trim();
  const printHost = window.opener || (window.parent !== window ? window.parent : null);
  const printMode = params.get('print') === '1' && !!printHost;
  const config = window.SOL_PORTAL_CONFIG || {};
  const apiUrl = resolveApiUrl(config.defaultApiUrl || params.get('api') || '');
  const accessScreen = document.getElementById('accessScreen');
  const loadingScreen = document.getElementById('loadingScreen');
  const portalRoot = document.getElementById('portalRoot');
  const portalContent = document.getElementById('portalContent');
  const accessForm = document.getElementById('accessForm');
  const accessError = document.getElementById('accessError');
  const passwordInput = document.getElementById('accessPassword');
  let password = '';
  let trip = null;
  let dayMapController = null;
  let lastGeocodeAt = 0;
  let geocodeQueue = Promise.resolve();
  const imageCache = new Map();
  const activityGeocodeCache = new Map();
  const JAPAN_BOUNDS = [[30,128],[45.5,146]];

  // ---- Portada rotatoria (como en index) ----
  // Las fotos salen de Google Drive: "Sol & Travel - Recursos web" > "portada".
  const HERO_INTERVAL_MS = 3500;
  let heroTimer = null;
  let heroToken = 0;

  function japanBoundsWith(points = []) {
    return L.latLngBounds([...JAPAN_BOUNDS,...points]);
  }

  async function startHeroSlideshow() {
    const box = document.getElementById('heroSlideshow');
    if (!box) return;
    clearInterval(heroTimer);
    const token = ++heroToken;
    const resources = window.SolSiteImages ? await window.SolSiteImages.load() : null;
    const photos = (resources && resources.portada) || [];
    if (token !== heroToken || !box.isConnected || !photos.length) return;
    box.querySelectorAll('.hero-slide').forEach(slide => slide.remove());
    photos.forEach((src, i) => {
      const img = document.createElement('img');
      img.src = src;
      img.alt = `Foto de viaje por Japón ${i + 1}`;
      img.className = 'hero-slide';
      img.loading = i === 0 ? 'eager' : 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => img.remove();
      box.appendChild(img);
    });
    let current = 0;
    const first = box.querySelector('.hero-slide');
    if (first) first.classList.add('is-active');
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    heroTimer = setInterval(() => {
      const slides = box.querySelectorAll('.hero-slide');
      if (slides.length < 2) return;
      const next = (current + 1) % slides.length;
      slides[next].classList.add('is-active');
      slides[current].classList.remove('is-active');
      current = next;
    }, HERO_INTERVAL_MS);
  }

  function installBookingFilters() {
    const filters = document.querySelectorAll('[data-booking-filter]');
    filters.forEach(button=>button.addEventListener('click',()=>{
      const selected = button.dataset.bookingFilter;
      filters.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
      document.querySelectorAll('[data-booking-group]').forEach(group=>{
        group.classList.toggle('hidden',selected!=='all' && group.dataset.bookingGroup!==selected);
      });
    }));
    document.querySelectorAll('[data-booking-option-filter]').forEach(select=>select.addEventListener('change',()=>{
      const group = document.querySelector(`[data-booking-group="${select.dataset.bookingOptionFilter}"]`);
      if (!group) return;
      group.querySelectorAll('[data-booking-option-set]').forEach(option=>{
        option.classList.toggle('hidden',select.value!=='all' && option.dataset.bookingOptionSet!==select.value);
      });
    }));
  }

  function resolveApiUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.hostname !== 'script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname)) return '';
      return url.href;
    } catch (_) { return ''; }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  }

  function safeUrl(value) {
    try {
      const url = new URL(String(value || ''), location.href);
      return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch (_) { return ''; }
  }

  function transportUrl(value) {
    const raw = String(value || '').trim();
    if (!raw || (!/^https?:\/\//i.test(raw) && !/^[\w.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(raw))) return '';
    return safeUrl(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  }

  function formatDate(value, options = {day:'numeric', month:'long', year:'numeric'}) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return value || 'Por confirmar';
    const date = new Date(`${value}T12:00:00Z`);
    return new Intl.DateTimeFormat('es-ES', {...options, timeZone:'UTC'}).format(date);
  }

  function dateRange(from, to) {
    if (!from && !to) return 'Fechas por confirmar';
    if (from && to) return `${formatDate(from)} — ${formatDate(to)}`;
    return from ? `Desde ${formatDate(from)}` : `Hasta ${formatDate(to)}`;
  }

  function daysBetween(from, to) {
    if (!from || !to) return 0;
    const start = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
    return Math.min(120, Math.floor((end - start) / 86400000) + 1);
  }

  function googleMapsUrl(query) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query || 'Japan')}`;
  }

  function googleRouteUrl(cities) {
    const places = (cities || []).map(city => [city.nombre, city.pais || 'Japan'].filter(Boolean).join(', ')).filter(Boolean);
    if (!places.length) return '';
    if (places.length === 1) return googleMapsUrl(places[0]);
    const waypoints = places.slice(1, -1);
    return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(places[0]) +
      '&destination=' + encodeURIComponent(places[places.length - 1]) +
      (waypoints.length ? '&waypoints=' + encodeURIComponent(waypoints.join('|')) : '') + '&travelmode=transit';
  }

  function dateList() {
    const dates = new Set((trip.activities || []).map(item => item.fecha).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')));
    const start = trip.fechaInicio || '', end = trip.fechaFin || '';
    const count = daysBetween(start, end);
    if (count) {
      const day = new Date(`${start}T00:00:00Z`);
      for (let index = 0; index < count; index++) {
        dates.add(day.toISOString().slice(0, 10));
        day.setUTCDate(day.getUTCDate() + 1);
      }
    }
    (trip.ciudades || []).forEach(city => {
      [city.fechaLlegada, city.fechaSalida].filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')).forEach(value => dates.add(value));
    });
    return [...dates].sort();
  }

  function cityForDate(date) {
    const cities = trip.ciudades || [];
    const activities = trip.activities || [];
    const activity = activities.find(item => item.fecha === date && (item.estanciaId || item.ciudadId || item.ciudad));
    if (activity) {
      const byStayId = activity.estanciaId && cities.find(city => city.id === activity.estanciaId);
      const byCityId = activity.ciudadId && cities.find(city => city.ciudadId === activity.ciudadId);
      const byId = byStayId || byCityId;
      if (byId) return byId;
      const byName = cities.find(city => String(city.nombre || '').toLocaleLowerCase() === String(activity.ciudad || '').toLocaleLowerCase());
      if (byName) return byName;
    }
    const active = cities.filter(city => city.fechaLlegada && city.fechaLlegada <= date && (!city.fechaSalida || city.fechaSalida >= date));
    if (active.length) return active.sort((a,b) => String(b.fechaLlegada).localeCompare(String(a.fechaLlegada)))[0];
    const arrived = cities.filter(city => city.fechaLlegada && city.fechaLlegada <= date)
      .sort((a,b) => String(a.fechaLlegada).localeCompare(String(b.fechaLlegada)));
    return arrived[arrived.length - 1] || cities[0] || null;
  }

  async function imageSource(value, required = false) {
    if (!value) return '';
    let pending = imageCache.get(value);
    if (!pending) {
      pending = (async () => {
        if (/^portalasset:[A-Za-z0-9_-]+$/.test(value)) {
          const data = await request('portalImage', {slug, password, assetId:value.slice('portalasset:'.length)});
          return typeof data.image === 'string' && data.image.startsWith('data:image/') ? data.image : '';
        }
        if (String(value).startsWith('data:image/')) return value;
        return safeUrl(value);
      })();
      imageCache.set(value, pending);
    }
    try {
      const result = await pending;
      if (required && !result) throw new Error('La imagen no devolvió un archivo válido.');
      return result;
    } catch (error) {
      imageCache.delete(value);
      if (required) throw new Error('No se pudo recuperar una foto del itinerario. Comprueba las imágenes y vuelve a crear el PDF.');
      console.error('No se pudo cargar una imagen del itinerario:', error);
      return '';
    }
  }

  async function request(action, payload = {}) {
    if (!apiUrl) throw new Error('portal_not_configured');
    const response = await fetch(apiUrl, {
      method:'POST',
      headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({action, ...payload})
    });
    const body = await response.text();
    let data;
    try { data = JSON.parse(body); } catch (_) { throw new Error('portal_api_unavailable'); }
    if (!response.ok || !data.ok) throw new Error(data.error || 'portal_api_unavailable');
    return data;
  }

  function statsMarkup() {
    const nights = Math.max(0, daysBetween(trip.fechaInicio, trip.fechaFin) - 1);
    const stats = [
      [formatDate(trip.fechaInicio, {day:'numeric', month:'short'}), 'Salida'],
      [formatDate(trip.fechaFin, {day:'numeric', month:'short'}), 'Regreso'],
      [String(nights || '—'), nights === 1 ? 'noche' : 'noches'],
      [String((trip.ciudades || []).length), (trip.ciudades || []).length === 1 ? 'ciudad' : 'ciudades']
    ];
    return stats.map(([value, label]) => `<span class="hero-stat"><strong>${escapeHtml(value)}</strong> ${escapeHtml(label)}</span>`).join('');
  }

  function routeMarkup() {
    return (trip.ciudades || []).map((city, index) => `<span><strong>${escapeHtml(city.nombre)}</strong><small class="route-days">${escapeHtml(dateRange(city.fechaLlegada, city.fechaSalida))}</small></span>`).join('');
  }

  function renderCityStops() {
    return (trip.ciudades || []).map((city, index) => `<article class="city-stop">
      <span class="stop-index">${index + 1}</span><div><h4>${escapeHtml(city.nombre)}</h4>
      <p>${escapeHtml([city.region, city.pais].filter(Boolean).join(' · '))}</p>
      <p>${escapeHtml(dateRange(city.fechaLlegada, city.fechaSalida))}${city.notasViaje ? ` · ${escapeHtml(city.notasViaje)}` : ''}</p>
      ${city.lugarEmblematico ? `<a href="${escapeHtml(safeUrl(city.enlace) || googleMapsUrl(city.nombre))}" target="_blank" rel="noopener">${escapeHtml(city.lugarEmblematico)} ↗</a>` : ''}</div>
    </article>`).join('') || '<p class="map-fallback">Todavía no hay ciudades incluidas en esta ruta.</p>';
  }

  // ---- Transportes ----
  const LEG_KINDS = ['shinkansen','tren','vuelo','autobus','ferry','coche'];

  function transportIcon(kind) {
    const symbols = {
      shinkansen: '<path d="M2 16.5h1.8c1-5.5 4-9.1 9.3-10.1l5.8-1.1c1-.2 1.9.6 1.9 1.6v8.2h1v2H2v-.6Z"/><path d="m8 10.3 1.2-2.1M12 8.8h3m-7.7 5.1h11.5"/><circle cx="6" cy="19" r="1.3"/><circle cx="16" cy="19" r="1.3"/>',
      tren: '<rect x="5" y="3" width="14" height="16" rx="4"/><path d="M8 7h8v5H8zM7 15h10M8 22l2-3m6 3-2-3M5 18h14"/>',
      vuelo: '<path d="m2.8 13.2 7.3-1.8 2.2-8c.3-1.1 1.8-1.1 2.1 0l1.2 7.1 5.8 1.8c1.1.4 1.1 1.9 0 2.3l-5.8 1.7-1.2 5.1c-.3 1.1-1.8 1.1-2.1 0l-2.2-5.9-7.3-1.1c-1.2-.2-1.2-1.9 0-2.2Z"/>',
      autobus: '<rect x="4" y="3" width="16" height="17" rx="3"/><path d="M7 6h10v7H7zM7 16h.01M17 16h.01M8 20v2m8-2v2M4 14h16"/>',
      ferry: '<path d="M3 13h18l-2.2 6H5.2L3 13Z"/><path d="m7 13 1.5-7h7L17 13M10 6V3h4v3M2 21c1.3-.9 2.7-.9 4 0s2.7.9 4 0 2.7-.9 4 0 2.7.9 4 0 2.7-.9 4 0"/>',
      coche: '<path d="m4 14 1.8-5.2A3 3 0 0 1 8.6 7h6.8a3 3 0 0 1 2.8 1.8L20 14v5H4v-5Z"/><path d="M5 14h14M7 19v2m10-2v2M7 11h10"/><circle cx="7.5" cy="16.5" r="1"/><circle cx="16.5" cy="16.5" r="1"/>',
      otro: '<path d="M4 12h15m-6-6 6 6-6 6"/>'
    };
    return `<svg class="transport-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[kind] || symbols.otro}</svg>`;
  }

  function installTravelVisualStyles() {
    if (document.getElementById('sol-travel-visual-upgrades')) return;
    const style = document.createElement('style');
    style.id = 'sol-travel-visual-upgrades';
    style.textContent = `
      .day-tabs{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:10px 4px 16px;overflow:visible}
      .day-tab{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;min-width:82px;min-height:72px;padding:12px 16px;border:1.5px solid rgba(112,75,48,.22);border-radius:16px;background:rgba(255,255,255,.72);color:inherit;cursor:pointer;font:inherit;box-shadow:0 3px 12px rgba(55,35,20,.055);transform:scale(1);transform-origin:center;transition:transform .2s ease,border-color .2s ease,background .2s ease,box-shadow .2s ease,color .2s ease}
      .day-tab strong{font-size:.9rem;font-weight:700}
      .day-tab span{font-size:.78rem;opacity:.78}
      .day-tab:not(.active){border-color:#c9ad91;background:#ead8c4;color:#513925}
      .day-tab:hover{z-index:2;transform:scale(1.07);border-color:#c1481d;box-shadow:0 8px 22px rgba(193,72,29,.16);background:#fffaf4}
      .day-tab.active{z-index:1;transform:scale(1.10);border:2px solid #c1481d;background:linear-gradient(145deg,#c1481d,#963713);color:#fff;box-shadow:0 8px 22px rgba(151,55,19,.25)}
      .day-tab.active span{opacity:.92}
      .day-tab.active:hover{transform:scale(1.14);border-color:#7a2a10}
      .day-tab:focus-visible{outline:3px solid rgba(193,72,29,.3);outline-offset:3px}
      .activity-card{cursor:pointer}
      .activity-card:focus-visible,.activity-card.is-map-active{outline:3px solid rgba(193,72,29,.3);outline-offset:2px}
      .booking-filters{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0}
      .booking-filter{border:1px solid #c9ad91;border-radius:999px;background:#ead8c4;color:#513925;padding:9px 14px;font:600 11px var(--sans)}
      .booking-filter[aria-pressed="true"]{border-color:var(--rust-dark);background:var(--rust-dark);color:#fff}
      .booking-group{margin-top:22px}
      .booking-group h3{margin:0 0 12px;font:600 20px var(--serif)}
      .booking-option-select{display:flex;align-items:center;gap:8px;margin:0 0 12px;color:var(--muted);font-size:11px;font-weight:600}
      .booking-option-select select{max-width:100%;border:1px solid #c9ad91;border-radius:9px;background:var(--card);color:var(--ink);padding:8px 10px;font:inherit}
      .booking-option-list{display:grid;gap:16px}
      .booking-option-set>h4{display:inline-block;margin:0 0 10px;padding:5px 10px;border-radius:6px;background:var(--rust-dark);color:#fff;font:700 16px var(--serif)}
      .booking-option-set .booking-grid{margin-top:0}
      body.print-mode .hero-content{max-width:none;margin:16px;padding:20px;border:1px solid rgba(245,233,218,.28);border-radius:16px;background:linear-gradient(125deg,rgba(242,166,90,.42),rgba(251,243,231,.12) 42%,rgba(193,72,29,.24) 68%,rgba(35,26,19,.72));box-shadow:0 12px 30px rgba(0,0,0,.18);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
      .booking-option-label{display:inline-flex;align-items:center;margin-left:8px;padding:4px 8px;border:1px solid #c9ad91;border-radius:999px;background:#ead8c4;color:#3d2b1f;font:700 9px var(--sans);letter-spacing:.03em;white-space:nowrap}
      .dnd-title-row{display:flex;align-items:center;justify-content:center;gap:8px;margin:5px 0 3px}
      .dnd-title-row h4{margin:0}
      .map-pin.map-pin-compact{width:20px;height:20px;border-width:2px;font-size:8px}
      .map-pin.map-pin-multi{width:auto;min-width:38px;height:28px;padding:0 6px;border-radius:14px;font-size:10px;white-space:nowrap}
      .map-pin.map-pin-compact.map-pin-multi{min-width:30px;height:24px;padding:0 4px;font-size:8px}
      .leaflet-tile{filter:brightness(.7) saturate(1.3) contrast(1.1)!important}
      body.print-mode .leaflet-control-zoom{display:none!important}
      body.print-mode .leaflet-tile{opacity:1!important;transition:none!important}
      body.print-mode .route-map,body.print-mode .day-map{background:#1B140F!important}
      #ruta .section-copy,.panel-heading p{color:#49382b}
      .map-popup-copy{color:#2a1b14}
      .map-popup h4{color:#24180f;font-weight:700}
      .map-popup p{color:#49382b}
      .map-popup .popup-landmark{color:#752d17}
      .map-popup .popup-dates{color:#2a1b14}
      .map-popup-links a{color:#752d17}
      .transport-card .transport-info{display:block;margin-bottom:12px}
      .transport-info-copy{min-width:0}
      .transport-info-copy h4{margin:0}
      .transport-mode-caption{display:inline-block;margin-top:3px;font-size:.7rem;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--transport-color,#a94221)}
      .transport-link-text{color:var(--muted);font-size:10px;font-weight:600;text-align:right}
      .transport-card{background:#2d241d;border-color:#55483e;color:#fff}
      .transport-card h4,.transport-card .transport-route,.transport-card .transport-date,.transport-card .transport-mode-caption,.transport-card .transport-link-text,.transport-card .link-button.outline{color:#fff}
      .transport-card .transport-track{color:#fff}
      .transport-card h4,.transport-card .transport-mode-caption,.transport-card .transport-track{color:var(--transport-color,#c1481d)}
      .transport-card .link-button.outline{border-color:#fff}
      .transport-card .link-button.outline:hover{background:#47352a;color:#fff}
      @media print{
        .booking-filters,.booking-option-select,.booking-option-set>h4{display:none!important}
        .booking-option-set{display:block!important}
        .booking-option-list{gap:12px}
        .booking-option-set{padding:12px;border:1px solid rgba(245,233,218,.2);border-radius:14px;break-inside:avoid;page-break-inside:avoid}
        .booking-option-set[data-option-tone="0"]{background:rgba(193,72,29,.18)!important;border-color:rgba(242,136,76,.4)}
        .booking-option-set[data-option-tone="1"]{background:rgba(82,107,154,.2)!important;border-color:rgba(130,157,204,.42)}
        .booking-option-set[data-option-tone="2"]{background:rgba(87,118,95,.2)!important;border-color:rgba(142,177,150,.4)}
        .booking-option-set[data-option-tone="3"]{background:rgba(181,118,42,.2)!important;border-color:rgba(224,174,92,.42)}
        .booking-option-set>h4{display:inline-flex!important;margin:0 0 10px!important;border:1px solid rgba(245,233,218,.24);background:rgba(245,233,218,.12)!important;color:#F5E9DA!important}
        .transport-card{background:#E8D8C4!important;color:#2A1B14!important}
        .transport-card h4,.transport-card .transport-route,.transport-card .transport-date,.transport-card .transport-mode-caption,.transport-card .transport-link-text{color:#2A1B14!important}
        #ruta .section-copy,.panel-heading p{color:#D2BCA4!important}
        .panel,.activity-card{background:#231A13!important;color:#F5E9DA!important}
        .activity-copy,.activity-meta,.activity-note,.day-map-note{color:#D2BCA4!important}
        .activity-note{background:#2B1D21!important}
        .dnd-foot{color:#231A13!important}
        .empty-day{background:#231A13!important;color:#D2BCA4!important;border-color:rgba(245,233,218,.25)!important}
      }
      .veh-shinkansen{--transport-color:#c1481d;--transport-tint:#fae6dc}
      .veh-tren{--transport-color:#376b9b;--transport-tint:#e5eff9}
      .veh-vuelo{--transport-color:#526b9a;--transport-tint:#e8edf8}
      .veh-autobus{--transport-color:#a66a1e;--transport-tint:#f8eedc}
      .veh-ferry{--transport-color:#287c83;--transport-tint:#e2f2f0}
      .veh-coche{--transport-color:#62704a;--transport-tint:#edf0e3}
      .veh-otro{--transport-color:#786b61;--transport-tint:#eee9e4}
      .transport-track{color:#c1481d}
      .transport-track .transport-glyph{display:block;flex:0 0 22px;width:22px;height:22px;color:inherit}
      @media(max-width:600px){
        .day-tabs{gap:9px}
        .day-tab{min-width:70px;min-height:66px;padding:10px 12px}
        .day-tab.active{transform:scale(1.05)}
        .day-tab:hover{transform:scale(1.04)}
      }
      @media(prefers-reduced-motion:reduce){.day-tab{transition:none}}
    `;
    document.head.appendChild(style);
  }

  function renderLegs() {
    const labels = {shinkansen:'Shinkansen',vuelo:'Vuelo',tren:'Tren',autobus:'Autobús',ferry:'Ferry',coche:'Coche',otro:'Traslado'};
    return (trip.tramos || []).map(leg => {
      const kind = LEG_KINDS.includes(leg.tipo) ? leg.tipo : 'otro';
      const link = transportUrl(leg.enlace);
      const duration = String(leg.duracion || '').trim();
      const durationLabel = /^\d+(?:[.,]\d+)?$/.test(duration) ? `${duration} h` : duration;
      return `<div class="veh veh-${kind}"><article class="transport-card">
        <div class="transport-info">
          <div class="transport-info-copy">
            <h4>${escapeHtml(labels[leg.tipo] || leg.tipo || 'Traslado')}</h4>
            ${leg.servicio ? `<span class="transport-mode-caption">${escapeHtml(leg.servicio)}</span>` : ''}
          </div>
        </div>
        <div class="transport-route"><strong>${escapeHtml(leg.origen || 'Origen')}</strong><span class="transport-track" aria-hidden="true"><i></i>${transportIcon(kind)}<i></i></span><strong>${escapeHtml(leg.destino || 'Destino')}</strong></div>
        <div class="transport-date">${escapeHtml([leg.fecha && formatDate(leg.fecha),durationLabel,leg.notasViaje].filter(Boolean).join(' · ') || 'Horario por confirmar')}</div>
        ${link ? `<a class="link-button outline" href="${escapeHtml(link)}" target="_blank" rel="noopener">Abrir enlace del transporte ↗</a>` : leg.enlace && !leg.servicio ? `<span class="transport-link-text">${escapeHtml(leg.enlace)}</span>` : ''}
      </article></div>`;
    }).join('') || '<div class="empty-day">Los trayectos entre ciudades están pendientes de confirmar.</div>';
  }

  function bookingOptionGroups(items) {
    const groups = [];
    const byName = new Map();
    (items || []).forEach((item,index)=>{
      const name = String(item.grupo || '').trim();
      const key = name
        ? name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
        : `single-${index}`;
      let group = byName.get(key);
      if (!group) {
        group = {id:`option-${groups.length+1}`,name,items:[]};
        byName.set(key,group);
        groups.push(group);
      }
      group.items.push(item);
    });
    return groups.map((group,index)=>{
      const explicitNumber = /^opci[oó]n\s*(\d+)$/i.exec(group.name) || /^(\d+)$/.exec(group.name);
      const label = explicitNumber
        ? `Opción ${explicitNumber[1]}`
        : `Opción ${index+1}${group.name ? ` · ${group.name}` : ''}`;
      return {...group,label};
    });
  }

  function bookingOptionFilter(options, group, label) {
    return `<label class="booking-option-select">${label}
      <select data-booking-option-filter="${group}" aria-label="Elegir opción de ${label.replace(/^Mostrar\s+/i,'').toLowerCase()}">
        <option value="all">Todas las opciones</option>${options.map((option,index)=>`<option value="${option.id}" ${index===0?'selected':''}>${escapeHtml(option.label)}</option>`).join('')}
      </select>
    </label>`;
  }

  function renderFlights(options) {
    return options.map((option,index)=>`<div class="booking-option-set${index?' hidden':''}" data-booking-option-set="${option.id}" data-option-tone="${index%4}">
      <h4>${escapeHtml(option.label)}</h4><div class="booking-grid">${option.items.map(flight => `<article class="flight-ticket">
      <div class="flight-ticket-main">
        <div class="ticket-brand"><span class="ticket-brand-mark"><img src="img/logo-sol-travel.png" alt=""></span><div><strong>Sol & Travel</strong><small>TARJETA DE VUELO</small></div><span class="ticket-flight-number">${escapeHtml(flight.numero || 'VUELO')}</span>${printMode ? `<span class="booking-option-label">${escapeHtml(option.label)}${flight.recomendada==='si'?' ★':''}</span>` : ''}</div>
        <div class="ticket-route">
          <div class="ticket-place"><span>ORIGEN</span><strong>${escapeHtml(flight.origen || 'Por confirmar')}</strong><small>${escapeHtml(flight.horaSalida || 'Hora pendiente')}</small></div>
          <div class="ticket-track" aria-hidden="true"><i></i><span>✈</span><i></i></div>
          <div class="ticket-place destination"><span>DESTINO</span><strong>${escapeHtml(flight.destino || 'Por confirmar')}</strong><small>${escapeHtml(flight.horaLlegada || 'Hora pendiente')}</small></div>
        </div>
        <div class="ticket-details">
          <div><span>FECHA</span><strong>${escapeHtml(flight.fecha ? formatDate(flight.fecha) : 'Por confirmar')}</strong></div>
          <div><span>AEROLÍNEA</span><strong>${escapeHtml(flight.aerolinea || 'Por confirmar')}</strong></div>
          ${flight.terminal ? `<div><span>TERMINAL</span><strong>${escapeHtml(flight.terminal)}</strong></div>` : ''}
          ${flight.equipaje ? `<div><span>EQUIPAJE</span><strong>${escapeHtml(flight.equipaje)}</strong></div>` : ''}
        </div>
      </div>
      <aside class="ticket-stub"><span class="ticket-stub-kicker">PASE DE VIAJE</span><span class="ticket-stub-label">PASAJERO</span><strong class="ticket-passenger">${escapeHtml(trip.cliente || 'Viajero')}</strong>
        <span class="ticket-stub-label">LOCALIZADOR</span><strong class="ticket-record">${escapeHtml(flight.codigoReserva || flight.localizador || 'Pendiente')}</strong>
        <div class="ticket-barcode" aria-hidden="true"></div>
        ${safeUrl(flight.enlace) ? `<a class="ticket-link" href="${escapeHtml(safeUrl(flight.enlace))}" target="_blank" rel="noopener">Abrir enlace ↗</a>` : '<small class="ticket-link-pending">Enlace del billete pendiente</small>'}
      </aside>
    </article>`).join('')}</div></div>`).join('');
  }

  // ---- Hoteles: cartel de "No molestar" ----
  function renderHotels(options) {
    return options.map((option,index)=>`<div class="booking-option-set${index?' hidden':''}" data-booking-option-set="${option.id}" data-option-tone="${index%4}">
      <h4>${escapeHtml(option.label)}</h4><div class="booking-grid">${option.items.map(hotel => `<article class="dnd-sign">
        <div class="dnd-head"><img class="dnd-moon" src="img/logo-sol-travel.png" alt="" aria-hidden="true"><strong>NO MOLESTAR</strong><em>Do not disturb</em></div>
        <div class="dnd-city">${escapeHtml(hotel.ciudad || 'Japón')}</div>
        <div class="dnd-title-row">${printMode ? `<span class="booking-option-label">${escapeHtml(option.label)}${hotel.recomendada==='si'?' ★':''}</span>` : ''}<h4>${escapeHtml(hotel.nombre || 'Alojamiento')}</h4></div>
        ${hotel.direccion ? `<p class="hotel-address">${escapeHtml(hotel.direccion)}</p>` : ''}
        <div class="dnd-dates">
          <div><span>Check-in</span><strong>${escapeHtml(hotel.checkin ? formatDate(hotel.checkin) : 'Por confirmar')}</strong></div>
          <div><span>Check-out</span><strong>${escapeHtml(hotel.checkout ? formatDate(hotel.checkout) : 'Por confirmar')}</strong></div>
        </div>
        <div class="dnd-meta">
          ${hotel.habitacion ? `<span>Habitación<strong>${escapeHtml(hotel.habitacion)}</strong></span>` : ''}
          ${hotel.codigoReserva || hotel.confirmacion ? `<span>Confirmación<strong>${escapeHtml(hotel.codigoReserva || hotel.confirmacion)}</strong></span>` : ''}
          ${hotel.telefono ? `<span>Teléfono<strong>${escapeHtml(hotel.telefono)}</strong></span>` : ''}
        </div>
        ${safeUrl(hotel.enlace) ? `<a class="hotel-tag-link" href="${escapeHtml(safeUrl(hotel.enlace))}" target="_blank" rel="noopener">Ver alojamiento ↗</a>` : ''}
        <div class="dnd-foot">Por favor, disfruten su estancia</div>
      </article>`).join('')}</div></div>`).join('');
  }

  // ---- Recomendaciones: restaurantes y consejos ----
  function renderRecCard(rec) {
    const isTip = rec.tipo === 'consejo';
    const title = rec.titulo || rec.nombre || '';
    const explicit = safeUrl(rec.enlace);
    const link = explicit || (isTip ? '' : googleMapsUrl([title, rec.ciudad].filter(Boolean).join(', ')));
    const tags = [rec.categoria, rec.precio].filter(Boolean);
    return `<article class="rec-card ${isTip ? 'rec-tip' : 'rec-food'}" data-rec-kind="${isTip ? 'consejo' : 'restaurante'}">
      <div class="rec-top"><span class="rec-icon" aria-hidden="true">${isTip ? 'Consejo' : 'Restaurante'}</span>
        <div><span class="rec-kind">${isTip ? 'Consejo' : 'Restaurante'}</span>${rec.ciudad ? `<span class="rec-place">${escapeHtml(rec.ciudad)}</span>` : ''}</div></div>
      <h4>${escapeHtml(title)}</h4>
      ${tags.length ? `<div class="rec-meta">${tags.map(tag => `<span class="rec-tag">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
      ${rec.descripcion ? `<p>${escapeHtml(rec.descripcion)}</p>` : ''}
      ${link ? `<a class="rec-link" href="${escapeHtml(link)}" target="_blank" rel="noopener">${explicit ? 'Más información' : 'Ver en Google Maps'} ↗</a>` : ''}
    </article>`;
  }

  function renderRecommendations(recs) {
    if (!recs.length) return '';
    const foods = recs.filter(rec => rec.tipo !== 'consejo').length;
    const tips = recs.length - foods;
    const filters = foods && tips ? `<div class="rec-filters" role="group" aria-label="Filtrar recomendaciones">
        <button type="button" class="rec-chip active" data-rec-filter="todo">Todo · ${recs.length}</button>
        <button type="button" class="rec-chip" data-rec-filter="restaurante">Restaurantes · ${foods}</button>
        <button type="button" class="rec-chip" data-rec-filter="consejo">Consejos · ${tips}</button></div>` : '';
    return `<section id="recomendaciones" class="shell rec-section"><span class="section-kicker">Nuestras recomendaciones</span><h2 class="section-title">Para comer bien y viajar mejor</h2><p class="section-copy">Restaurantes que no te puedes perder y consejos prácticos para sacarle el máximo partido a tu viaje.</p>
      ${filters}<div class="rec-grid" id="recGrid">${recs.map(renderRecCard).join('')}</div></section>`;
  }

  function installRecFilters() {
    const chips = document.querySelectorAll('[data-rec-filter]');
    chips.forEach(chip => chip.addEventListener('click', () => {
      chips.forEach(other => other.classList.toggle('active', other === chip));
      const wanted = chip.dataset.recFilter;
      document.querySelectorAll('#recGrid .rec-card').forEach(card =>
        card.classList.toggle('hidden', wanted !== 'todo' && card.dataset.recKind !== wanted));
    }));
  }

  function activityImageMarkup() {
    return '<div class="activity-image" aria-label="Imagen de la actividad"></div>';
  }

  function isGoogleMapsUrl(value) {
    try {
      if (!/^https?:\/\//i.test(String(value || '').trim())) return false;
      const url = new URL(String(value || ''));
      const host = url.hostname.toLowerCase();
      if (host === 'maps.app.goo.gl' || host === 'goo.gl') return true;
      return /(^|\.)google\.[a-z.]+$/.test(host) &&
        (/\/maps(?:\/|$)/i.test(url.pathname) || ['q','query','ll','destination'].some(key=>url.searchParams.has(key)));
    } catch (_) { return false; }
  }

  function activityGoogleMapsLink(activity) {
    return [activity.googleMapsUrl,activity.mapsUrl,activity.enlace,activity.lugar]
      .find(value=>isGoogleMapsUrl(value) && safeUrl(value)) || '';
  }

  function coordinatesFromGoogleMapsUrl(value) {
    if (!isGoogleMapsUrl(value)) return null;
    const url = new URL(value);
    for (const key of ['q','query','ll','center','destination']) {
      const match = String(url.searchParams.get(key) || '').match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (match) return validPoint(match[1],match[2]);
    }
    let decoded = String(value).replace(/\+/g,' ');
    try { decoded = decodeURIComponent(decoded); } catch (_) {}
    const placePatterns = [
      {pattern:/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/i,swap:false},
      {pattern:/!2d(-?\d+(?:\.\d+)?)!3d(-?\d+(?:\.\d+)?)/i,swap:true},
      {pattern:/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,swap:false}
    ];
    for (const {pattern,swap} of placePatterns) {
      const match = decoded.match(pattern);
      if (!match) continue;
      const point = swap ? validPoint(match[2],match[1]) : validPoint(match[1],match[2]);
      if (point) return point;
    }
    return null;
  }

  function googleMapsSearchText(value) {
    if (!isGoogleMapsUrl(value)) return '';
    const url = new URL(value);
    for (const key of ['q','query','destination']) {
      const query = url.searchParams.get(key);
      if (query && !coordinatesFromGoogleMapsUrl(`https://www.google.com/maps/search/?q=${encodeURIComponent(query)}`)) return query;
    }
    const place = url.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/i);
    if (!place) return '';
    try { return decodeURIComponent(place[1].replace(/\+/g,' ')); }
    catch (_) { return place[1].replace(/\+/g,' '); }
  }

  // Si el enlace de Maps no da coordenadas (enlace corto, etc.), se usan latitud/longitud guardadas.
  function activityCoordinates(activity) {
    const mapLink = activityGoogleMapsLink(activity);
    return (mapLink && coordinatesFromGoogleMapsUrl(mapLink)) ||
      validPoint(activity.latitud,activity.longitud);
  }

  function activityMapsUrl(activity) {
    const mapLink = activityGoogleMapsLink(activity);
    const direct = mapLink ? safeUrl(mapLink) : '';
    const query = [activity.lugar, activity.nombre, activity.ciudad, activity.pais || 'Japan']
      .filter(value => value && !/^https?:\/\//i.test(String(value).trim())).join(', ');
    return direct || googleMapsUrl(query);
  }

  function activityPlaceLabel(activity) {
    return /^https?:\/\//i.test(String(activity.lugar || '').trim()) ? '' : activity.lugar;
  }

  async function renderActivityCard(activity, index) {
    const image = await imageSource(activity.imagen,printMode);
    const maps = activityMapsUrl(activity);
    const place = activityPlaceLabel(activity);
    return `<article class="activity-card" data-activity-card="${index}" tabindex="0" role="button" aria-label="Mostrar ${escapeHtml(activity.nombre || 'actividad')} en el mapa">
      ${image ? `<img class="activity-image" src="${escapeHtml(image)}" alt="${escapeHtml(activity.nombre || 'Actividad')}">` : activityImageMarkup()}
      <div><span class="activity-index">Plan del día · ${String(index + 1).padStart(2, '0')}</span>
      <h4>${escapeHtml(activity.nombre || 'Actividad')}</h4>
      ${activity.precio ? `<div class="activity-price">Precio orientativo · ${escapeHtml(activity.precio)}</div>` : ''}
      <div class="activity-meta">${activity.hora ? `<span>◷ ${escapeHtml(activity.hora)}</span>` : ''}${place ? `<span>⌖ ${escapeHtml(place)}</span>` : ''}${activity.zona ? `<span>${escapeHtml(activity.zona)}</span>` : ''}</div>
      ${activity.descripcion ? `<p class="activity-copy">${escapeHtml(activity.descripcion)}</p>` : ''}
      ${activity.notasViaje ? `<div class="activity-note">${escapeHtml(activity.notasViaje)}</div>` : ''}
      <div class="activity-links"><a href="${escapeHtml(maps)}" target="_blank" rel="noopener">Abrir ubicación en Google Maps ↗</a></div></div>
    </article>`;
  }

  async function geocodeActivity(activity) {
    const linkQuery = googleMapsSearchText(activityGoogleMapsLink(activity));
    const query = (linkQuery
      ? [linkQuery,activity.ciudad,activity.pais || 'Japan']
      : [activity.lugar,activity.nombre,activity.ciudad,activity.pais || 'Japan'])
      .filter(value => value && !/^https?:\/\//i.test(String(value).trim())).join(', ');
    if (!query) return null;
    if (activityGeocodeCache.has(query)) return activityGeocodeCache.get(query);
    const pending = geocodeQueue.then(async()=>{
      const wait = lastGeocodeAt ? Math.max(0,1000-(Date.now()-lastGeocodeAt)) : 0;
      if (wait) await new Promise(resolve=>setTimeout(resolve,wait));
      lastGeocodeAt = Date.now();
      const url = new URL('https://nominatim.openstreetmap.org/search');
      url.searchParams.set('format','jsonv2');
      url.searchParams.set('limit','1');
      url.searchParams.set('q',query);
      url.searchParams.set('countrycodes','jp');
      const response = await fetch(url.href,{headers:{'Accept-Language':'es'}});
      if (!response.ok) throw new Error('No se pudo localizar la actividad en el mapa.');
      const results = await response.json();
      return Array.isArray(results) && results.length ? validPoint(results[0].lat,results[0].lon) : null;
    });
    geocodeQueue = pending.then(()=>undefined,()=>undefined);
    activityGeocodeCache.set(query,pending);
    try {
      const point = await pending;
      activityGeocodeCache.set(query,point);
      return point;
    } catch (error) {
      activityGeocodeCache.delete(query);
      throw error;
    }
  }

  function approximateActivityPoint(point,index) {
    const angle = index * 2.399963229728653;
    const radius = 0.0012 + Math.floor(index / 8) * 0.00035;
    return [point[0] + Math.sin(angle)*radius,point[1] + Math.cos(angle)*radius];
  }

  async function focusActivity(index, card) {
    const controller = dayMapController;
    if (!controller) return;
    const activity = controller.items[index];
    const record = controller.markers[index];
    if (!activity || !record) return;
    let point = activityCoordinates(activity);
    if (!point) {
      try { point = await geocodeActivity(activity); }
      catch (error) {
        if (dayMapController !== controller) return;
        controller.note.textContent = `${error.message} Se muestra la ubicación aproximada de la ciudad.`;
      }
    }
    if (dayMapController !== controller) return;
    if (!point) {
      point = record.marker.getLatLng();
      controller.note.textContent = activityPlaceLabel(activity)
        ? 'No se encontró la dirección exacta; se muestra la ubicación aproximada de la ciudad.'
        : 'Esta actividad no tiene una dirección exacta; se muestra la ubicación aproximada de la ciudad.';
    } else {
      controller.note.textContent = '';
      record.marker.setLatLng(point);
    }
    controller.map.setView(point,Math.max(15,controller.savedZoom),{animate:true});
    record.marker.openPopup();
    controller.container.scrollIntoView({behavior:'smooth',block:'center'});
    controller.pane.querySelectorAll('.activity-card.is-map-active').forEach(item=>item.classList.remove('is-map-active'));
    card.classList.add('is-map-active');
  }

  function validPoint(lat, lon) {
    if (lat === '' || lat == null || lon === '' || lon == null) return null;
    const y = Number(lat), x = Number(lon);
    return Number.isFinite(y) && Number.isFinite(x) && y >= -90 && y <= 90 && x >= -180 && x <= 180 ? [y, x] : null;
  }

  // Capa de tiles. En impresión NO se añade al mapa: los tiles se hornean en un canvas (bakeMapTiles).
  // Solo si el horneado falla se añade con attach() como plan B.
  function mapTiles(map) {
    const tilesUrl = config.tilesUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const attribution = config.tilesAttribution || '&copy; OpenStreetMap contributors';
    const layer = L.tileLayer(tilesUrl, {maxZoom:19, opacity:1, attribution, updateWhenIdle:false, keepBuffer:2});
    const attach = () => { if (!map.hasLayer(layer)) layer.addTo(map); };
    // Resuelve cuando Leaflet termina de cargar (evento 'load') o a los 8 s como máximo.
    const idle = () => new Promise(resolve => {
      const timer = setTimeout(done, 8000);
      function done() { clearTimeout(timer); layer.off('load', done); resolve(); }
      requestAnimationFrame(() => {
        const box = layer.getContainer && layer.getContainer();
        const loading = box ? box.querySelectorAll('.leaflet-tile:not(.leaflet-tile-loaded)').length : 0;
        if (!box || !loading) done(); else layer.on('load', done);
      });
    });
    if (!printMode) attach();
    return {layer,idle,attach};
  }

  async function waitForMapTiles(entry) {
    if (!entry?.tiles) return;
    await entry.tiles.idle();
  }

  // Impresión: en vez de fiarnos de la capa de tiles de Leaflet (que Chrome recorta al imprimir),
  // se descargan los tiles que cubren TODO el contenedor, se dibujan en un canvas y se usan como
  // imagen de fondo del mapa. Los pines y líneas siguen siendo de Leaflet, encima.
  function loadTileImage(src) {
    return new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = setTimeout(() => resolve(null), 8000);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = src;
    });
  }

  async function fetchTileImage(url) {
    // Si el navegador tiene el tile en caché sin cabeceras CORS, se reintenta con otra URL.
    return (await loadTileImage(url)) || (await loadTileImage(url + (url.includes('?') ? '&' : '?') + 'cors=1'));
  }

  async function bakeMapTiles(entry) {
    const map = entry?.map;
    if (!map) return false;
    try {
      const size = map.getSize();
      if (!size.x || !size.y) return false;
      const zoom = map.getZoom();
      const tz = Math.max(0, Math.min(19, Math.round(zoom)));
      const scale = map.getZoomScale(zoom, tz);
      const half = size.divideBy(2 * scale);
      const centerPx = map.project(map.getCenter(), tz);
      const min = centerPx.subtract(half), max = centerPx.add(half);
      const x0 = Math.floor(min.x / 256), x1 = Math.floor(max.x / 256);
      const y0 = Math.floor(min.y / 256), y1 = Math.floor(max.y / 256);
      const n = Math.pow(2, tz);
      const tilesUrl = config.tilesUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
      const jobs = [];
      for (let y = y0; y <= y1; y++) {
        if (y < 0 || y >= n) continue;
        for (let x = x0; x <= x1; x++) {
          const wx = ((x % n) + n) % n;
          const url = L.Util.template(tilesUrl, {s:'abc'.charAt((wx + y) % 3), x:wx, y, z:tz, r:''});
          jobs.push(fetchTileImage(url).then(img => ({img,x,y})));
        }
      }
      const tiles = await Promise.all(jobs);
      const loaded = tiles.filter(tile => tile.img);
      if (!jobs.length || loaded.length < jobs.length * 0.6) return false;
      const dpr = 2;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(size.x * dpr);
      canvas.height = Math.round(size.y * dpr);
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#1B140F';
      ctx.fillRect(0, 0, size.x, size.y);
      ctx.filter = 'brightness(.7) saturate(1.3) contrast(1.1)';
      const tileSize = 256 * scale;
      loaded.forEach(({img,x,y}) => {
        ctx.drawImage(img, (x * 256 - min.x) * scale, (y * 256 - min.y) * scale, tileSize + 0.6, tileSize + 0.6);
      });
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const container = map.getContainer();
      container.style.setProperty('background', `#1B140F url("${dataUrl}") 0 0 / 100% 100% no-repeat`, 'important');
      container.style.setProperty('-webkit-print-color-adjust', 'exact');
      container.style.setProperty('print-color-adjust', 'exact');
      const pane = map.getPane('tilePane');
      if (pane) pane.style.display = 'none';
      return true;
    } catch (error) {
      console.error('No se pudo congelar el mapa para imprimir:', error);
      return false; // se queda con los tiles normales de Leaflet
    }
  }

  function numberedIcon(indices, compact = false) {
    const numbers = (Array.isArray(indices) ? indices : [indices]).map(index=>index+1);
    const label = numbers.length > 1
      ? `${numbers.slice(0,-1).join(', ')} y ${numbers[numbers.length-1]}`
      : String(numbers[0]);
    const multi = numbers.length > 1;
    const size = multi
      ? Math.max(compact ? 30 : 38,label.length * (compact ? 6 : 8) + (compact ? 10 : 14))
      : compact ? 20 : 34;
    const height = multi ? (compact ? 24 : 28) : size;
    const anchor = size / 2;
    return L.divIcon({
      className:'trip-marker-shell',
      html:`<span class="map-pin${compact ? ' map-pin-compact' : ''}${multi ? ' map-pin-multi' : ''}">${label}</span>`,
      iconSize:[size,height],
      iconAnchor:[anchor,height/2],
      popupAnchor:[0,-height/2]
    });
  }

  function bindHoverPopup(marker, htmlPromise) {
    marker.on('mouseover', async () => {
      const html = await htmlPromise();
      marker.bindPopup(html, {maxWidth:290, closeButton:false, autoPanPadding:[28,28]});
      marker.openPopup();
    });
    marker.on('click', async () => {
      if (!marker.getPopup()) marker.bindPopup(await htmlPromise(), {maxWidth:290, closeButton:false, autoPanPadding:[28,28]});
      marker.openPopup();
    });
    marker.on('mouseout', () => setTimeout(() => {
      const popup = marker.getPopup();
      if (popup && popup.getElement() && !popup.getElement().matches(':hover')) marker.closePopup();
    }, 140));
  }

  async function cityPopup(city, visits = []) {
    const image = await imageSource(city.imagen);
    const mapLink = googleMapsUrl([city.nombre, city.pais || 'Japan'].filter(Boolean).join(', '));
    const dateDetails = visits.length > 1
      ? visits.map(({city:visit,index}) => `<p class="popup-dates">Parada ${index+1} · ${escapeHtml(dateRange(visit.fechaLlegada, visit.fechaSalida))}</p>`).join('')
      : `<p class="popup-dates">${escapeHtml(dateRange(city.fechaLlegada, city.fechaSalida))}</p>`;
    return `<div class="map-popup">${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(city.lugarEmblematico || city.nombre)}">` : ''}<div class="map-popup-copy">
      <h4>${escapeHtml(city.nombre)}</h4>${city.lugarEmblematico ? `<div class="popup-landmark">${escapeHtml(city.lugarEmblematico)}</div>` : ''}
      ${city.descripcionMapa ? `<p>${escapeHtml(city.descripcionMapa)}</p>` : ''}${dateDetails}
      ${city.notas && city.notas !== city.descripcionMapa ? `<p>${escapeHtml(city.notas)}</p>` : ''}<p>${escapeHtml([city.region, city.pais].filter(Boolean).join(' · '))}</p>
      <div class="map-popup-links"><a href="${escapeHtml(mapLink)}" target="_blank" rel="noopener">Ver en Google Maps &#8599;</a></div></div></div>`;
  }

  function routeCityStops() {
    return (trip.ciudades || []).map((city,index) => {
      let point = validPoint(city.latitud,city.longitud) ||
        validPoint(city.mapa?.centroLatitud,city.mapa?.centroLongitud);
      if (!point && printMode) {
        const activity = (trip.activities || []).find(item =>
          (item.estanciaId && item.estanciaId === city.id) ||
          (item.ciudadId && item.ciudadId === city.ciudadId) ||
          String(item.ciudad || '').toLocaleLowerCase() === String(city.nombre || '').toLocaleLowerCase()
        );
        point = activity ? activityCoordinates(activity) || validPoint(activity.mapLatitud,activity.mapLongitud) : null;
      }
      return point ? {city,index,point} : null;
    }).filter(Boolean);
  }

  function groupRouteStops(stops) {
    const groups = new Map();
    stops.forEach(stop=>{
      const name = String(stop.city.nombre || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLocaleLowerCase();
      const point = stop.point.map(value=>Number(value).toFixed(4)).join(',');
      const key = name || point;
      const group = groups.get(key);
      if (group) {
        group.indices.push(stop.index);
        group.visits.push({city:stop.city,index:stop.index});
      } else {
        groups.set(key,{...stop,indices:[stop.index],visits:[{city:stop.city,index:stop.index}]});
      }
    });
    return Array.from(groups.values());
  }

  function renderRouteMap() {
    const container = document.getElementById('routeMap');
    const stops = routeCityStops();
    if (!container) return null;
    if (!window.L) {
      container.innerHTML = '<div class="map-fallback">El mapa no se ha podido cargar. Usa el enlace general a Google Maps para consultar la ruta.</div>';
      return null;
    }
    const map = L.map(container, {
      scrollWheelZoom:false,
      zoomControl:true,
      preferCanvas:true,
      fadeAnimation:!printMode,
      zoomAnimation:!printMode,
      markerZoomAnimation:!printMode,
      zoomSnap:printMode ? 0.25 : 1
    }).setView([36.2, 138.3], 5);
    const tiles = mapTiles(map);
    const points = stops.map(stop=>stop.point);
    groupRouteStops(stops).forEach(({city,indices,visits,point}) => {
      const marker = L.marker(point, {icon:numberedIcon(indices,printMode), keyboard:true, title:city.nombre}).addTo(map);
      bindHoverPopup(marker, () => cityPopup(city, visits));
    });
    if (points.length > 1) L.polyline(points, {color:'#a94221',weight:3,opacity:.8,dashArray:'8 9'}).addTo(map);

    // refit: vuelve a medir el contenedor y a encuadrar. Se llama de nuevo en impresión
    // cuando el layout ya es definitivo.
    const refit = () => {
      map.invalidateSize({animate:false});
      if (printMode) map.fitBounds(japanBoundsWith(points), {padding:[4,4], maxZoom:7, animate:false});
      else if (points.length > 1) map.fitBounds(points, {padding:[42,42], maxZoom:9});
      else if (points.length === 1) map.setView(points[0],9);
    };
    refit();
    if (!printMode) setTimeout(() => map.invalidateSize(), 50);
    return {map,tiles,refit};
  }

  function buildDayTabs(dates, activeIndex) {
    return dates.map((date, index) => `<button class="day-tab${index === activeIndex ? ' active' : ''}" type="button" data-day-index="${index}" aria-pressed="${index === activeIndex}"><strong>Día ${index + 1}</strong><span>${escapeHtml(formatDate(date,{day:'numeric',month:'short'}))}</span></button>`).join('');
  }

  async function renderDay(date, dayIndex, mapId = 'dayMap') {
    const city = cityForDate(date);
    const items = (trip.activities || []).filter(activity => activity.fecha === date).sort((a,b) => String(a.hora || '').localeCompare(String(b.hora || '')));
    const markup = await Promise.all(items.map(renderActivityCard));
    const title = city?.nombre || items.find(item => item.ciudad)?.ciudad || 'Tu día';
    return `<div class="day-heading"><div><span class="section-kicker">Día ${dayIndex + 1}</span><h3>${escapeHtml(formatDate(date))}</h3><p>${escapeHtml(title)}${city?.region ? ` · ${escapeHtml(city.region)}` : ''}</p></div><span class="day-count">${items.length} ${items.length === 1 ? 'actividad' : 'actividades'}</span></div>
      <div class="day-grid"><div class="panel day-map-wrap"><div class="panel-heading"><div><h3>Mapa del día</h3><p>${printMode ? 'Todas las actividades de la jornada' : 'Selecciona un punto para ver la actividad.'}</p></div><span class="section-kicker">${escapeHtml(title)}</span></div><div class="day-map" id="${escapeHtml(mapId)}"></div><div class="day-map-note">${printMode ? 'Todas las actividades de esta jornada están señaladas en el mapa.' : 'El centro y el zoom vienen del mapa guardado de la ciudad. Las actividades sin coordenadas se sitúan en el centro urbano.'}</div></div>
      <div class="activity-list">${markup.join('') || '<div class="empty-day">Este día queda libre para descansar o descubrir la ciudad a tu ritmo.</div>'}</div></div>`;
  }

  async function renderDayMap(date, mapId = 'dayMap', pane = document.getElementById('dayContent'), printAll = false) {
    const container = document.getElementById(mapId);
    if (!container || !window.L) return null;
    const city = cityForDate(date);
    const cityPoint = validPoint(city?.mapa?.centroLatitud,city?.mapa?.centroLongitud) || validPoint(city?.latitud,city?.longitud);
    const fallbackCenter = cityPoint || [35.6812,139.7671];
    const savedZoom = Math.max(9,Math.min(16,Number(city?.mapa?.zoom)||12));
    const map = L.map(container, {
      scrollWheelZoom:false,
      zoomControl:true,
      preferCanvas:true,
      fadeAnimation:!printMode,
      zoomAnimation:!printMode,
      markerZoomAnimation:!printMode
    }).setView(fallbackCenter, savedZoom);
    const tiles = mapTiles(map);
    const items = (trip.activities || []).filter(activity => activity.fecha === date).sort((a,b) => String(a.hora || '').localeCompare(String(b.hora || '')));
    const note = pane?.querySelector(`#${mapId}`)?.parentElement?.querySelector('.day-map-note');
    const markers = [];
    const points = [];
    for (let index = 0; index < items.length; index++) {
      const activity = items[index];
      const exactPoint = activityCoordinates(activity);
      const approximatePoint = validPoint(activity.mapLatitud,activity.mapLongitud) || fallbackCenter;
      const point = exactPoint || approximateActivityPoint(approximatePoint,index);
      points.push(point);
      const marker = L.marker(point, {icon:numberedIcon(index), keyboard:true, title:activity.nombre}).addTo(map);
      markers[index] = {marker,exact:!!exactPoint,pointIndex:points.length-1};
      bindHoverPopup(marker, async () => {
        const image = await imageSource(activity.imagen);
        const link = activityMapsUrl(activity);
        const label = [activity.hora,activityPlaceLabel(activity)].filter(Boolean).join(' · ');
        return `<div class="map-popup">${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(activity.nombre)}">` : ''}<div class="map-popup-copy"><h4>${escapeHtml(activity.nombre)}</h4>${label ? `<div class="popup-landmark">${escapeHtml(label)}</div>` : ''}${activity.descripcion ? `<p>${escapeHtml(activity.descripcion)}</p>` : ''}<p><a href="${escapeHtml(link)}" target="_blank" rel="noopener">Abrir en Google Maps ↗</a></p></div></div>`;
      });
    }
    const routeLine = points.length > 1 ? L.polyline(points, {color:'#b98438',weight:2.5,opacity:.85}).addTo(map) : null;

    // En impresión no hay interacción posterior: se geocodifican ahora las actividades sin coordenadas exactas.
    if (printAll) {
      for (let i = 0; i < items.length; i++) {
        if (!markers[i] || markers[i].exact) continue;
        try {
          const p = await geocodeActivity(items[i]);
          if (p) {
            markers[i].marker.setLatLng(p);
            points[markers[i].pointIndex] = p;
            markers[i].exact = true;
          }
        } catch (_) { /* se mantiene el pin aproximado */ }
      }
      if (routeLine) routeLine.setLatLngs(points);
    }

    const refit = () => {
      map.invalidateSize({animate:false});
      if (points.length > 1) map.fitBounds(points, {padding:[38,38], maxZoom:savedZoom, animate:false});
      else if (points.length === 1) map.setView(points[0], cityPoint ? savedZoom : 15, {animate:false});
      else map.setView(fallbackCenter, savedZoom, {animate:false});
    };
    refit();

    const controller = {map,items,markers,savedZoom,container,pane,note};
    if (!printAll) dayMapController = controller;
    if (!printAll && note && items.some((activity)=>!activityCoordinates(activity))) {
      note.textContent = 'Los pines se están ajustando con las direcciones guardadas. Si falta un enlace de Maps, la ubicación puede ser aproximada.';
    }
    if (!printAll) {
      items.forEach((activity,index)=>{
        if (!markers[index] || markers[index].exact) return;
        geocodeActivity(activity).then(point=>{
          if (!point || dayMapController!==controller) return;
          markers[index].marker.setLatLng(point);
          points[markers[index].pointIndex] = point;
          if (routeLine) routeLine.setLatLngs(points);
          map.panInside(point,{padding:[38,38]});
          markers[index].exact=true;
          if (note) note.textContent = '';
        }).catch(error=>{
          if (dayMapController===controller && note) note.textContent = `${error.message} Se mantienen los pines aproximados.`;
        });
      });
    }
    if (!printMode) setTimeout(() => map.invalidateSize(), 50);
    return {map,tiles,refit};
  }

  function installDayNavigation(dates) {
    const tabs = document.getElementById('dayTabs');
    const pane = document.getElementById('dayContent');
    let renderToken = 0;
    async function select(index) {
      const token = ++renderToken;
      tabs.innerHTML = buildDayTabs(dates, index);
      pane.innerHTML = '<div class="empty-day">Preparando el mapa y las actividades…</div>';
      dayMapController = null;
      const markup = await renderDay(dates[index], index);
      if (token !== renderToken) return;
      pane.innerHTML = markup;
      await renderDayMap(dates[index]);
      if (token !== renderToken) return;
      pane.querySelectorAll('[data-activity-card]').forEach(card=>{
        const focus = () => focusActivity(Number(card.dataset.activityCard),card);
        card.addEventListener('click',event=>{if(!event.target.closest('a,button')) focus();});
        card.addEventListener('keydown',event=>{
          if ((event.key==='Enter'||event.key===' ') && !event.target.closest('a,button')) {
            event.preventDefault();
            focus();
          }
        });
      });
    }
    tabs.addEventListener('click', event => {
      const button = event.target.closest('[data-day-index]');
      if (button) select(Number(button.dataset.dayIndex));
    });
    if (dates.length) select(0);
    else pane.innerHTML = '<div class="empty-day">Las fechas del viaje todavía no están completas.</div>';
  }

  async function renderPage() {
    installTravelVisualStyles();

    const mapsLink = googleRouteUrl(trip.ciudades || []);
    const days = dateList();
    const flightOptions = bookingOptionGroups(trip.vuelos || []);
    const hotelOptions = bookingOptionGroups(trip.hoteles || []);
    const flights = renderFlights(flightOptions);
    const hotels = renderHotels(hotelOptions);
    const flightCount = (trip.vuelos || []).length;
    const hotelCount = (trip.hoteles || []).length;
    const recs = (Array.isArray(trip.recomendaciones) ? trip.recomendaciones : []).filter(rec => rec && (rec.titulo || rec.nombre));
    const heroTitle = trip.cliente ? 'Viaje personalizado para ' + trip.cliente : 'Una experiencia diseñada para ti';
    portalContent.innerHTML = `
      <section id="inicio" class="hero"><div class="hero-slideshow" id="heroSlideshow"></div><div class="hero-shade"></div><div class="hero-content">
        <div class="eyebrow">Tu itinerario personalizado · Sol & Travel Guides</div>
        <h1>${escapeHtml(heroTitle)}</h1>
        <div class="hero-stats">${statsMarkup()}</div>
      </div></section>
      <section id="ruta" class="shell">
        <div class="intro-row"><div><span class="section-kicker">El viaje, de un vistazo</span><h2 class="section-title">Una ruta para recordar</h2><p class="section-copy">${printMode ? 'Vista completa de Japón con todas las paradas del itinerario.' : 'Explora las ciudades de tu viaje. Pasa el cursor por los marcadores para descubrir fotos y detalles.'}</p></div>${mapsLink ? `<a class="link-button" href="${escapeHtml(mapsLink)}" target="_blank" rel="noopener">Ver ruta completa en Google Maps ↗</a>` : ''}</div>
        <div class="route-layout"><div class="panel"><div class="panel-heading"><div><h3>Tu ruta por Japón</h3><p>${printMode ? 'Japón completo · todas las paradas' : 'Mapa interactivo · toca o señala una ciudad'}</p></div><span class="section-kicker">${(trip.ciudades || []).length} ${(trip.ciudades || []).length === 1 ? 'parada' : 'paradas'}</span></div><div id="routeMap" class="route-map" aria-label="Mapa interactivo de la ruta"></div></div></div>
      </section>
      <section id="dias" class="shell day-section"><span class="section-kicker">Tu itinerario</span><h2 class="section-title">Cada día, a tu ritmo</h2><p class="section-copy">Mapas locales, horarios y toda la información práctica de tus actividades.</p>
        <div class="day-toolbar"><div id="dayTabs" class="day-tabs" role="tablist" aria-label="Seleccionar día"></div></div><div id="dayContent"></div>
      </section>
      <section id="traslados" class="shell transport-section"><span class="section-kicker">Entre ciudades</span><h2 class="section-title">El camino también forma parte del viaje</h2><p class="section-copy">Fechas, trayectos y billetes para conectar cada parada.</p><div class="transport-list">${renderLegs()}</div></section>
      <section id="reservas" class="shell booking-section"><span class="section-kicker">Documentación de viaje</span><h2 class="section-title">Tus reservas, a mano</h2><p class="section-copy">${printMode ? 'Todas las opciones disponibles de vuelos y alojamientos.' : 'Elige si quieres consultar tus reservas de transporte o de hoteles.'}</p>
        ${flights || hotels ? `<div class="booking-filters" role="group" aria-label="Filtrar reservas">
          <button type="button" class="booking-filter" data-booking-filter="all" aria-pressed="true">Todas</button>
          <button type="button" class="booking-filter" data-booking-filter="transport" aria-pressed="false"${flightCount?'':' disabled'}>Transporte · ${flightCount}</button>
          <button type="button" class="booking-filter" data-booking-filter="hotels" aria-pressed="false"${hotelCount?'':' disabled'}>Hoteles · ${hotelCount}</button>
        </div>
        ${flights ? `<section class="booking-group" data-booking-group="transport"><h3>Transporte</h3>
          ${bookingOptionFilter(flightOptions,'transport','Mostrar vuelo')}
          <div class="booking-option-list">${flights}</div></section>` : ''}
        ${hotels ? `<section class="booking-group" data-booking-group="hotels"><h3>Hoteles</h3>
          ${bookingOptionFilter(hotelOptions,'hotels','Mostrar hotel')}
          <div class="booking-option-list">${hotels}</div></section>` : ''}`
        : '<div class="empty-day">Los billetes y alojamientos aparecerán aquí cuando estén añadidos a la planificación.</div>'}
      </section>
      ${renderRecommendations(recs)}`;
    const recNav = document.querySelector('.top-links a[href="#recomendaciones"]');
    if (recNav) recNav.classList.toggle('hidden', !recs.length);
    installRecFilters();
    installBookingFilters();
    document.getElementById('printButton').addEventListener('click', () => printMode ? window.print() : openPrintView());
    if (!printMode) installDayNavigation(days);
    return days;
  }

  async function renderPrintView(payload, imageAccess = {}, geocodes = []) {
    try {
      (Array.isArray(geocodes) ? geocodes : []).forEach(([key,point]) => { if (key && Array.isArray(point)) activityGeocodeCache.set(key,point); });
      if (!payload || typeof payload !== 'object') throw new Error('No se recibieron los datos del viaje.');
      if (typeof imageAccess.slug === 'string') slug = imageAccess.slug;
      if (typeof imageAccess.password === 'string') password = imageAccess.password;
      trip = {
        ...payload,
        activities: Array.isArray(payload.activities)
          ? payload.activities
          : Array.isArray(payload.actividades) ? payload.actividades : []
      };
      const days = await renderPage();
      accessScreen.classList.add('hidden');
      loadingScreen.classList.add('hidden');
      portalRoot.classList.remove('hidden');
      document.body.classList.add('print-mode');
      document.querySelectorAll('[data-booking-group], [data-booking-option-set]').forEach(item => item.classList.remove('hidden'));

      const pane = document.getElementById('dayContent');
      const dayMarkup = await Promise.all(days.map((date,index)=>renderDay(date,index,`printDayMap-${index}`)));
      pane.innerHTML = dayMarkup.map(markup=>`<section class="print-day">${markup}</section>`).join('');

      // 1) Imágenes y fuentes primero: son lo que cambia el layout.
      await Promise.all([...portalContent.querySelectorAll('.activity-card img.activity-image')].map(async image => {
        try {
          if (typeof image.decode === 'function') await image.decode();
          else if (!image.complete) await new Promise((resolve,reject) => {
            image.addEventListener('load',resolve,{once:true});
            image.addEventListener('error',reject,{once:true});
          });
        } catch (_) {
          throw new Error(`No se pudo cargar la foto de "${image.alt || 'una actividad'}".`);
        }
        if (!image.naturalWidth) throw new Error(`No se pudo cargar la foto de "${image.alt || 'una actividad'}".`);
      }));
      // Fondo del encabezado del PDF (torii + Fuji): cargarlo antes de imprimir.
      await new Promise(resolve => { const bg = new Image(); bg.onload = bg.onerror = resolve; bg.src = 'img/hero-pdf.svg'; });
      if (document.fonts?.ready) await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      // 2) Con el layout ya estable se crean los mapas (los de día geocodifican lo que falte).
      const routeMap = renderRouteMap();
      const dayMaps = await Promise.all(days.map((date,index)=>renderDayMap(date,`printDayMap-${index}`,pane,true)));
      const allMaps = [routeMap,...dayMaps].filter(Boolean);

      // 3) Con el layout estable: re-encuadrar y congelar cada mapa como imagen (3 a la vez).
      allMaps.forEach(entry => entry.refit());
      const failed = [];
      for (let k = 0; k < allMaps.length; k += 3) {
        const batch = allMaps.slice(k, k + 3);
        const results = await Promise.all(batch.map(bakeMapTiles));
        results.forEach((ok, n) => { if (!ok) failed.push(batch[n]); });
      }

      // 4) Plan B solo para los mapas que no se pudieron congelar: tiles normales de Leaflet.
      if (failed.length) {
        failed.forEach(entry => { entry.tiles.attach(); entry.refit(); });
        await Promise.all(failed.map(waitForMapTiles));
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      window.print();
      if (printHost && !printHost.closed) {
        printHost.postMessage({type:'sol-travel-print-done'},location.origin);
      }
      if (window.opener) window.close();
    } catch (error) {
      if (printHost && !printHost.closed) {
        printHost.postMessage({
          type:'sol-travel-print-error',
          message:error instanceof Error ? error.message : 'Error desconocido al preparar la impresión.'
        },location.origin);
      }
      if (window.opener) window.close();
    }
  }

  function openPrintView() {
    let printFrame = null;
    let settled = false;
    // Más margen: ahora se geocodifica y se espera a todos los tiles antes de imprimir.
    const timer = setTimeout(() => finish(new Error('El documento de impresión no respondió. Inténtalo de nuevo.')),240000);
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message',onMessage);
      if (printFrame) {
        printFrame.remove();
        printFrame = null;
      }
      if (error) window.alert(error.message);
    };
    const onMessage = event => {
      if (!printFrame || event.origin !== location.origin || event.source !== printFrame.contentWindow) return;
      const message = event.data || {};
      if (message.type === 'sol-travel-print-ready') {
        printFrame.contentWindow.postMessage({type:'sol-travel-print-trip',trip,imageAccess:{slug,password},geocodes:[...activityGeocodeCache.entries()].filter(([,value]) => Array.isArray(value))},location.origin);
      } else if (message.type === 'sol-travel-print-done') {
        finish();
      } else if (message.type === 'sol-travel-print-error') {
        finish(new Error(message.message || 'No se pudo preparar la vista de impresión.'));
      }
    };
    window.addEventListener('message',onMessage);
    printFrame = document.createElement('iframe');
    printFrame.title = 'Documento de impresión';
    printFrame.setAttribute('aria-hidden','true');
    printFrame.tabIndex = -1;
    // 794px ≈ 210mm (A4) a 96dpi: los mapas se miden con el ancho real de impresión.
    Object.assign(printFrame.style,{position:'fixed',left:'-10000px',top:'0',width:'794px',height:'900px',border:'0',pointerEvents:'none',zIndex:'-1'});
    document.body.appendChild(printFrame);
    printFrame.src = new URL('viaje.html?print=1',location.href).href;
  }

  if (printMode) {
    const receivePrintTrip = event => {
      if (event.origin !== location.origin || event.source !== printHost || event.data?.type !== 'sol-travel-print-trip') return;
      window.removeEventListener('message',receivePrintTrip);
      renderPrintView(event.data.trip,event.data.imageAccess,event.data.geocodes);
    };
    window.addEventListener('message',receivePrintTrip);
    printHost.postMessage({type:'sol-travel-print-ready'},location.origin);
  }

  accessForm.addEventListener('submit', async event => {
    event.preventDefault();
    accessError.textContent = '';
    if (!slug) { accessError.textContent = 'Este enlace no incluye un identificador de viaje válido.'; return; }
    if (!apiUrl) { accessError.textContent = 'El portal no está configurado. Contacta con Sol & Travel Guides.'; return; }
    const submittedPassword = passwordInput.value.trim();
    if (!submittedPassword) { accessError.textContent = 'Escribe la contraseña del viaje.'; return; }
    password = submittedPassword.replace(/\s+/g,'');
    accessScreen.classList.add('hidden');
    loadingScreen.classList.remove('hidden');
    try {
      const response = await request('openPortal', {slug, password});
      if (!response.trip) throw new Error('empty_trip');
      // El panel y Apps Script guardan la propiedad en español (actividades).
      // Normalizamos aquí para los componentes del portal, que consumen activities.
      trip = {
        ...response.trip,
        activities: Array.isArray(response.trip.activities)
          ? response.trip.activities
          : Array.isArray(response.trip.actividades) ? response.trip.actividades : []
      };
      const days = await renderPage();
      loadingScreen.classList.add('hidden');
      portalRoot.classList.remove('hidden');
      startHeroSlideshow();
      renderRouteMap();
      installDayNavigation(days);
      passwordInput.value = '';
      window.scrollTo(0,0);
    } catch (error) {
      password = '';
      loadingScreen.classList.add('hidden');
      accessScreen.classList.remove('hidden');
      const messages = {
        invalid_password:'La contraseña no es correcta. Comprueba el nombre y la fecha en formato día-mes-año.',
        invalid_access:'Este acceso ha caducado o ha sido revocado. Contacta con Sol & Travel Guides.',
        portal_not_published:'El itinerario todavía no se ha publicado. Contacta con tu asesora.',
        accion_desconocida:'La aplicación de viajes aún no está actualizada. Contacta con Sol & Travel Guides.',
        unknown_action:'La aplicación de viajes aún no está actualizada. Contacta con Sol & Travel Guides.',
        setup_required:'El portal todavía no está configurado. Contacta con Sol & Travel Guides.',
        too_many_attempts:'Se han realizado demasiados intentos. Espera diez minutos y vuelve a probar.'
      };
      accessError.textContent = messages[error.message] || (error instanceof TypeError
        ? 'No se pudo conectar con el portal. Comprueba tu conexión e inténtalo de nuevo.'
        : 'No se ha podido abrir el itinerario. Contacta con tu asesora e indica este error: '+error.message);
      passwordInput.select();
    }
  });

  if (printMode) {
    accessScreen.classList.add('hidden');
    loadingScreen.classList.remove('hidden');
  } else if (!slug) {
    passwordInput.disabled = true;
    accessError.textContent = 'Falta el código del viaje en este enlace. Solicita un enlace nuevo a tu asesora.';
  } else if (!apiUrl) {
    passwordInput.disabled = true;
    accessError.textContent = 'El enlace de acceso todavía no está configurado. Solicita uno nuevo a tu asesora.';
  }
})();