/**
 * Sol & Travel · API de reservas y portal privado
 *
 * Sustituye el código del Apps Script del panel por este archivo completo.
 * Mantiene la pestaña "Reservas" y añade una pestaña "Viaje_<id>" por reserva.
 * La hoja de opiniones usa otro proyecto y no se modifica.
 */
const HOJA_RESERVAS = 'Reservas';
const HOJA_SOLICITUDES_ELIMINADAS = '_ReservasEliminadas';
const CATALOGO_MARKER = 'SOL_TRAVEL_CATALOG_V1';
const VIAJE_PREFIX = 'Viaje_';
const VIAJE_MARKER = 'SOL_TRAVEL_PORTAL_V1';
const PORTAL_PROPERTIES = PropertiesService.getScriptProperties();
const PORTAL_ADMIN_PROPERTY = 'PORTAL_ADMIN_TOKEN';
const YOUTUBE_API_KEY_PROPERTY = 'YOUTUBE_API_KEY';
const SITE_ASSETS_FOLDER_PROPERTY = 'SITE_ASSETS_FOLDER_ID';
const SITE_ASSETS_FOLDER_NAME = 'Sol & Travel - Recursos web';
const SITE_ASSETS_CITIES = ['sapporo','tokio','kanazawa','kioto','osaka','nara','hiroshima','fukuoka'];
const SITE_ASSETS_CACHE_KEY = 'site-images-v1';
const SITE_ASSETS_CACHE_SECONDS = 300;
const PORTAL_MAX_PAYLOAD = 18 * 1024 * 1024;
const PORTAL_CHUNK_SIZE = 40000;
const PORTAL_META = {
  reservationId:2, slug:3, passwordSalt:4, passwordHash:5,
  active:6, published:7, updatedAt:8, expiresAt:9, assetIds:10
};

function doGet() {
  return salida({ok:true,msg:'API Sol & Travel activa'});
}

function doPost(e) {
  let lock = null;
  let lockAcquired = false;
  try {
    const req = JSON.parse(e && e.postData && e.postData.contents || '{}');
    if (['openPortal','portalImage'].includes(req.action)) {
      return salida({ok:true,...portalPublicAction_(req)});
    }
    if (req.action === 'listYoutubeVideos') {
      return salida({ok:true,items:ultimosVideosYoutube_()});
    }
    if (req.action === 'siteImages') {
      return salida({ok:true,images:listarImagenesSitio_()});
    }

    const portalAdminAction = ['createPortal','publishPortal','rotatePortalPassword','revokePortal'].includes(req.action);
    if (portalAdminAction) {
      requireAdmin_(req.adminToken);
    } else if (req.action !== 'submitInquiry') {
      requireAdmin_(req.token);
    }

    if (!['list','catalogImage'].includes(req.action)) {
      lock = LockService.getScriptLock();
      if (!lock.tryLock(20000)) throw new Error('backend_ocupado');
      lockAcquired = true;
    }

    if (portalAdminAction) return salida({ok:true,...portalAdminAction_(req)});
    if (req.action === 'submitInquiry') return salida({ok:true,...crearSolicitudWeb_(req.data)});
    if (req.action === 'listMeetings') return salida({ok:true,items:listarReuniones_()});
    if (req.action === 'createMeeting') return salida({ok:true,id:crearReunion_(req.data)});
    if (req.action === 'updateMeeting') {
      actualizarReunion_(req.id,req.data);
      return salida({ok:true});
    }
    if (req.action === 'deleteMeeting') {
      eliminarReunion_(req.id);
      return salida({ok:true});
    }
    if (req.action === 'getCatalogs') return salida({ok:true,...listarCatalogos_()});
    if (req.action === 'saveCatalog') return salida({ok:true,...guardarCatalogo_(req.catalogType,req.items,req.deletedIds)});
    if (req.action === 'catalogImage') return salida({ok:true,...imagenCatalogo_(req.assetId)});
    const hoja = hojaReservas();
    switch (req.action) {
      case 'list':
        sincronizarSolicitudes(hoja);
        return salida({ok:true,items:listar(hoja)});
      case 'create':
        return salida({ok:true,id:crear(hoja,req.data)});
      case 'update':
        actualizar(hoja,req.id,req.data);
        return salida({ok:true});
      case 'delete':
        borrar(hoja,req.id);
        return salida({ok:true});
      default:
        return salida({ok:false,error:'accion_desconocida'});
    }
  } catch (err) {
    return salida({ok:false,error:String(err && err.message || err)});
  } finally {
    if (lockAcquired) lock.releaseLock();
  }
}

