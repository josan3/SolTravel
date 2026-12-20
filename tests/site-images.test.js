const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = name => fs.readFileSync(path.join(root, name), "utf8");

test("las fotos del sitio ya no viven en el repositorio", () => {
  ["portada", "img/Tokyo", "img/Wakayama"].forEach(dir =>
    assert.equal(fs.existsSync(path.join(root, dir)), false, `${dir} debe estar en Drive`));
  const index = read("index.html");
  assert.doesNotMatch(index, /data:image\/(png|webp|jpe?g);base64/);
  assert.doesNotMatch(index, /['"`]portada\//);
  assert.doesNotMatch(read("portal-page.js"), /portada\/\$\{/);
});

test("index y portal cargan site-images.js antes de usarlo", () => {
  const index = read("index.html");
  assert.ok(index.indexOf("site-images.js") < index.indexOf("SolSiteImages.load"));
  assert.match(read("viaje.html"), /<script src="site-images\.js"><\/script>/);
});

test("el backend sirve siteImages sin clave de administrador y crea la jerarquía", () => {
  const backend = read("portal-backend.gs");
  const publicIdx = backend.indexOf("req.action === 'siteImages'");
  assert.ok(publicIdx > 0 && publicIdx < backend.indexOf("requireAdmin_(req.token)"));
  assert.match(backend, /function setupSiteAssets\(\)/);
  ["portada", "equipo", "mapa"].forEach(name => assert.ok(backend.includes(`'${name}'`)));
  ["sapporo", "tokio", "kanazawa", "kioto", "osaka", "nara", "hiroshima", "fukuoka"].forEach(city =>
    assert.ok(backend.includes(`'${city}'`), city));
  // las ciudades del backend deben coincidir con las del mapa del index
  const ids = [...read("index.html").matchAll(/^\s{4}(\w+):\{name:'/gm)].map(match => match[1]).sort();
  const cities = /SITE_ASSETS_CITIES = \[([^\]]+)\]/.exec(backend)[1].match(/'(\w+)'/g).map(c => c.slice(1, -1)).sort();
  assert.deepEqual(cities, ids);
});

function loadClient({fetchImpl, stored} = {}) {
  const store = new Map(stored ? [["sol-site-images-v1", JSON.stringify(stored)]] : []);
  const sandbox = {
    window: {SOL_PORTAL_CONFIG: {defaultApiUrl: "https://script.google.com/macros/s/x/exec"}},
    localStorage: {getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value)},
    fetch: fetchImpl, URL, console: {warn() {}}, Date, JSON, Promise
  };
  vm.runInNewContext(read("site-images.js"), sandbox);
  return sandbox.window.SolSiteImages;
}

const ok = id => `https://drive.google.com/thumbnail?id=${id}&sz=w1600`;
const reply = images => async () => ({ok: true, text: async () => JSON.stringify({ok: true, images})});

test("el cliente solo acepta miniaturas de Drive", async () => {
  const client = loadClient({fetchImpl: reply({
    portada: [ok("AAAAAAAAAAAA"), "https://evil.example/x.png", "javascript:alert(1)"],
    mapa: {kioto: [ok("BBBBBBBBBBBB"), "https://drive.google.com/uc?id=BBBBBBBBBBBB"], osaka: ["http://x.y/z.png"]},
    equipo: {base: ok("CCCCCCCCCCCC"), ana: "https://evil.example/a.png"}
  })});
  const images = JSON.parse(JSON.stringify(await client.load()));
  assert.deepEqual(images.portada, [ok("AAAAAAAAAAAA")]);
  assert.deepEqual(images.mapa, {kioto: [ok("BBBBBBBBBBBB")]});
  assert.deepEqual(images.equipo, {base: ok("CCCCCCCCCCCC")});
});

test("si Drive falla usa la última copia guardada o devuelve null", async () => {
  const stored = {timestamp: 1, images: {portada: [ok("AAAAAAAAAAAA")], mapa: {}, equipo: {}}};
  const stale = loadClient({stored, fetchImpl: async () => { throw new Error("sin red"); }});
  assert.deepEqual(JSON.parse(JSON.stringify((await stale.load()).portada)), [ok("AAAAAAAAAAAA")]);
  const none = loadClient({fetchImpl: async () => { throw new Error("sin red"); }});
  assert.equal(await none.load(), null);
});
