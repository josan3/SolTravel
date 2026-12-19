const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const vm = require('node:vm');

const backendSource = fs.readFileSync(path.join(__dirname, '..', 'reviews-backend.gs'), 'utf8');

class MockRange {
  constructor(sheet, row, column, rowCount = 1, columnCount = 1) {
    Object.assign(this, { sheet, row, column, rowCount, columnCount });
  }

  getValues() {
    return Array.from({ length: this.rowCount }, (_, rowOffset) =>
      Array.from({ length: this.columnCount }, (_, columnOffset) =>
        this.sheet.rows[this.row - 1 + rowOffset]?.[this.column - 1 + columnOffset] ?? ''
      )
    );
  }

  getDisplayValues() {
    return this.getValues().map(row => row.map(value => String(value ?? '')));
  }

  setValue(value) {
    this.sheet.ensureCell(this.row, this.column);
    this.sheet.rows[this.row - 1][this.column - 1] = value;
    return this;
  }

  setValues(values) {
    values.forEach((row, rowOffset) => {
      row.forEach((value, columnOffset) => {
        this.sheet.ensureCell(this.row + rowOffset, this.column + columnOffset);
        this.sheet.rows[this.row - 1 + rowOffset][this.column - 1 + columnOffset] = value;
      });
    });
    return this;
  }
}

class MockSheet {
  constructor(headers = ['Nombre', 'Valoración', 'Puntuación', 'Aprobado']) {
    this.rows = [headers];
  }

  ensureCell(row, column) {
    while (this.rows.length < row) this.rows.push([]);
    while (this.rows[row - 1].length < column) this.rows[row - 1].push('');
  }

  getLastColumn() {
    return Math.max(0, ...this.rows.map(row => row.length));
  }

  getLastRow() {
    return this.rows.length;
  }

  getRange(row, column, rowCount = 1, columnCount = 1) {
    return new MockRange(this, row, column, rowCount, columnCount);
  }

  getDataRange() {
    return this.getRange(1, 1, this.getLastRow(), this.getLastColumn());
  }

  appendRow(row) {
    this.rows.push(row.slice());
  }
}

function createBackend({ adminToken = 'test-admin-key', headers } = {}) {
  let uuid = 0;
  const sheet = new MockSheet(headers);
  const driveFiles = {};
  const properties = { REVIEW_ADMIN_TOKEN: adminToken };
  const folder = {
    getId: () => 'test-folder',
    createFile(blob) {
      const file = {
        id: `test-photo-${Object.keys(driveFiles).length + 1}`,
        blob,
        sharing: null,
        getId() {
          return this.id;
        },
        getBlob() {
          return {
            getContentType: () => this.blob.contentType,
            getBytes: () => [1, 2, 3]
          };
        },
        setSharing(access, permission) {
          this.sharing = [access, permission];
        },
        setTrashed(trashed) {
          this.trashed = trashed;
        }
      };
      driveFiles[file.id] = file;
      return file;
    }
  };
  const output = text => ({
    text,
    setMimeType() {
      return this;
    },
    getContent() {
      return this.text;
    }
  });
  const context = vm.createContext({
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheets: () => [sheet] }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => properties[key] || null,
        setProperty: (key, value) => { properties[key] = value; }
      })
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      getUuid: () => `test-review-${++uuid}`,
      base64Decode: () => [1, 2, 3],
      newBlob: (bytes, contentType, name) => ({ bytes, contentType, name }),
      base64Encode: () => 'AQID',
      formatDate: () => '2027-01-01 12:00'
    },
    ContentService: {
      createTextOutput: output,
      MimeType: { JSON: 'application/json' }
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'public', PRIVATE: 'private' },
      Permission: { VIEW: 'view' },
      createFolder: () => folder,
      getFolderById: () => folder,
      getFileById: id => driveFiles[id]
    },
    Session: { getScriptTimeZone: () => 'UTC' }
  });

  vm.runInContext(backendSource, context);
  return {
    sheet,
    driveFiles,
    post(request) {
      const response = context.doPost({ postData: { contents: JSON.stringify(request) } });
      return JSON.parse(response.getContent());
    },
    get(event = {}) {
      return JSON.parse(context.doGet(event).getContent());
    },
    setup() {
      return context.setupReviewsBackend();
    }
  };
}