function salida(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Agenda de reuniones compartida ---------- */
function hojaReuniones_() {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName('Reuniones');
  if (!sheet) {
    sheet = ss.insertSheet('Reuniones');
    sheet.getRange(1,1,1,7).setValues([['id','fecha','hora','titulo','cliente','notas','actualizadoEn']]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function guardarFilaReunion_(sheet,row,values) {
  const range = sheet.getRange(row,1,1,7);
  range.setNumberFormat('@');
  range.setValues([values]);
}

function listarReuniones_() {
  const sheet = hojaReuniones_();
  if (sheet.getLastRow() < 2) return [];
  return sheet.getRange(2,1,sheet.getLastRow()-1,7).getValues()
    .filter(row=>row[0])
    .map(row=>({id:String(row[0]),fecha:String(row[1]||''),hora:String(row[2]||''),titulo:String(row[3]||''),
      cliente:String(row[4]||''),notas:String(row[5]||''),actualizadoEn:String(row[6]||'')}));
}

function validarReunion_(data) {
  if (!data || typeof data !== 'object') throw new Error('reunion_invalida');
  const fecha = String(data.fecha || '').trim();
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(fecha) ? new Date(fecha+'T00:00:00.000Z') : null;
  if (!parsedDate || isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0,10)!==fecha) {
    throw new Error('fecha_reunion_invalida');
  }
  const hora = String(data.hora || '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw new Error('hora_reunion_invalida');
  const titulo = text_(data.titulo,120);
  if (!titulo) throw new Error('titulo_reunion_obligatorio');
  return {fecha,hora,titulo,cliente:text_(data.cliente,140),notas:text_(data.notas,1000)};
}

function crearReunion_(data) {
  const meeting = validarReunion_(data);
  const id = Utilities.getUuid();
  const sheet = hojaReuniones_();
  guardarFilaReunion_(sheet,sheet.getLastRow()+1,[id,meeting.fecha,meeting.hora,meeting.titulo,meeting.cliente,meeting.notas,new Date().toISOString()]);
  return id;
}

function filaReunion_(id) {
  const sheet = hojaReuniones_();
  const last = sheet.getLastRow();
  if (last < 2) throw new Error('reunion_no_encontrada');
  const ids = sheet.getRange(2,1,last-1,1).getValues();
  for (let index=0; index<ids.length; index++) {
    if (String(ids[index][0])===String(id)) return {sheet,row:index+2};
  }
  throw new Error('reunion_no_encontrada');
}

function actualizarReunion_(id,data) {
  const meeting = validarReunion_(data);
  const meetingId = text_(id,120);
  if (!meetingId) throw new Error('reunion_no_encontrada');
  const found = filaReunion_(meetingId);
  guardarFilaReunion_(found.sheet,found.row,[
    meetingId,meeting.fecha,meeting.hora,meeting.titulo,meeting.cliente,meeting.notas,new Date().toISOString()
  ]);
}

function eliminarReunion_(id) {
  const meetingId = text_(id,120);
  if (!meetingId) throw new Error('reunion_no_encontrada');
  const found = filaReunion_(meetingId);
  found.sheet.deleteRow(found.row);
}

/* ---------- Libro de reservas y hojas individuales ---------- */
function hojaReservas() {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(HOJA_RESERVAS);
  if (!sheet) {
    sheet = ss.insertSheet(HOJA_RESERVAS);
    sheet.appendRow(['id','creadoEn','estado','cliente','destino','json','clave','borrada']);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function fila(obj,id) {
  return [id,obj.creadoEn || new Date().toISOString(),obj.estado || '',(obj.cliente && obj.cliente.nombre) || '',
    obj.destino || '',JSON.stringify(obj),((obj.solicitud && obj.solicitud.clave) || ''),''];
}

function listar(sheet) {
  const rows = sheet.getDataRange().getValues().slice(1);
  const reservations = rows.filter(row=>row[0] && row[7]!==true && row[7]!=='TRUE' && row[5]).map(row=>{
    const reservation = JSON.parse(row[5]);
    return Object.assign({id:String(row[0])},reservation);
  });
  const ss = SpreadsheetApp.getActive();
  const missing = reservations.filter(reservation=>!ss.getSheetByName(nombreHojaViaje_(reservation.id)));
  if (missing.length) {
    const lock = LockService.getScriptLock();
    if (lock.tryLock(0)) {
      try {
        missing.forEach(reservation=>{
          if (!ss.getSheetByName(nombreHojaViaje_(reservation.id))) asegurarHojaViaje_(reservation.id,reservation);
        });
      } finally {
        lock.releaseLock();
      }
    }
  }
  return reservations;
}

function crear(sheet,obj) {
  if (!obj || typeof obj !== 'object') throw new Error('reserva_invalida');
  const id = Utilities.getUuid();
  sheet.appendRow(fila(obj,id));
  asegurarHojaViaje_(id,obj);
  return id;
}

function crearSolicitudWeb_(data) {
  if (!data || typeof data !== 'object' || text_(data.web,100)) throw new Error('consulta_invalida');
  const nombre = text_(data.nombre,120);
  const email = text_(data.email,254).toLowerCase();
  const telefono = text_(data.telefono,80);
  const fechaInicio = date_(data.fechaViaje);
  const submissionId = text_(data.submissionId,80);
  const ayuda = text_(data.ayuda,300);
  const duracionInput = text_(data.duracion,30);
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(fechaInicio) ? new Date(fechaInicio+'T00:00:00.000Z') : null;
  if (!nombre || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !telefono || !ayuda ||
      !fecha || isNaN(fecha.getTime()) || fecha.toISOString().slice(0,10)!==fechaInicio ||
      !/^[\w-]{8,80}$/.test(submissionId)) throw new Error('consulta_invalida');
  if (duracionInput && !/^[1-9]\d*$/.test(duracionInput)) throw new Error('consulta_invalida');
  const duracionDias = duracionInput ? Number(duracionInput) : 0;
  if (duracionInput && !Number.isSafeInteger(duracionDias)) throw new Error('consulta_invalida');
  let fechaFin = '';
  if (duracionDias) {
    const fin = new Date(fecha.getTime());
    fin.setUTCDate(fin.getUTCDate()+duracionDias-1);
    if (!Number.isFinite(fin.getTime())) throw new Error('consulta_invalida');
    fechaFin = fin.toISOString().slice(0,10);
  }
  const duracion = duracionDias ? `${duracionDias} días (contando trayecto)` : '';

  const key = 'web:'+submissionId;
  const sheet = hojaReservas();
  const last = sheet.getLastRow();
  if (last > 1) {
    const existing = sheet.getRange(2,1,last-1,7).getValues();
    for (let index=0; index<existing.length; index++) {
      if (String(existing[index][6])===key) return {id:String(existing[index][0]),duplicate:true};
    }
  }

  const tipoViaje = text_(data.tipoViaje,100);
  const zonaHoraria = text_(data.zonaHoraria,100);
  const mensaje = text_(data.mensaje,2000);
  const creadoEn = new Date().toISOString();
  const reservation = {
    cliente:{nombre,email,telefono},destino:'Japón',fechaInicio,fechaFin,estado:'solicitado',
    precioTotal:0,pagado:0,notas:mensaje,seguroViaje:'no',seguroDetalle:'',
    vuelos:[],hoteles:[],ciudades:[],tramos:[],actividades:[],creadoEn,
    solicitud:{origen:'web',clave:key,recibida:creadoEn,fechaViaje:fechaInicio,duracion,tipoViaje,ayuda,zonaHoraria,mensaje}
  };
  return {id:crear(sheet,reservation),duplicate:false};
}

function buscarFila(sheet,id) {
  const last = sheet.getLastRow();
  if (last < 2) throw new Error('reserva_no_encontrada');
  const ids = sheet.getRange(1,1,last,1).getValues();
  for (let index=1; index<ids.length; index++) if (String(ids[index][0])===String(id)) return index+1;
  throw new Error('reserva_no_encontrada');
}

function actualizar(sheet,id,obj) {
  if (!obj || typeof obj !== 'object') throw new Error('reserva_invalida');
  const row = buscarFila(sheet,id);
  const values = fila(obj,id);
  values[7] = sheet.getRange(row,8).getValue();
  sheet.getRange(row,1,1,8).setValues([values]);
  asegurarHojaViaje_(id,obj);
}

function borrar(sheet,id) {
  const row = buscarFila(sheet,id);
  const requestKey = String(sheet.getRange(row,7).getValue() || '');
  if (requestKey) registrarSolicitudEliminada_(requestKey);
  const tripSheet = hojaViajePorId_(id);
  if (tripSheet) {
    guardarMetaPortal_(tripSheet,{active:false});
    sheet.deleteRow(row);
    SpreadsheetApp.getActive().deleteSheet(tripSheet);
    return;
  }
  sheet.deleteRow(row);
}

function registrarSolicitudEliminada_(requestKey) {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(HOJA_SOLICITUDES_ELIMINADAS);
  if (!sheet) {
    sheet = ss.insertSheet(HOJA_SOLICITUDES_ELIMINADAS);
    sheet.getRange(1,1).setValue('clave_sha256');
    sheet.hideSheet();
  }
  const hash = digestHex_(requestKey);
  const last = sheet.getLastRow();
  if (last > 1 && sheet.getRange(2,1,last-1,1).getValues().some(value=>String(value[0])===hash)) return;
  sheet.appendRow([hash]);
}

function nombreHojaViaje_(id) {
  const safe = String(id || '').replace(/[^A-Za-z0-9_-]/g,'');
  if (!safe) throw new Error('reserva_no_encontrada');
  return VIAJE_PREFIX + safe.slice(0,40);
}

function asegurarHojaViaje_(id,reservation) {
  const ss = SpreadsheetApp.getActive();
  const name = nombreHojaViaje_(id);
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  const marker = String(sheet.getRange(1,1).getValue() || '');
  if (!marker) {
    const metadata = [
      [VIAJE_MARKER,'1'],['reservationId',String(id)],['portalSlug',''],['passwordSalt',''],['passwordHash',''],
      ['portalActive',false],['portalPublished',false],['updatedAt',''],['expiresAt',''],['assetIds','[]']
    ];
    sheet.getRange(1,1,metadata.length,2).setValues(metadata);
    sheet.setFrozenRows(1);
  } else if (marker !== VIAJE_MARKER || String(sheet.getRange(2,2).getValue()) !== String(id)) {
    throw new Error('nombre_hoja_viaje_en_conflicto');
  }
  if (reservation) escribirChunks_(sheet,4,'Reserva JSON',JSON.stringify(reservation));
  return sheet;
}

function hojaViajePorId_(id) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(nombreHojaViaje_(id));
  if (!sheet || String(sheet.getRange(1,1).getValue()) !== VIAJE_MARKER || String(sheet.getRange(2,2).getValue()) !== String(id)) return null;
  return sheet;
}

function escribirChunks_(sheet,column,header,text) {
  const last = Math.max(sheet.getLastRow(),1);
  sheet.getRange(1,column,last,1).clearContent();
  sheet.getRange(1,column).setValue(header);
  const value = String(text || '');
  if (!value) return;
  const chunks = [];
  for (let start=0; start<value.length; start+=PORTAL_CHUNK_SIZE) chunks.push([value.slice(start,start+PORTAL_CHUNK_SIZE)]);
  sheet.getRange(2,column,chunks.length,1).setValues(chunks);
}

function leerChunks_(sheet,column) {
  const last = sheet.getLastRow();
  if (last < 2) return '';
  return sheet.getRange(2,column,last-1,1).getValues().map(row=>String(row[0] || '')).join('');
}

function guardarMetaPortal_(sheet,portal) {
  const current = leerMetaPortal_(sheet);
  const next = Object.assign(current,portal || {});
  const values = [next.slug || '',next.passwordSalt || '',next.passwordHash || '',next.active===true,next.published===true,
    next.updatedAt || '',next.expiresAt || '',JSON.stringify(next.assetIds || [])];
  sheet.getRange(3,2,values.length,1).setValues(values.map(value=>[value]));
  return next;
}

function leerMetaPortal_(sheet) {
  const values = sheet.getRange(3,2,8,1).getValues().map(row=>row[0]);
  return {slug:String(values[0] || ''),passwordSalt:String(values[1] || ''),passwordHash:String(values[2] || ''),
    active:values[3]===true,published:values[4]===true,updatedAt:String(values[5] || ''),expiresAt:String(values[6] || ''),
    assetIds:parseArray_(values[7])};
}

function hojaViajePorSlug_(slug) {
  const sheets = SpreadsheetApp.getActive().getSheets();
  for (let index=0; index<sheets.length; index++) {
    const sheet = sheets[index];
    if (String(sheet.getRange(1,1).getValue())!==VIAJE_MARKER) continue;
    if (String(sheet.getRange(3,2).getValue())===String(slug)) return sheet;
  }
  return null;
}

function reservaExiste_(id) {
  const sheet = hojaReservas();
  const row = buscarFila(sheet,id);
  const values = sheet.getRange(row,1,1,8).getValues()[0];
  if (values[7]===true || values[7]==='TRUE') throw new Error('reserva_eliminada');
  return JSON.parse(values[5] || '{}');
}

/* ---------- Portal del cliente: guardar los datos en su pestaña de viaje ---------- */
function portalAdminAction_(body) {
  switch (body.action) {
    case 'createPortal': return crearPortal_(body);
    case 'publishPortal': return publicarPortal_(body);
    case 'rotatePortalPassword': return renovarPasswordPortal_(body);
    case 'revokePortal': return revocarPortal_(body);
    default: throw new Error('accion_portal_desconocida');
  }
}

function portalPublicAction_(body) {
  switch (body.action) {
    case 'openPortal': return abrirPortal_(body);
    case 'portalImage': return imagenPortal_(body);
    default: throw new Error('accion_portal_desconocida');
  }
}

function crearPortal_(body) {
  const reservationId = text_(body.reservationId,120);
  if (!reservationId) throw new Error('missing_reservation');
  const reservation = reservaExiste_(reservationId);
  const sheet = asegurarHojaViaje_(reservationId,reservation);
  const current = leerMetaPortal_(sheet);
  if (current.active) throw new Error('portal_exists');
  const now = new Date();
  const slug = Utilities.getUuid().replace(/-/g,'').slice(0,22);
  const password = passwordFacil_(reservation);
  const salt = Utilities.getUuid().replace(/-/g,'');
  const expiresAt = new Date(now.getTime()+540*86400000).toISOString();
  guardarMetaPortal_(sheet,{slug,passwordSalt:salt,passwordHash:passwordHash_(salt,password),active:true,published:false,
    updatedAt:now.toISOString(),expiresAt,assetIds:[]});
  return {slug,password,active:true,published:false,expiresAt,tripName:sheet.getName()};
}

function publicarPortal_(body) {
  const reservationId = text_(body.reservationId,120);
  const sheet = hojaViajePorId_(reservationId);
  const portal = sheet && leerMetaPortal_(sheet);
  if (!portal || portal.slug!==String(body.slug || '') || !portal.active) throw new Error('portal_not_found');
  const reservation = reservaExiste_(reservationId);
  let newPassword = '';
  const passwordUpdate = {};
  if (!portal.published) {
    newPassword = passwordFacil_(reservation);
    const salt = Utilities.getUuid().replace(/-/g,'');
    passwordUpdate.passwordSalt = salt;
    passwordUpdate.passwordHash = passwordHash_(salt,newPassword);
  }
  const snapshot = projectTrip_(body.snapshot || {});
  const raw = JSON.stringify(snapshot);
  if (raw.length>PORTAL_MAX_PAYLOAD) throw new Error('trip_too_large');
  const assets = [];
  const securedSnapshot = storeInlineImages_(snapshot,portalFolder_(),assets);
  const json = JSON.stringify(securedSnapshot);
  escribirChunks_(sheet,5,'Portal JSON',json);
  const now = new Date().toISOString();
  const expiresAt = laterExpiry_(portal.expiresAt,snapshot.fechaFin);
  guardarMetaPortal_(sheet,Object.assign(passwordUpdate,{published:true,updatedAt:now,expiresAt,assetIds:assets}));
  return {slug:portal.slug,published:true,updatedAt:now,expiresAt,tripName:sheet.getName(),reservationId:reservation.id || reservationId,password:newPassword || undefined};
}

function renovarPasswordPortal_(body) {
  const sheet = hojaViajePorId_(body.reservationId);
  const portal = sheet && leerMetaPortal_(sheet);
  if (!portal || portal.slug!==String(body.slug || '') || !portal.active) throw new Error('portal_not_found');
  const reservation = reservaExiste_(body.reservationId);
  const password = passwordFacil_(reservation);
  const salt = Utilities.getUuid().replace(/-/g,'');
  guardarMetaPortal_(sheet,{passwordSalt:salt,passwordHash:passwordHash_(salt,password),updatedAt:new Date().toISOString()});
  return {slug:portal.slug,password,active:true,published:portal.published};
}

function passwordFacil_(reservation) {
  const rawName = reservation && reservation.cliente && reservation.cliente.nombre || '';
  const firstName = String(rawName).trim().split(/\s+/)[0] || '';
  const name = norm(firstName).replace(/[^a-z0-9]/g,'').slice(0,32) || 'viaje';
  const travelDate = date_(reservation && reservation.fechaInicio) || String(reservation && reservation.creadoEn || '').slice(0,10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(travelDate);
  const datePart = match ? match[3]+match[2]+match[1] : '01012000';
  return name+datePart;
}

function revocarPortal_(body) {
  const sheet = hojaViajePorId_(body.reservationId);
  const portal = sheet && leerMetaPortal_(sheet);
  if (!portal || portal.slug!==String(body.slug || '')) throw new Error('portal_not_found');
  guardarMetaPortal_(sheet,{active:false,updatedAt:new Date().toISOString()});
  return {slug:portal.slug,active:false,published:portal.published};
}

function abrirPortal_(body) {
  const sheet = hojaViajePorSlug_(body.slug);
  const portal = sheet && leerMetaPortal_(sheet);
  autorizarPortal_(portal,body.password);
  if (!portal.published) throw new Error('portal_not_published');
  const snapshot = JSON.parse(leerChunks_(sheet,5) || '{}');
  return {trip:snapshot,updatedAt:portal.updatedAt,expiresAt:portal.expiresAt};
}

function imagenPortal_(body) {
  const sheet = hojaViajePorSlug_(body.slug);
  const portal = sheet && leerMetaPortal_(sheet);
  autorizarPortal_(portal,body.password);
  if (!portal.published) throw new Error('portal_not_published');
  const assetId = String(body.assetId || '');
  if (!assetId || portal.assetIds.indexOf(assetId)<0) throw new Error('image_not_found');
  const blob = DriveApp.getFileById(assetId).getBlob();
  const mime = blob.getContentType() || 'image/jpeg';
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) throw new Error('image_not_found');
  return {image:`data:${mime};base64,${Utilities.base64Encode(blob.getBytes())}`};
}

function nombreHojaCatalogo_(type) {
  if (type==='ciudades') return '_CatalogoCiudades';
  if (type==='actividades') return '_CatalogoActividades';
  throw new Error('catalog_type_invalid');
}

function hojaCatalogo_(type) {
  const name = nombreHojaCatalogo_(type);
  const spreadsheet = SpreadsheetApp.getActive();
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    sheet.getRange(1,1,1,2).setValues([[CATALOGO_MARKER,type]]);
    sheet.setFrozenRows(1);
    sheet.hideSheet();
    return sheet;
  }
  const header = sheet.getRange(1,1,1,2).getValues()[0];
  if (String(header[0] || '')!==CATALOGO_MARKER || String(header[1] || '')!==type) {
    throw new Error('catalog_sheet_conflict');
  }
  return sheet;
}

function leerCatalogo_(type) {
  const sheet = hojaCatalogo_(type);
  const last = sheet.getLastRow();
  if (last<2) return [];
  return sheet.getRange(2,1,last-1,2).getValues().map(row=>{
    const item = JSON.parse(String(row[1] || '{}'));
    if (!item || String(row[0] || '')!==String(item.id || '') || !item.nombre) throw new Error('catalog_data_invalid');
    return item;
  });
}

function listarCatalogos_() {
  return {ciudades:leerCatalogo_('ciudades'),actividades:leerCatalogo_('actividades')};
}

function guardarImagenCatalogo_(value) {
  const raw = String(value || '');
  if (!raw) return '';
  const reference = /^(?:catalogasset|portalasset):([\w-]+)$/.exec(raw);
  if (reference) return 'catalogasset:'+reference[1];
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
  if (match) {
    const bytes = Utilities.base64Decode(match[2]);
    if (bytes.length>8*1024*1024) throw new Error('image_too_large');
    const extension = match[1].toLowerCase()==='png'?'png':match[1].toLowerCase()==='webp'?'webp':'jpg';
    const mime = extension==='jpg'?'image/jpeg':'image/'+extension;
    const name = 'asset-'+digestHex_(bytes)+'.'+extension;
    const folder = portalFolder_();
    const matches = folder.getFilesByName(name);
    const file = matches.hasNext()?matches.next():folder.createFile(Utilities.newBlob(bytes,mime,name));
    return 'catalogasset:'+file.getId();
  }
  const safe = image_(raw);
  if (!safe) throw new Error('catalog_image_invalid');
  return safe;
}

function catalogoActualizadoEn_(item) {
  const timestamp = Date.parse(String(item && item.actualizadoEn || ''));
  return Number.isFinite(timestamp)?timestamp:0;
}

function normalizarItemCatalogo_(type,item) {
  if (!item || typeof item!=='object' || Array.isArray(item)) throw new Error('catalog_item_invalid');
  const common = {id:text_(item.id,100),nombre:text_(item.nombre,180),imagen:guardarImagenCatalogo_(item.imagen),
    actualizadoEn:text_(item.actualizadoEn,40)};
  if (!common.id || !common.nombre) throw new Error('catalog_item_invalid');
  if (type==='ciudades') return Object.assign(common,{
    region:text_(item.region,140),pais:text_(item.pais,100),
    latitud:coordinate_(item.latitud,-90,90),longitud:coordinate_(item.longitud,-180,180),
    enlace:url_(item.enlace),lugarEmblematico:text_(item.lugarEmblematico,180),
    descripcionMapa:text_(item.descripcionMapa,700),notas:text_(item.notas,1200)
  });
  return Object.assign(common,{
    ciudadId:text_(item.ciudadId,100),ciudad:text_(item.ciudad,140),zona:text_(item.zona,140),
    precio:text_(item.precio,80),lugar:text_(item.lugar,240),
    latitud:coordinate_(item.latitud,-90,90),longitud:coordinate_(item.longitud,-180,180),
    enlace:url_(item.enlace),notas:text_(item.notas,1200)
  });
}

function guardarCatalogo_(type,items,deletedIds) {
  nombreHojaCatalogo_(type);
  const maxItems = type==='ciudades'?300:600;
  if (!Array.isArray(items) || items.length>maxItems) throw new Error('catalog_items_invalid');
  const incoming = items.map(item=>normalizarItemCatalogo_(type,item));
  const incomingIds = new Set();
  incoming.forEach(item=>{
    if (incomingIds.has(item.id)) throw new Error('catalog_item_duplicate');
    incomingIds.add(item.id);
  });
  const sheet = hojaCatalogo_(type);
  const byId = new Map(leerCatalogo_(type).map(item=>[item.id,item]));
  (Array.isArray(deletedIds)?deletedIds:[]).slice(0,maxItems).forEach(id=>byId.delete(text_(id,100)));
  incoming.forEach(item=>{
    const previous = byId.get(item.id);
    if (previous && catalogoActualizadoEn_(previous)>catalogoActualizadoEn_(item)) {
      Object.keys(item).forEach(key=>{
        if ((item[key]==='' || item[key]==null) && previous[key]!=='' && previous[key]!=null) item[key]=previous[key];
      });
      return;
    }
    if (previous) {
      Object.keys(item).forEach(key=>{
        if ((item[key]==='' || item[key]==null) && previous[key]!=='' && previous[key]!=null) item[key]=previous[key];
      });
    }
    byId.set(item.id,item);
  });
  const saved = Array.from(byId.values());
  if (saved.length>maxItems) throw new Error('catalog_items_invalid');
  sheet.getRange(1,1,Math.max(1,sheet.getLastRow()),2).clearContent();
  sheet.getRange(1,1,1,2).setValues([[CATALOGO_MARKER,type]]);
  if (saved.length) {
    sheet.getRange(2,1,saved.length,2).setNumberFormat('@');
    sheet.getRange(2,1,saved.length,2).setValues(saved.map(item=>[item.id,JSON.stringify(item)]));
  }
  return {catalogType:type,items:saved};
}

function imagenCatalogo_(assetId) {
  const id = text_(assetId,120);
  if (!/^[\w-]{10,120}$/.test(id)) throw new Error('catalog_image_not_found');
  const reference = 'catalogasset:'+id;
  const catalogs = listarCatalogos_();
  if (![...catalogs.ciudades,...catalogs.actividades].some(item=>item.imagen===reference)) {
    throw new Error('catalog_image_not_found');
  }
  const file = DriveApp.getFileById(id);
  const folderId = portalFolder_().getId();
  const parents = file.getParents();
  let isCatalogAsset = false;
  while (parents.hasNext()) if (parents.next().getId()===folderId) isCatalogAsset=true;
  if (!isCatalogAsset) throw new Error('catalog_image_not_found');
  const blob = file.getBlob();
  const mime = blob.getContentType() || 'image/jpeg';
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) throw new Error('catalog_image_not_found');
  return {image:`data:${mime};base64,${Utilities.base64Encode(blob.getBytes())}`};
}

function setupPortalBackend() {
  let folderId = PORTAL_PROPERTIES.getProperty('PORTAL_DRIVE_FOLDER_ID');
  if (!folderId) {
    const folder = DriveApp.createFolder('Sol & Travel · Imágenes privadas de itinerarios');
    folderId = folder.getId();
    PORTAL_PROPERTIES.setProperty('PORTAL_DRIVE_FOLDER_ID',folderId);
    Logger.log('Carpeta privada de imágenes: '+folder.getUrl());
  }
  return {folderId};
}

/* ---------- Recursos web (fotos del sitio) en Google Drive ----------
 * Jerarquía dentro de la carpeta "Sol & Travel - Recursos web":
 *   portada/                 fotos del carrusel de la portada (se muestran por orden de nombre)
 *   mapa/<ciudad>/           fotos de cada ciudad del mapa de Japón
 *                            (sapporo, tokio, kanazawa, kioto, osaka, nara, hiroshima, fukuoka)
 *   equipo/                  base, ana y alex (la extensión da igual) para "Sobre nosotros"
 * Basta con subir o quitar archivos en Drive: la web los lee sola (caché de 5 minutos).
 */
function setupSiteAssets() {
  let folder = null;
  const savedId = PORTAL_PROPERTIES.getProperty(SITE_ASSETS_FOLDER_PROPERTY);
  if (savedId) {
    try { folder = DriveApp.getFolderById(savedId); } catch (_) { folder = null; }
  }
  if (!folder) {
    folder = DriveApp.createFolder(SITE_ASSETS_FOLDER_NAME);
    PORTAL_PROPERTIES.setProperty(SITE_ASSETS_FOLDER_PROPERTY,folder.getId());
  }
  const portada = asegurarSubcarpeta_(folder,'portada');
  const equipo = asegurarSubcarpeta_(folder,'equipo');
  const mapa = asegurarSubcarpeta_(folder,'mapa');
  SITE_ASSETS_CITIES.forEach(city=>asegurarSubcarpeta_(mapa,city));
  // Los archivos heredan este permiso: cualquiera con el enlace puede VER las fotos.
  // Editar sigue limitado a quienes compartas la carpeta como "Editor".
  folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW);
  CacheService.getScriptCache().remove(SITE_ASSETS_CACHE_KEY);
  Logger.log('Carpeta de recursos web: '+folder.getUrl());
  return {folderId:folder.getId(),url:folder.getUrl(),portada:portada.getId(),equipo:equipo.getId()};
}

function limpiarCacheImagenesSitio() {
  CacheService.getScriptCache().remove(SITE_ASSETS_CACHE_KEY);
  return 'Caché de imágenes del sitio vaciada.';
}

function nombreSitio_(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
}

function asegurarSubcarpeta_(parent,name) {
  const found = subcarpetaSitio_(parent,name);
  return found || parent.createFolder(name);
}

function subcarpetaSitio_(parent,name) {
  const wanted = nombreSitio_(name);
  const folders = parent.getFolders();
  while (folders.hasNext()) {
    const folder = folders.next();
    if (nombreSitio_(folder.getName())===wanted) return folder;
  }
  return null;
}

function urlImagenSitio_(fileId,width) {
  return 'https://drive.google.com/thumbnail?id='+encodeURIComponent(fileId)+'&sz=w'+width;
}

function archivosImagenSitio_(folder,limit) {
  const items = [];
  const files = folder.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.getMimeType())) continue;
    items.push({id:file.getId(),name:file.getName()});
  }
  items.sort((a,b)=>a.name.localeCompare(b.name,'es',{numeric:true,sensitivity:'base'}));
  return items.slice(0,limit);
}

