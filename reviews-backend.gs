/**
 * Sol & Travel · backend de valoraciones
 *
 * Public submissions are added as pending. The admin panel can read pending
 * reviews and approve them with the same key used by the reservations panel.
 * Bind this script to the reviews spreadsheet and deploy it as a web app.
 *
 * Configure the Script Property REVIEW_ADMIN_TOKEN with the admin key used in
 * the reservations panel. Uploaded photos remain private until approval.
 * The script appends Foto, ID and Fecha columns after the four original
 * columns when they are missing.
 */
const COL_NOMBRE = 'Nombre';
const COL_TEXTO = 'Valoración';
const COL_PUNTUACION = 'Puntuación';
const COL_APROBADO = 'Aprobado';
const COL_FOTO = 'Foto';
const COL_ID = 'ID';
const COL_FECHA = 'Fecha';
const REVIEW_ADMIN_PROPERTY = 'REVIEW_ADMIN_TOKEN';
const REVIEW_FOLDER_PROPERTY = 'REVIEW_UPLOAD_FOLDER_ID';
const MAX_NAME_LENGTH = 100;
const MAX_REVIEW_LENGTH = 3000;
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const BASE_HEADERS = [COL_NOMBRE, COL_TEXTO, COL_PUNTUACION, COL_APROBADO];
const EXTRA_HEADERS = [COL_FOTO, COL_ID, COL_FECHA];

function doPost(e) {
  try {
    const request = JSON.parse(e && e.postData && e.postData.contents || '{}');
    const action = request.action || 'submitReview';

    if (action === 'submitReview') {
      return jsonResponse({ ok: true, id: submitReview_(request) });
    }

    requireReviewAdmin_(request.token);
    if (action === 'listPendingReviews') {
      return jsonResponse({ ok: true, reviews: listPendingReviews_() });
    }
    if (action === 'getReviewPhoto') {
      return jsonResponse({ ok: true, ...getReviewPhoto_(request.reviewId) });
    }
    if (action === 'approveReview') {
      return jsonResponse({ ok: true, ...approveReview_(request.reviewId) });
    }
    return jsonResponse({ ok: false, error: 'unknown_action' });
  } catch (error) {
    return jsonResponse({ ok: false, error: String(error && error.message || error) });
  }
}

function doGet(e) {
  if (e && e.parameter && e.parameter.health === '1') {
    return jsonResponse({ ok: true, apiVersion: 2 });
  }
  try {
    return jsonResponse({ apiVersion: 2, reviews: approvedReviews_() });
  } catch (error) {
    return jsonResponse({ error: String(error && error.message || error) });
  }
}

function submitReview_(request) {
  const name = String(request.nombre || '').trim();
  const text = String(request.opinion || '').trim();
  const rating = Number(request.valoracion);
  if (!name || name.length > MAX_NAME_LENGTH) throw new Error('invalid_name');
  if (!text || text.length > MAX_REVIEW_LENGTH) throw new Error('invalid_review');
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error('invalid_rating');
  if (request.foto && request.autorizaFoto !== true) throw new Error('photo_consent_required');

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  let photoFile = null;
  try {
    const reviewId = Utilities.getUuid();
    if (request.foto) photoFile = savePrivatePhoto_(request.foto, reviewId);
    const sheetInfo = reviewSheet_();
    const values = {};
    values[COL_NOMBRE] = name;
    values[COL_TEXTO] = text;
    values[COL_PUNTUACION] = rating;
    values[COL_APROBADO] = false;
    values[COL_FOTO] = photoFile ? photoFile.getId() : '';
    values[COL_ID] = reviewId;
    values[COL_FECHA] = new Date();
    sheetInfo.sheet.appendRow(sheetInfo.headers.map(header => values[header] == null ? '' : values[header]));
    return reviewId;
  } catch (error) {
    if (photoFile) {
      try {
        photoFile.setTrashed(true);
      } catch (cleanupError) {
        console.error('Could not remove review photo after failed submission', cleanupError);
      }
    }
    throw error;
  } finally {
    lock.releaseLock();
  }
}

function approvedReviews_() {
  const info = reviewSheet_();
  const rows = info.sheet.getDataRange().getValues();
  const indexes = headerIndexes_(info.headers);
  return rows.slice(1).filter(row => row[indexes.approved] === true && hasReviewText_(row, indexes))
    .map(row => {
      const photoId = String(row[indexes.photo] || '');
      return {
        plataforma: 'Cliente verificado',
        autor: String(row[indexes.name] || 'Anónimo'),
        valoracion: Number(row[indexes.rating] || 5),
        puntuacion: Number(row[indexes.rating] || 5),
        texto: String(row[indexes.text] || ''),
        foto: photoId ? publicPhotoUrl_(photoId) : ''
      };
    }).reverse();
}

function listPendingReviews_() {
  const info = reviewSheet_();
  const rows = info.sheet.getDataRange().getValues();
  const indexes = headerIndexes_(info.headers);
  return rows.slice(1).filter(row => row[indexes.id] && hasReviewText_(row, indexes) && row[indexes.approved] !== true)
    .map(row => ({
      id: String(row[indexes.id]),
      nombre: String(row[indexes.name] || 'Anónimo'),
      texto: String(row[indexes.text] || ''),
      puntuacion: Number(row[indexes.rating] || 5),
      fecha: dateValue_(row[indexes.date]),
      hasPhoto: !!row[indexes.photo]
    })).reverse();
}

