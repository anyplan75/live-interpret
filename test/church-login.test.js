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