function listarImagenesSitio_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(SITE_ASSETS_CACHE_KEY);
  if (cached) return JSON.parse(cached);

  const rootId = PORTAL_PROPERTIES.getProperty(SITE_ASSETS_FOLDER_PROPERTY);
  if (!rootId) throw new Error('site_assets_setup_required');
  const root = DriveApp.getFolderById(rootId);
  const result = {portada:[],mapa:{},equipo:{}};

  const portada = subcarpetaSitio_(root,'portada');
  if (portada) result.portada = archivosImagenSitio_(portada,40).map(file=>urlImagenSitio_(file.id,1600));

  const mapa = subcarpetaSitio_(root,'mapa');
  if (mapa) {
    const cities = mapa.getFolders();
    while (cities.hasNext()) {
      const city = cities.next();
      const key = nombreSitio_(city.getName());
      if (!/^[a-z0-9-]{2,40}$/.test(key)) continue;
      const urls = archivosImagenSitio_(city,9).map(file=>urlImagenSitio_(file.id,1200));
      if (urls.length) result.mapa[key] = urls;
    }
  }

  const equipo = subcarpetaSitio_(root,'equipo');
  if (equipo) {
    archivosImagenSitio_(equipo,20).forEach(file=>{
      const key = nombreSitio_(file.name.replace(/\.[^.]+$/,''));
      if (['base','ana','alex'].indexOf(key)>=0 && !result.equipo[key]) result.equipo[key] = urlImagenSitio_(file.id,2000);
    });
  }

  cache.put(SITE_ASSETS_CACHE_KEY,JSON.stringify(result),SITE_ASSETS_CACHE_SECONDS);
  return result;
}

