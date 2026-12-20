const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("platform webApiKey rules allow public read and admin write", () => {
  const rules = JSON.parse(fs.readFileSync(path.join(root, "firebase/live-interpret.rules.json"), "utf8"));
  const web = rules["live-interpret"].platform.webApiKey;
  assert.equal(web[".read"], true);
  assert.match(web[".write"], /admin\/uid/);
  assert.match(web[".validate"], /AIza/);
});

test("desk shows a clear message when the web API key is missing", () => {
  const src = fs.readFileSync(path.join(root, "docs/js/desk-client.js"), "utf8");
  assert.match(src, /웹 접속 키를 아직 받지 못했습니다/);
});

test("desk page cache-busts phone-firebase-env after web key fallback", () => {
  const html = fs.readFileSync(path.join(root, "docs/desk/index.html"), "utf8");
  assert.match(html, /phone-firebase-env\.js\?v=20261220a/);
  assert.match(html, /desk-client\.js\?v=20261220a/);
});
