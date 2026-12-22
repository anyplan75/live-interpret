const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("getChurch uses getReadable for owner fields so church login survives 401", () => {
  const src = fs.readFileSync(path.join(root, "broadcast/lib/firebase.js"), "utf8");
  assert.match(src, /function getReadable\(/);
  assert.match(src, /getReadable\(`churches\/\$\{id\}\/createdAt`/);
  assert.match(src, /getReadable\(`churches\/\$\{id\}\/glossary`/);
  assert.match(src, /getReadable\(`churches\/\$\{id\}\/model`/);
  assert.match(src, /getReadable\(`churches\/\$\{id\}\/account`/);
  assert.match(src, /permission denied/);
});

test("createdAt rules allow the church account to read", () => {
  const rules = JSON.parse(fs.readFileSync(path.join(root, "firebase/live-interpret.rules.json"), "utf8"));
  const createdAt = rules["live-interpret"].churches.$churchId.createdAt;
  assert.match(createdAt[".read"], /account\/uid/);
  assert.match(createdAt[".write"], /admin\/uid/);
  assert.doesNotMatch(createdAt[".write"], /account\/uid/);
});

test("church:current soft-fails owner-only reads after login", () => {
  const main = fs.readFileSync(path.join(root, "broadcast/main.js"), "utf8");
  const start = main.indexOf('ipcMain.handle("church:current"');
  const end = main.indexOf("ipcMain.handle(", start + 1);
  const body = main.slice(start, end > start ? end : undefined);
  assert.match(body, /listPreachers/);
  assert.match(body, /catch \(_\) \{\s*preachers = \[\]/);
  assert.match(body, /live\/settings/);
});

test("signIn refuses an empty web API key before calling Identity Toolkit", () => {
  const src = fs.readFileSync(path.join(root, "broadcast/lib/google-auth.js"), "utf8");
  assert.match(src, /웹 접속 키가 없습니다/);
  assert.match(src, /apiKey\.trim\(\)/);
});

test("desktop workflow passes FIREBASE_API_KEY into electron-builder", () => {
  const yml = fs.readFileSync(path.join(root, ".github/workflows/desktop.yml"), "utf8");
  assert.match(yml, /FIREBASE_API_KEY:\s*\$\{\{\s*secrets\.FIREBASE_API_KEY\s*\}\}/);
});