function ultimosVideosYoutube_() {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'youtube-latest-videos-v1';
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const apiKey = PORTAL_PROPERTIES.getProperty(YOUTUBE_API_KEY_PROPERTY);
  if (!apiKey) throw new Error('youtube_api_not_configured');

  const playlistId = 'UUGUFw07IeIvmA_atqf-0CMw';
  const url = 'https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=3&playlistId=' +
    encodeURIComponent(playlistId) + '&key=' + encodeURIComponent(apiKey);
  const response = UrlFetchApp.fetch(url,{muteHttpExceptions:true});
  if (response.getResponseCode() !== 200) throw new Error('youtube_api_error');

  const data = JSON.parse(response.getContentText());
  if (!data || !Array.isArray(data.items)) throw new Error('youtube_api_invalid_response');
  const items = data.items.map(item => ({
    title:String(item && item.snippet && item.snippet.title || '').slice(0,200),
    videoId:String(item && item.snippet && item.snippet.resourceId && item.snippet.resourceId.videoId || '')
  })).filter(item => item.title && /^[A-Za-z0-9_-]{11}$/.test(item.videoId));
  cache.put(cacheKey,JSON.stringify(items),3600);
  return items;
}

function portalFolder_() {
  const id = PORTAL_PROPERTIES.getProperty('PORTAL_DRIVE_FOLDER_ID');
  if (!id) throw new Error('setup_required');
  return DriveApp.getFolderById(id);
}

