/**
 * RESEÑAS DE CLIENTES — carga automática desde el formulario de opiniones
 * ------------------------------------------------------------------------
 * Pega este <script> justo después del bloque REVIEWS que ya tienes en tu
 * sección de reseñas (el que rellena #reviewsGrid), en tu HTML real, después
 * de cargar portal-config.js.
 * NO funciona dentro de este Artifact (bloqueo de red); sí en tu hosting.
 *
 * Qué hace:
 *  - Llama a la URL de opiniones configurada en portal-config.js.
 *  - Recibe solo las opiniones que TÚ marcaste como "Aprobado" en la hoja.
 *  - Las añade a las reseñas ya escritas a mano (Google/TripAdvisor/IG),
 *    sin que tengas que copiar/pegar nada más.
 */
(async function cargarOpinionesDeClientes() {
  const APPS_SCRIPT_URL = window.SOL_PORTAL_CONFIG?.reviewsApiUrl || "";
  const CACHE_KEY = "opiniones-clientes-v3";
  const CACHE_MINUTES = 5;

  const reviewsGrid = document.getElementById("reviewsGrid");
  if (!reviewsGrid) return;

  const escapeHtml = (str) =>
    String(str == null ? "" : str).replace(/[&<>"']/g, char => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    }[char]));
  const safePhotoUrl = value => {
    try {
      const url = new URL(String(value || ""));
      const id = url.searchParams.get("id");
      if (url.protocol !== "https:" || url.hostname !== "drive.google.com" || !id || !["/uc", "/thumbnail"].includes(url.pathname)) return "";
      return `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1600`;
    } catch (_) { return ""; }
  };

  function renderExtra(items) {
    if (!items.length) return;
    const cards = items.map(r => {
      const photo = safePhotoUrl(r.foto);
      return `
      <div class="testi-card">
        <div class="testi-top">
          <span class="testi-badge">${escapeHtml(r.plataforma)}</span>
          ${r.viaje ? `<span class="testi-link" style="cursor:default;">${escapeHtml(r.viaje)}</span>` : ""}
        </div>
        <p>"${escapeHtml(r.texto)}"</p>
        ${photo ? `<img class="testi-photo" src="${escapeHtml(photo)}" alt="Foto enviada por ${escapeHtml(r.autor)}" loading="lazy">` : ""}
        <div class="testi-name">${escapeHtml(r.autor)} ${"★".repeat(Math.max(1, Math.min(5, r.valoracion)))}</div>
      </div>
    `}).join("");
    // Si el grid solo tenía el mensaje de "aún no hay reseñas", lo limpiamos primero
    const vacio = reviewsGrid.querySelector(".reviews-empty");
    if (vacio) reviewsGrid.innerHTML = "";
    reviewsGrid.insertAdjacentHTML("beforeend", cards);
  }

  // Caché para no llamar al script en cada visita
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (cached && Date.now() - cached.timestamp < CACHE_MINUTES * 60 * 1000) {
      renderExtra(cached.items);
      return;
    }
  } catch (e) { /* sin caché válida, seguimos */ }

  try {
    if (!APPS_SCRIPT_URL) throw new Error("Configura reviewsApiUrl en portal-config.js.");
    const res = await fetch(APPS_SCRIPT_URL);
    if (!res.ok) throw new Error(`Apps Script error: ${res.status}`);
    const data = await res.json();

    if (data.error) {
      console.warn("Backend de opiniones:", data.error);
      return;
    }

    localStorage.setItem(CACHE_KEY, JSON.stringify({ items: data.reviews, timestamp: Date.now() }));
    renderExtra(data.reviews);

  } catch (err) {
    console.error("No se pudieron cargar las opiniones de clientes:", err);
  }
})();