function getReviewPhoto_(reviewId) {
  const row = reviewRow_(reviewId);
  const indexes = headerIndexes_(row.headers);
  const photoId = String(row.values[indexes.photo] || '');
  if (!photoId) throw new Error('photo_not_found');
  const blob = DriveApp.getFileById(photoId).getBlob();
  return {
    mimeType: blob.getContentType(),
    data: Utilities.base64Encode(blob.getBytes())
  };
}

function approveReview_(reviewId) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  let photoFile = null;
  try {
    const row = reviewRow_(reviewId);
    const indexes = headerIndexes_(row.headers);
    if (row.values[indexes.approved] === true) return { alreadyApproved: true };

    const photoId = String(row.values[indexes.photo] || '');
    if (photoId) {
      photoFile = DriveApp.getFileById(photoId);
      photoFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    }
    try {
      row.sheet.getRange(row.rowNumber, indexes.approved + 1).setValue(true);
    } catch (error) {
      if (photoFile) {
        try {
          photoFile.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.VIEW);
        } catch (rollbackError) {
          console.error('Could not restore private sharing for review photo', rollbackError);
        }
      }
      throw error;
    }
    return { alreadyApproved: false };
  } finally {
    lock.releaseLock();
  }
}

function reviewRow_(reviewId) {
  const id = String(reviewId || '').trim();
  if (!id) throw new Error('review_not_found');
  const info = reviewSheet_();
  const indexes = headerIndexes_(info.headers);
  const rows = info.sheet.getDataRange().getValues();
  for (let index = 1; index < rows.length; index++) {
    if (String(rows[index][indexes.id] || '') === id && hasReviewText_(rows[index], indexes)) {
      return { sheet: info.sheet, headers: info.headers, rowNumber: index + 1, values: rows[index] };
    }
  }
  throw new Error('review_not_found');
}

function reviewSheet_() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = spreadsheet && spreadsheet.getSheets()[0];
  if (!sheet) throw new Error('reviews_sheet_not_found');

  let lastColumn = sheet.getLastColumn();
  if (!lastColumn) {
    const headers = BASE_HEADERS.concat(EXTRA_HEADERS);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    lastColumn = headers.length;
  }
  let headers = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0].map(value => String(value).trim());
  if (!BASE_HEADERS.every((header, index) => headers[index] === header)) throw new Error('reviews_headers_invalid');

  EXTRA_HEADERS.forEach(header => {
    if (headers.indexOf(header) === -1) {
      headers.push(header);
      sheet.getRange(1, headers.length).setValue(header);
    }
  });
  assignMissingReviewIds_(sheet, headers);
  return { sheet: sheet, headers: headers };
}

function assignMissingReviewIds_(sheet, headers) {
  const idColumn = headers.indexOf(COL_ID) + 1;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const indexes = headerIndexes_(headers);
  const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const values = rows.map(row => [row[indexes.id] || '']);
  let changed = false;
  rows.forEach((row, index) => {
    if (hasReviewText_(row, indexes) && !values[index][0]) {
      values[index][0] = Utilities.getUuid();
      changed = true;
    }
  });
  if (changed) sheet.getRange(2, idColumn, lastRow - 1, 1).setValues(values);
}

function hasReviewText_(row, indexes) {
  return String(row[indexes.text] || '').trim() !== '';
}

function headerIndexes_(headers) {
  return {
    name: headers.indexOf(COL_NOMBRE),
    text: headers.indexOf(COL_TEXTO),
    rating: headers.indexOf(COL_PUNTUACION),
    approved: headers.indexOf(COL_APROBADO),
    photo: headers.indexOf(COL_FOTO),
    id: headers.indexOf(COL_ID),
    date: headers.indexOf(COL_FECHA)
  };
}

function savePrivatePhoto_(dataUrl, reviewId) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(dataUrl));
  if (!match) throw new Error('invalid_photo');
  if (match[2].length > Math.ceil(MAX_PHOTO_BYTES * 4 / 3) + 4) throw new Error('photo_too_large');
  const bytes = Utilities.base64Decode(match[2]);
  if (bytes.length > MAX_PHOTO_BYTES) throw new Error('photo_too_large');
  const extension = match[1] === 'image/png' ? 'png' : match[1] === 'image/webp' ? 'webp' : 'jpg';
  const blob = Utilities.newBlob(bytes, match[1], 'valoracion-' + reviewId + '.' + extension);
  return reviewUploadFolder_().createFile(blob);
}

function reviewUploadFolder_() {
  const properties = PropertiesService.getScriptProperties();
  const savedId = properties.getProperty(REVIEW_FOLDER_PROPERTY);
  if (savedId) return DriveApp.getFolderById(savedId);
  const folder = DriveApp.createFolder('Sol & Travel - Fotos de valoraciones');
  properties.setProperty(REVIEW_FOLDER_PROPERTY, folder.getId());
  return folder;
}

function setupReviewsBackend() {
  reviewUploadFolder_();
  return 'Acceso de Drive autorizado para las fotos de valoraciones.';
}

function publicPhotoUrl_(fileId) {
  return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(fileId) + '&sz=w1600';
}

function dateValue_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  return String(value || '');
}

function requireReviewAdmin_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty(REVIEW_ADMIN_PROPERTY);
  if (!expected) throw new Error('admin_token_not_configured');
  if (String(token || '') !== expected) throw new Error('unauthorized');
}

function jsonResponse(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