function autorizarPortal_(portal,password) {
  if (!portal || !portal.active || !portal.expiresAt || Date.parse(portal.expiresAt)<Date.now()) throw new Error('invalid_access');
  const cache = CacheService.getScriptCache();
  const cacheKey = 'portal-fail-'+portal.slug;
  const attempts = Number(cache.get(cacheKey) || 0);
  if (attempts>=8) throw new Error('too_many_attempts');
  const supplied = String(password || '').replace(/\s+/g,'').toLowerCase();
  if (!supplied || passwordHash_(portal.passwordSalt,supplied)!==portal.passwordHash) {
    cache.put(cacheKey,String(attempts+1),600);
    throw new Error('invalid_password');
  }
  cache.remove(cacheKey);
}

function requireAdmin_(token) {
  const expected = PORTAL_PROPERTIES.getProperty(PORTAL_ADMIN_PROPERTY);
  if (!expected) throw new Error('admin_token_not_configured');
  if (!token || String(token)!==expected) throw new Error('unauthorized');
}

function storeInlineImages_(value,folder,assets) {
  if (typeof value==='string') {
    const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(value);
    if (!match) return value;
    const bytes = Utilities.base64Decode(match[2]);
    if (bytes.length>8*1024*1024) throw new Error('image_too_large');
    const ext = match[1].toLowerCase()==='png'?'png':match[1].toLowerCase()==='webp'?'webp':'jpg';
    const mime = ext==='jpg'?'image/jpeg':'image/'+ext;
    const hash = digestHex_(bytes);
    const name = 'asset-'+hash+'.'+ext;
    const matches = folder.getFilesByName(name);
    const file = matches.hasNext()?matches.next():folder.createFile(Utilities.newBlob(bytes,mime,name));
    assets.push(file.getId());
    return 'portalasset:'+file.getId();
  }
  if (Array.isArray(value)) return value.map(item=>storeInlineImages_(item,folder,assets));
  if (value && typeof value==='object') Object.keys(value).forEach(key=>{value[key]=storeInlineImages_(value[key],folder,assets);});
  return value;
}

