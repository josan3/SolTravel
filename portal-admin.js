(() => {
  'use strict';

  const PASSWORDS = new Map();
  const syncTimers = new Map();
  let context = null;
  let notice = '';

  const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[char]));

  function endpoint() {
    const value = window.SOL_PORTAL_CONFIG?.defaultApiUrl || '';
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === 'script.google.com' && /^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname) ? url.href : '';
    } catch (_) { return ''; }
  }

  function publicLink(reservation) {
    if (!reservation?._portal?.slug) return '';
    const url = new URL('viaje.html', location.href);
    url.searchParams.set('v', reservation._portal.slug);
    return url.href;
  }

  async function portalRequest(action, data = {}) {
    const apiUrl = endpoint();
    if (!apiUrl) throw new Error('La URL fija del portal no está configurada en portal-config.js.');
    const response = await fetch(apiUrl, {
      method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({action,...data})
    });
    let result;
    try { result = JSON.parse(await response.text()); }
    catch (_) { throw new Error('El Apps Script no devolvió JSON. Comprueba que se haya publicado la versión nueva del backend.'); }
    if (!response.ok || !result.ok) {
      const error = new Error(errorLabel(result.error));
      error.code = result.error || '';
      throw error;
    }
    return result;
  }

  function errorLabel(code) {
    const messages = {
      unauthorized:'La clave del administrador no coincide con PORTAL_ADMIN_TOKEN en las propiedades de Apps Script.',
      admin_token_not_configured:'Configura PORTAL_ADMIN_TOKEN en las propiedades del proyecto Apps Script de reservas.',
      portal_exists:'Esta reserva ya tiene un portal activo.',
      portal_not_found:'No se encontró el portal activo de esta reserva.',
      portal_not_published:'Publica el itinerario antes de compartir el acceso.',
      backend_ocupado:'Otra operación está guardando cambios. Espera unos segundos y vuelve a intentarlo.',
      accion_desconocida:'El Apps Script aún no tiene el código actualizado del portal. Publica una nueva versión.',
      unknown_action:'El Apps Script aún no tiene el código actualizado del portal. Publica una nueva versión.',
      setup_required:'Ejecuta setupPortalBackend una vez en el editor de Apps Script.',
      trip_too_large:'El itinerario ocupa demasiado. Reduce el tamaño de las imágenes.',
      image_too_large:'Una imagen supera los 8 MB. Reduce su tamaño y vuelve a publicar.',
      invalid_access:'El acceso ha caducado o se ha revocado.'
    };
    return messages[code] || `Error del backend (${code || 'sin detalle'}). Comprueba la última versión de Apps Script.`;
  }

  function current() { return context?.getReservation?.() || null; }

  function addStyles() {
    if (document.getElementById('portalAdminStyles')) return;
    const style = document.createElement('style');
    style.id = 'portalAdminStyles';
    style.textContent = `
      .portal-admin{margin:0 0 24px;padding:20px 22px;border:1px solid #d9c5aa;border-radius:18px;background:linear-gradient(125deg,#fffaf2,#f4eadc);box-shadow:0 8px 26px rgba(52,37,23,.06)}
      .portal-admin-head{display:flex;align-items:flex-start;justify-content:space-between;gap:15px}.portal-admin-head h3{margin:0;color:#332c25;font:600 19px Georgia,serif}.portal-admin-head p{margin:5px 0 0;color:#75695e;font-size:12px;line-height:1.55;max-width:620px}
      .portal-admin-badge{flex:0 0 auto;padding:6px 10px;border:1px solid #dcc9ad;border-radius:999px;background:#fff9ef;color:#76572c;font-size:10px;font-weight:700;letter-spacing:.04em}.portal-admin-badge.live{border-color:#b9d1b4;background:#eef7ea;color:#396a3e}.portal-admin-badge.off{border-color:#e4c4bf;background:#fff0ed;color:#9a483e}
      .portal-admin button{border:0;border-radius:9px;padding:10px 13px;background:#a94221;color:#fff;font:inherit;font-size:11px;font-weight:700;cursor:pointer}.portal-admin button:hover{filter:brightness(.94)}.portal-admin button.secondary{border:1px solid #d7c7b1;background:#fff;color:#5a4737}.portal-admin button.danger{border:1px solid #e4c3bd;background:#fff;color:#99443a}.portal-admin button:disabled{opacity:.55;cursor:wait}
      .portal-admin-note{margin:12px 0 0;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.72);color:#655b50;font-size:11px;line-height:1.5}.portal-admin-note.error{background:#fff0ed;color:#913e34}.portal-admin-note.success{background:#edf6e9;color:#3d683c}
      .portal-admin-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.portal-admin-share{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;margin-top:12px}.portal-admin-share label{grid-column:1/-1;color:#675d52;font-size:10px;font-weight:700}.portal-admin-share input{min-width:0;width:100%;padding:9px 10px;border:1px solid #d8cbb9;border-radius:8px;background:#fff;color:#41392f;font-size:11px}.portal-admin-customer-key{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;color:#62584d;font-size:11px}.portal-admin-customer-key code{padding:5px 8px;border-radius:7px;background:#fff;border:1px solid #e2d5c4;color:#332c25;font-size:12px;letter-spacing:.04em;user-select:all}
      @media(max-width:620px){.portal-admin{padding:16px}.portal-admin-head{display:block}.portal-admin-badge{display:inline-block;margin-top:9px}.portal-admin-share{grid-template-columns:1fr}.portal-admin-share label{grid-column:auto}}
    `;
    document.head.appendChild(style);
  }

  function panelMarkup(reservation) {
    const portal = reservation?._portal || null;
    const active = !!portal?.active;
    const published = active && !!portal?.published;
    const link = active ? publicLink(reservation) : '';
    const password = PASSWORDS.get(reservation.id) || '';
    const badge = published ? '<span class="portal-admin-badge live">Publicado y activo</span>' : active ? '<span class="portal-admin-badge">Borrador sin publicar</span>' : portal ? '<span class="portal-admin-badge off">Acceso revocado</span>' : '<span class="portal-admin-badge">Sin crear</span>';
    let message = location.protocol === 'file:'
      ? 'El enlace quedará listo, pero para compartirlo el sitio debe estar publicado con HTTPS.'
      : 'La dirección del portal se crea automáticamente. La contraseña se solicita aparte.';
    let messageType = '';
    if (notice) { message = notice; messageType = notice.startsWith('Error:') ? 'error' : 'success'; }
    else if (active && !published) message = 'El enlace ya está asignado. Completa el itinerario y publícalo antes de compartirlo.';
    else if (published) message = 'Los cambios guardados en la reserva se sincronizan automáticamente con esta página.';
    const actions = active
      ? `<button type="button" data-portal-action="publish">${published?'Actualizar portal':'Publicar portal'}</button>
         ${link ? '<button class="secondary" type="button" data-portal-action="copy-link">Copiar enlace</button><button class="secondary" type="button" data-portal-action="open">Abrir página</button>' : ''}
         <button class="secondary" type="button" data-portal-action="rotate">Recuperar contraseña</button>
         <button class="secondary" type="button" data-portal-action="recreate">Regenerar enlace</button>
         <button class="danger" type="button" data-portal-action="revoke">Revocar acceso</button>`
      : `<button type="button" data-portal-action="create">${portal?'Crear un nuevo acceso':'Crear portal privado'}</button>`;
    return `<section class="portal-admin" id="portalAdminPanel" aria-label="Portal privado del cliente">
      <div class="portal-admin-head"><div><h3>Portal privado del cliente</h3><p>Una página visual para compartir el itinerario, la ruta interactiva, los mapas diarios, las actividades, los traslados y las reservas.</p></div>${badge}</div>
      <div class="portal-admin-note ${messageType}">${escapeHtml(message)}</div>
      ${portal?.sheetName ? `<div class="portal-admin-customer-key">Datos de esta reserva: pestaña <code>${escapeHtml(portal.sheetName)}</code></div>` : ''}
      ${link ? `<div class="portal-admin-share"><label for="portalPublicLink">Enlace personal del viaje</label><input id="portalPublicLink" readonly value="${escapeHtml(link)}"><button type="button" class="secondary" data-portal-action="copy-link">Copiar</button></div>` : ''}
      ${password ? `<div class="portal-admin-customer-key"><strong>Contraseña del cliente</strong><code>${escapeHtml(password)}</code><button class="secondary" type="button" data-portal-action="copy-password">Copiar contraseña</button><span>Nombre de pila + fecha de inicio, por ejemplo ana15082027.</span></div>` : active ? '<div class="portal-admin-customer-key">Contraseña = nombre de pila + fecha de inicio (ejemplo: ana15082027). Pulsa «Recuperar contraseña» si quieres volver a verla.</div>' : ''}
      <div class="portal-admin-actions">${actions}</div>
    </section>`;
  }

  function mountPanel() {
    addStyles();
    const reservation = current();
    const detail = document.querySelector('#detail .detail-inner');
    if (!reservation || !detail) return;
    document.getElementById('portalAdminPanel')?.remove();
    detail.querySelector('.det-head')?.insertAdjacentHTML('afterend',panelMarkup(reservation));
  }

  async function saveMetadata(reservationId,metadata) {
    const reservation = context.getReservationById(reservationId);
    if (reservation) reservation._portal = metadata;
    const data = reservation ? {...reservation} : {_portal:metadata};
    delete data.id;
    await context.api('update',{id:reservationId,data});
  }

  async function createPortal(reservationId) {
    const reservation = context.getReservationById(reservationId);
    if (!reservation) throw new Error('No se encuentra la reserva. Actualiza la lista y vuelve a intentarlo.');
    const result = await portalRequest('createPortal',{adminToken:context.getKey(),reservationId});
    const metadata = {slug:result.slug,active:true,published:false,expiresAt:result.expiresAt,sheetName:result.tripName||''};
    try { await saveMetadata(reservationId,metadata); }
    catch (error) {
      try { await portalRequest('revokePortal',{adminToken:context.getKey(),slug:result.slug,reservationId}); } catch (_) {}
      throw error;
    }
    PASSWORDS.set(reservationId,result.password);
    notice = 'Portal creado. Copia el enlace y la contraseña; no compartas el borrador hasta publicarlo.';
    mountPanel();
  }

  async function publishPortal() {
    const reservation = current();
    if (!reservation?._portal?.active) throw new Error('Primero crea un portal privado para esta reserva.');
    const result = await portalRequest('publishPortal',{
      adminToken:context.getKey(),slug:reservation._portal.slug,reservationId:reservation.id,snapshot:context.buildPublicTrip()
    });
    await saveMetadata(reservation.id,{...reservation._portal,published:true,expiresAt:result.expiresAt,updatedAt:result.updatedAt,sheetName:result.tripName||reservation._portal.sheetName||''});
    if (result.password) PASSWORDS.set(reservation.id,result.password);
    notice = result.password ? 'Portal publicado. La contraseña usa el nombre de pila del cliente y la fecha de inicio del viaje.' : 'Portal publicado y listo para compartir.';
    mountPanel();
  }

  async function recoverPassword() {
    const reservation = current();
    if (!reservation?._portal?.active) throw new Error('No hay un acceso activo para recuperar.');
    const result = await portalRequest('rotatePortalPassword',{
      adminToken:context.getKey(),slug:reservation._portal.slug,reservationId:reservation.id
    });
    PASSWORDS.set(reservation.id,result.password);
    notice = 'Contraseña restablecida con el nombre de pila y la fecha de inicio.';
    mountPanel();
  }

  async function revokePortal() {
    const reservation = current();
    if (!reservation?._portal?.active) return;
    if (!window.confirm('¿Revocar el acceso privado de este viaje? El cliente dejará de poder abrir la página.')) return;
    await portalRequest('revokePortal',{adminToken:context.getKey(),slug:reservation._portal.slug,reservationId:reservation.id});
    await saveMetadata(reservation.id,{...reservation._portal,active:false,published:!!reservation._portal.published});
    PASSWORDS.delete(reservation.id);
    notice = 'Acceso revocado.';
    mountPanel();
  }

  async function recreatePortal() {
    const reservation=current();
    if (!reservation?._portal?.slug) throw new Error('Esta reserva todavía no tiene un portal que regenerar.');
    if (!window.confirm('Se creará un enlace nuevo y el enlace anterior dejará de funcionar. ¿Continuar?')) return;
    try {
      await portalRequest('revokePortal',{adminToken:context.getKey(),slug:reservation._portal.slug,reservationId:reservation.id});
    } catch (error) {
      if (error.code!=='portal_not_found') throw error;
    }
    await saveMetadata(reservation.id,{...reservation._portal,active:false,published:false});
    PASSWORDS.delete(reservation.id);
    await createPortal(reservation.id);
    notice='Acceso regenerado. Publica el viaje y comparte el enlace nuevo.';
    mountPanel();
  }

  function copy(text) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
    const input=document.createElement('textarea'); input.value=text; input.style.position='fixed'; input.style.opacity='0';
    document.body.appendChild(input); input.select(); document.execCommand('copy'); input.remove(); return Promise.resolve();
  }

  function scheduleSync(reservationId) {
    clearTimeout(syncTimers.get(reservationId));
    syncTimers.set(reservationId,setTimeout(async()=>{
      const reservation=context.getReservationById(reservationId);
      if (!reservation?._portal?.active || !reservation._portal.published) return;
      try {
        const result=await portalRequest('publishPortal',{adminToken:context.getKey(),slug:reservation._portal.slug,
          reservationId,snapshot:context.buildPublicTrip(reservationId)});
        await saveMetadata(reservationId,{...reservation._portal,updatedAt:result.updatedAt,expiresAt:result.expiresAt});
        if (context.getReservation()?.id===reservationId) { notice='Portal actualizado con los últimos cambios guardados.'; mountPanel(); }
      } catch (error) {
        if (context.getReservation()?.id===reservationId) { notice=`Error: ${error.message}`; mountPanel(); }
      }
    },1400));
  }

  function attach(ctx) {
    context=ctx;
    addStyles();
    const originalRender=window.renderDetail;
    if (typeof originalRender==='function') window.renderDetail=function(...args) { const result=originalRender.apply(this,args); mountPanel(); return result; };
    const originalUpdate=window.updateRes;
    if (typeof originalUpdate==='function') window.updateRes=function(...args) { const result=originalUpdate.apply(this,args); const reservation=current(); if (reservation) scheduleSync(reservation.id); return result; };
    const originalMakeCol=window.makeCol;
    if (typeof originalMakeCol==='function') window.makeCol=function(...args) {
      const collection=originalMakeCol.apply(this,args),add=collection.add.bind(collection);
      collection.add=async function(data) {
        const reference=await add(data);
        try { await createPortal(reference.id); }
        catch (error) { notice=`Error: ${error.message}`; context.toast(`Reserva creada; no se pudo crear su portal: ${error.message}`); }
        return reference;
      };
      return collection;
    };

    document.body.addEventListener('click',async event=>{
      const button=event.target.closest('[data-portal-action]');
      if (!button) return;
      const action=button.dataset.portalAction;
      try {
        button.disabled=true;
        if (action==='create') await createPortal(current()?.id);
        else if (action==='publish') await publishPortal();
        else if (action==='rotate') await recoverPassword();
        else if (action==='recreate') await recreatePortal();
        else if (action==='revoke') await revokePortal();
        else if (action==='copy-link') { await copy(publicLink(current())); notice='Enlace copiado.'; mountPanel(); }
        else if (action==='copy-password') { await copy(PASSWORDS.get(current()?.id)||''); notice='Contraseña copiada.'; mountPanel(); }
        else if (action==='open') window.open(publicLink(current()),'_blank','noopener');
      } catch (error) {
        notice=`Error: ${error.message}`; mountPanel(); context.toast(error.message);
      } finally {
        if (button.isConnected) button.disabled=false;
      }
    });
  }

  window.SOL_PORTAL_ADMIN={attach};
})();