describe('reviews Apps Script backend', () => {
  it('keeps portal, admin, and review page scripts syntactically valid', () => {
    const scripts = [
      'admin.html',
      'index.html',
      'portal-admin.js',
      'portal-config.js',
      'reviews-frontend.js',
      'solicitar-opinion.html'
    ];

    scripts.forEach(file => {
      const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
      if (!file.endsWith('.html')) {
        new vm.Script(source, { filename: file });
        return;
      }

      for (const match of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/\bsrc\s*=/.test(match[1])) continue;
        const type = /\btype\s*=\s*["']([^"']+)["']/i.exec(match[1]);
        if (type && !/(javascript|ecmascript|module)/i.test(type[1])) continue;
        new vm.Script(match[2], { filename: file });
      }
    });
  });

  it('stores submissions as pending and publishes them only after admin approval', () => {
    const backend = createBackend();
    const submission = backend.post({
      action: 'submitReview',
      nombre: 'Ana',
      opinion: 'Un viaje estupendo',
      valoracion: 5
    });

    assert.equal(submission.ok, true);
    assert.equal(backend.post({ action: 'listPendingReviews', token: 'test-admin-key' }).reviews.length, 1);
    assert.equal(backend.get().reviews.length, 0);

    const approval = backend.post({
      action: 'approveReview',
      token: 'test-admin-key',
      reviewId: submission.id
    });
    assert.equal(approval.ok, true);
    const publicReview = backend.get().reviews[0];
    assert.equal(publicReview.autor, 'Ana');
    assert.equal(publicReview.valoracion, 5);
    assert.equal(publicReview.texto, 'Un viaje estupendo');
  });

  it('requires the admin token and explicit consent for photo submissions', () => {
    const backend = createBackend();
    assert.equal(backend.post({ action: 'listPendingReviews', token: 'wrong-key' }).error, 'unauthorized');
    assert.equal(backend.post({
      action: 'submitReview',
      nombre: 'Ana',
      opinion: 'Con foto',
      valoracion: 5,
      foto: 'data:image/jpeg;base64,AAAA',
      autorizaFoto: false
    }).error, 'photo_consent_required');

    const unconfiguredBackend = createBackend({ adminToken: '' });
    assert.equal(
      unconfiguredBackend.post({ action: 'listPendingReviews', token: 'test-admin-key' }).error,
      'admin_token_not_configured'
    );
  });

  it('rejects review sheets with headers that do not match the required schema', () => {
    const backend = createBackend({ headers: ['Nombre', 'Opinion', 'Puntuacion', 'Aprobado'] });
    assert.equal(
      backend.post({ action: 'listPendingReviews', token: 'test-admin-key' }).error,
      'reviews_headers_invalid'
    );
  });

  it('does not assign IDs or show empty spreadsheet rows as reviews', () => {
    const backend = createBackend();
    const token = 'test-admin-key';
    backend.post({ action: 'listPendingReviews', token });
    backend.sheet.appendRow(['', '', '', false, '', '', '']);
    backend.sheet.appendRow(['', '', '', true, '', '', '']);
    backend.sheet.appendRow(['Ana', '', 5, false, '', '', '']);
    backend.sheet.appendRow(['Ana', 'Pendiente real', 5, false, '', '', '']);
    backend.sheet.appendRow(['Bea', 'Valoración aprobada', 4, true, '', '', '']);

    const pending = backend.post({ action: 'listPendingReviews', token }).reviews;
    const published = backend.get().reviews;

    assert.equal(pending.length, 1);
    assert.equal(pending[0].texto, 'Pendiente real');
    assert.equal(published.length, 1);
    assert.equal(published[0].texto, 'Valoración aprobada');
    assert.equal(backend.sheet.rows[1][5], '');
    assert.equal(backend.sheet.rows[2][5], '');
    assert.equal(backend.sheet.rows[3][5], '');
    assert.notEqual(backend.sheet.rows[4][5], '');
  });

  it('keeps uploaded photos private until approval and exposes them to the admin for review', () => {
    const backend = createBackend();
    const submission = backend.post({
      action: 'submitReview',
      nombre: 'Ana',
      opinion: 'Con foto',
      valoracion: 4,
      foto: 'data:image/jpeg;base64,AAAA',
      autorizaFoto: true
    });
    const photoId = 'test-photo-1';
    const photo = backend.driveFiles[photoId];

    assert.equal(photo.sharing, null);
    assert.equal(backend.post({ action: 'listPendingReviews', token: 'test-admin-key' }).reviews[0].hasPhoto, true);
    assert.deepEqual(backend.post({
      action: 'getReviewPhoto',
      token: 'test-admin-key',
      reviewId: submission.id
    }), { ok: true, mimeType: 'image/jpeg', data: 'AQID' });

    backend.post({
      action: 'approveReview',
      token: 'test-admin-key',
      reviewId: submission.id
    });
    assert.deepEqual(photo.sharing, ['public', 'view']);
    assert.equal(
      backend.get().reviews[0].foto,
      `https://drive.google.com/thumbnail?id=${photoId}&sz=w1600`
    );
  });

  it('initializes the private Drive folder for photo uploads', () => {
    const backend = createBackend();
    assert.match(backend.setup(), /Drive autorizado/);
  });
});