function projectTrip_(source) {
  const list = (value,limit,mapper)=>Array.isArray(value)?value.slice(0,limit).map(mapper):[];
  const stayById = new Map((source.ciudades || []).map(city=>[String(city.id || ''),String(city.nombre || '')]));
  return {
    schema:1,cliente:text_(source.cliente,140),destino:text_(source.destino,180),fechaInicio:date_(source.fechaInicio),fechaFin:date_(source.fechaFin),
    ciudades:list(source.ciudades,40,city=>{
      const latitud=coordinate_(city.latitud,-90,90),longitud=coordinate_(city.longitud,-180,180);
      const savedMap=city.mapa && typeof city.mapa==='object' ? city.mapa : {};
      const mapLat=coordinate_(savedMap.centroLatitud,-90,90),mapLon=coordinate_(savedMap.centroLongitud,-180,180);
      const zoomValue=savedMap.zoom==='' || savedMap.zoom==null ? NaN : Number(savedMap.zoom);
      return {id:text_(city.id,100),nombre:text_(city.nombre,140),region:text_(city.region,140),pais:text_(city.pais,100),
        latitud,longitud,mapa:{proveedor:'OpenStreetMap',centroLatitud:mapLat!==''?mapLat:latitud,centroLongitud:mapLon!==''?mapLon:longitud,
          zoom:Number.isFinite(zoomValue)?Math.max(9,Math.min(16,Math.round(zoomValue))):12},
        enlace:url_(city.enlace),imagen:image_(city.imagen),lugarEmblematico:text_(city.lugarEmblematico,180),
        descripcionMapa:text_(city.descripcionMapa,700),notas:text_(city.notas,1200),fechaLlegada:date_(city.fechaLlegada),
        fechaSalida:date_(city.fechaSalida),notasViaje:text_(city.notasViaje,1200)};
    }),
    actividades:list(source.actividades,180,activity=>({id:text_(activity.id,100),nombre:text_(activity.nombre,180),ciudadId:text_(activity.ciudadId,100),
      ciudad:text_(activity.ciudad || stayById.get(String(activity.estanciaId || '')),140),estanciaId:text_(activity.estanciaId,100),zona:text_(activity.zona,140),
      lugar:text_(activity.lugar,240),latitud:coordinate_(activity.latitud,-90,90),longitud:coordinate_(activity.longitud,-180,180),
      mapLatitud:coordinate_(activity.mapLatitud,-90,90),mapLongitud:coordinate_(activity.mapLongitud,-180,180),mapGeoApproximate:activity.mapGeoApproximate===true,
      fecha:date_(activity.fecha),hora:time_(activity.hora),imagen:image_(activity.imagen),enlace:url_(activity.enlace),enlaceLabel:text_(activity.enlaceLabel,100),
      descripcion:text_(activity.descripcion,5000),notasViaje:text_(activity.notasViaje,1800),precio:text_(activity.precio,80)})),
    tramos:list(source.tramos,80,leg=>({id:text_(leg.id,100),origen:text_(leg.origen,140) || stayById.get(String(leg.origenEstanciaId || '')) || '',
      destino:text_(leg.destino,140) || stayById.get(String(leg.destinoEstanciaId || '')) || '',tipo:text_(leg.tipo,40),servicio:text_(leg.servicio,120),fecha:date_(leg.fecha),
      duracion:text_(leg.duracion,100),enlace:url_(leg.enlace),notasViaje:text_(leg.notasViaje,1200)})),
    vuelos:list(source.vuelos,30,flight=>({aerolinea:text_(flight.aerolinea,140),numero:text_(flight.numero,80),origen:text_(flight.origen,140),destino:text_(flight.destino,140),
      fecha:date_(flight.fecha),horaSalida:time_(flight.horaSalida),horaLlegada:time_(flight.horaLlegada),terminal:text_(flight.terminal,80),equipaje:text_(flight.equipaje,180),
      codigoReserva:text_(flight.codigoReserva || flight.localizador,80),enlace:url_(flight.enlace),grupo:text_(flight.grupo,140)})),
    hoteles:list(source.hoteles,40,hotel=>({nombre:text_(hotel.nombre,180),ciudad:text_(hotel.ciudad,140),direccion:text_(hotel.direccion,300),telefono:text_(hotel.telefono,100),
      habitacion:text_(hotel.habitacion,140),codigoReserva:text_(hotel.codigoReserva || hotel.confirmacion,100),checkin:date_(hotel.checkin),checkout:date_(hotel.checkout),enlace:url_(hotel.enlace),
      grupo:text_(hotel.grupo,140)}))
  };
}

