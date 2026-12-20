/*
 * Fotos del sitio alojadas en Google Drive.
 * El backend (acción pública "siteImages") lista la carpeta "Sol & Travel - Recursos web":
 *   portada/  ·  mapa/<ciudad>/  ·  equipo/{base,ana,alex}
 * Si Drive no responde se usa la última copia guardada; si no hay ninguna, el sitio
 * simplemente no muestra fotos (nunca se rompe).
 */
(() => {
  'use strict';

  const CACHE_KEY = 'sol-site-images-v1';
  const FRESH_MS = 10 * 60 * 1000;
  let pending = null;

  const isDriveImage = value => {
    try {
      const url = new URL(String(value || ''));
      return url.protocol === 'https:' && url.hostname === 'drive.google.com' &&
        url.pathname === '/thumbnail' && /^[\w-]{10,120}$/.test(url.searchParams.get('id') || '');
    } catch (_) { return false; }
  };
  const onlyDrive = list => (Array.isArray(list) ? list : []).filter(isDriveImage);

function folderKey(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function clean(raw) {
  const images = {
    portada: onlyDrive(raw && raw.portada),
    mapa: {},
    equipo: {}
  };

Object.entries((raw && raw.mapa) || {}).forEach(([city, urls]) => {
  const key = String(city)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

  const safe = onlyDrive(urls);

  if (safe.length) {
    images.mapa[key] = safe;
  }
});

  ['base', 'ana', 'alex'].forEach(key => {
    const value = raw && raw.equipo && raw.equipo[key];
    if (isDriveImage(value)) images.equipo[key] = value;
  });

  return images;
}

  function readCache() {
    try {
      const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (saved && saved.images) return {images: clean(saved.images), fresh: Date.now() - saved.timestamp < FRESH_MS};
    } catch (_) { /* sin copia válida */ }
    return null;
  }

  async function download() {
    const apiUrl = (window.SOL_PORTAL_CONFIG || {}).defaultApiUrl || '';
    if (!apiUrl) throw new Error('Falta defaultApiUrl en portal-config.js.');
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify({action: 'siteImages'})
    });
    const data = JSON.parse(await response.text());
    if (!response.ok || !data.ok || !data.images) throw new Error(data.error || 'siteImages no disponible');
    const images = clean(data.images);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({images, timestamp: Date.now()})); } catch (_) { /* sin almacenamiento */ }
    return images;
  }

  function load() {
    if (!pending) {
      const cached = readCache();
      pending = (cached && cached.fresh ? Promise.resolve(cached.images) : download())
        .catch(error => {
          console.warn('No se pudieron cargar las fotos del sitio desde Drive:', error);
          return cached ? cached.images : null;
        });
    }
    return pending;
  }

  window.SolSiteImages = Object.freeze({load, isDriveImage});
})();
