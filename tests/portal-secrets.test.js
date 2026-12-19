const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const backendSource = fs.readFileSync(path.join(root, 'portal-backend.gs'), 'utf8');

function createBackendContext({ properties = {}, fetchResponse } = {}) {
  const cacheEntries = new Map();
  let fetchCount = 0;
  const context = vm.createContext({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => properties[key] || null
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: key => cacheEntries.get(key) || null,
        put: (key, value) => cacheEntries.set(key, value)
      })
    },
    UrlFetchApp: {
      fetch: () => {
        fetchCount += 1;
        return fetchResponse;
      }
    }
  });
  vm.runInContext(backendSource, context);
  return { context, getFetchCount: () => fetchCount };
}

test('portal admin authentication uses the configured script property', () => {
  const unconfigured = createBackendContext();
  assert.throws(() => unconfigured.context.requireAdmin_('any-token'), /admin_token_not_configured/);

  const configured = createBackendContext({ properties: { PORTAL_ADMIN_TOKEN: 'a-long-test-token' } });
  assert.throws(() => configured.context.requireAdmin_('wrong-token'), /unauthorized/);
  assert.doesNotThrow(() => configured.context.requireAdmin_('a-long-test-token'));
});

test('YouTube videos use the server-side key and cached public results', () => {
  const response = {
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({
      items: [{ snippet: { title: 'Test video', resourceId: { videoId: 'abcdefghijk' } } }]
    })
  };
  const { context, getFetchCount } = createBackendContext({
    properties: { YOUTUBE_API_KEY: 'test-api-key' },
    fetchResponse: response
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(context.ultimosVideosYoutube_())),
    [{ title: 'Test video', videoId: 'abcdefghijk' }]
  );
  assert.equal(context.ultimosVideosYoutube_().length, 1);
  assert.equal(getFetchCount(), 1);
});

test('public pages do not embed the YouTube key and call the backend proxy', () => {
  for (const name of ['index.html', 'antiguo.html', 'antiguo2.html']) {
    const html = fs.readFileSync(path.join(root, name), 'utf8');
    assert.doesNotMatch(html, /AIza[A-Za-z0-9_-]{20,}/, `${name} must not contain a Google API key`);

    const videoScript = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
      .map(match => match[1])
      .find(source => source.includes('async function cargarUltimosVideos'));
    assert.ok(videoScript, `${name} must contain its video loader`);
    assert.match(videoScript, /action:'listYoutubeVideos'/);
    assert.doesNotThrow(() => new vm.Script(videoScript, { filename: name }));
  }
});