/* ---------- Importa las respuestas de Google Forms a "Reservas" ---------- */
function norm(t) { return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim(); }

function hojaRespuestas() {
  return SpreadsheetApp.getActive().getSheets().find(sheet=>sheet.getName()!==HOJA_RESERVAS && sheet.getLastRow()>=1 &&
    /marca temporal|timestamp/.test(norm(sheet.getRange(1,1).getValue())));
}

function sincronizarSolicitudes(sheet) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return;
  try {
    sincronizarSolicitudesBajoBloqueo_(sheet);
  } finally {
    lock.releaseLock();
  }
}

function sincronizarSolicitudesBajoBloqueo_(sheet) {
  const responseSheet = hojaRespuestas();
  if (!responseSheet || responseSheet.getLastRow()<2) return;
  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  const values = responseSheet.getDataRange().getValues();
  const headers = values[0].map(norm);
  const col = (...keys)=>headers.findIndex(value=>keys.some(key=>value.includes(key)));
  const ix = {ts:col('marca temporal','timestamp'),nombre:col('nombre'),email:col('correo','email'),tel:col('telefono','whatsapp'),
    fecha:col('cuando viajas'),dur:col('cuanto tiempo'),tipo:col('tipo de viaje'),ayuda:col('como te gustaria'),zona:col('zona horaria'),msg:col('algo mas')};
  const txt = (row,index,format)=>{
    if (index<0) return '';
    const value=row[index];
    if (value instanceof Date) return Utilities.formatDate(value,tz,value.getFullYear()<1950?'HH:mm':(format || 'yyyy-MM-dd'));
    return String(value==null?'':value).trim();
  };
  const last = sheet.getLastRow();
  const keys = new Set(last>1?sheet.getRange(2,7,last-1,1).getValues().map(row=>String(row[0])).filter(Boolean):[]);
  const deletedSheet = SpreadsheetApp.getActive().getSheetByName(HOJA_SOLICITUDES_ELIMINADAS);
  if (deletedSheet && deletedSheet.getLastRow()>1) {
    deletedSheet.getRange(2,1,deletedSheet.getLastRow()-1,1).getValues().forEach(row=>keys.add(String(row[0])));
  }
  const newRows=[];
  values.slice(1).forEach(row=>{
    const ts=row[ix.ts];
    const key=(ts instanceof Date?ts.getTime():String(ts))+'|'+txt(row,ix.email).toLowerCase();
    if (keys.has(key) || keys.has(digestHex_(key))) return;
    keys.add(key);
    const received=ts instanceof Date?Utilities.formatDate(ts,tz,'dd/MM/yyyy HH:mm'):String(ts);
    const reservation={cliente:{nombre:txt(row,ix.nombre)||'Sin nombre',email:txt(row,ix.email),telefono:txt(row,ix.tel)},destino:'Japón',
      fechaInicio:/^\d{4}-\d{2}-\d{2}$/.test(txt(row,ix.fecha))?txt(row,ix.fecha):'',fechaFin:'',estado:'solicitado',precioTotal:0,pagado:0,
      notas:txt(row,ix.msg),seguroViaje:'no',seguroDetalle:'',vuelos:[],hoteles:[],ciudades:[],actividades:[],creadoEn:ts instanceof Date?ts.toISOString():new Date().toISOString(),
      solicitud:{origen:'web',clave:key,recibida:received,fechaViaje:txt(row,ix.fecha),duracion:txt(row,ix.dur),tipoViaje:txt(row,ix.tipo),
        ayuda:txt(row,ix.ayuda),zonaHoraria:txt(row,ix.zona),mensaje:txt(row,ix.msg)}};
    const id=Utilities.getUuid();
    newRows.push(fila(reservation,id));
  });
  if (newRows.length) {
    sheet.getRange(sheet.getLastRow()+1,1,newRows.length,8).setValues(newRows);
    newRows.forEach(row=>asegurarHojaViaje_(row[0],JSON.parse(row[5])));
  }
}

