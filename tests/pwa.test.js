const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("PWA public and admin manifests use independent launch identities", () => {
  const publicManifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  const adminManifest = JSON.parse(fs.readFileSync(path.join(root, "manifest-admin.webmanifest"), "utf8"));

  assert.equal(publicManifest.id, "/index.html");
  assert.equal(publicManifest.start_url, "/index.html");
  assert.equal(publicManifest.scope, "/");

  assert.equal(adminManifest.id, "/admin.html");
  assert.equal(adminManifest.start_url, "/admin.html");
  assert.equal(adminManifest.scope, "/admin.html");
});

test("public and admin pages link their corresponding manifests", () => {
  const publicPage = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const adminPage = fs.readFileSync(path.join(root, "admin.html"), "utf8");

  assert.match(publicPage, /<link rel="manifest" href="(?:\.\/)?manifest\.webmanifest">/);
  assert.match(adminPage, /<link rel="manifest" href="\/manifest-admin\.webmanifest">/);
});

test("admin page keeps authentication checks and PWA route is direct", () => {
  const adminPage = fs.readFileSync(path.join(root, "admin.html"), "utf8");
  const backend = fs.readFileSync(path.join(root, "portal-backend.gs"), "utf8");
  const reviewsBackend = fs.readFileSync(path.join(root, "reviews-backend.gs"), "utf8");
  assert.match(adminPage, /id="login"/);
  assert.match(adminPage, /id="loginForm"/);
  assert.match(backend, /requireAdmin_\(req\.token\)/);
  assert.doesNotMatch(backend, /CLAVE_ADMIN|AIza/);
  assert.match(backend, /PORTAL_ADMIN_TOKEN/);
  assert.match(reviewsBackend, /requireReviewAdmin_/);
  assert.doesNotMatch(adminPage, /pwaInstallButton|beforeinstallprompt|Descargar aplicación/);
});