/* ---------- Helpers seguros compartidos por el portal ---------- */
function passwordHash_(salt,password) { return digestHex_(String(salt)+'|'+String(password)); }
function digestHex_(value) {
  // Apps Script acepta bytes sin charset y texto con charset; no mezclar firmas.
  const bytes=typeof value==='string'
    ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,value,Utilities.Charset.UTF_8)
    : Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,value);
  return bytes.map(byte=>('0'+(byte&255).toString(16)).slice(-2)).join('');
}
function laterExpiry_(existing,tripEnd) {
  const baseline=Date.now()+540*86400000;
  const fromTrip=/^\d{4}-\d{2}-\d{2}$/.test(tripEnd || '')?Date.parse(tripEnd+'T00:00:00Z')+365*86400000:0;
  return new Date(Math.max(baseline,fromTrip,Date.parse(existing || '') || 0)).toISOString();
}
function coordinate_(value,min,max) {
  if (value==='' || value==null) return '';
  const number=Number(value);
  return Number.isFinite(number) && number>=min && number<=max?number:'';
}
function date_(value) { return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))?String(value):''; }
function time_(value) { return /^\d{1,2}:\d{2}$/.test(String(value || ''))?String(value):''; }
function text_(value,max) { return String(value==null?'':value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').trim().slice(0,max); }
function url_(value) { const result=text_(value,1800); return /^https?:\/\//i.test(result)?result:''; }
function image_(value) {
  const result=String(value || '');
  if (/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(result) || /^https?:\/\//i.test(result)) return result;
  return /^(?!\/\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/.test(result)?result:'';
}
function parseArray_(value) { try { const result=JSON.parse(String(value || '[]')); return Array.isArray(result)?result:[]; } catch (_) { return []; } }
