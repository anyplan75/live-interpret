const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const pkg = require("../package.json");
const secrets = require("../broadcast/lib/secrets");
const { keepUserData } = require("../broadcast/lib/user-data");

const root = path.join(__dirname, "..");

function fakeApp(appData, name, switches = []) {
  const paths = { appData, userData: path.join(appData, name) };
  return {
    name,
    setName(value) { this.name = value; },
    getPath: (key) => paths[key],
    setPath: (key, value) => { paths[key] = value; },
    commandLine: { hasSwitch: (key) => switches.includes(key) },
  };
}

test("a login saved before the rename is still read after it", () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), "li-appdata-"));
  const before = path.join(appData, "live-interpret");
  fs.mkdirSync(before);
  secrets.writeSession(before, { refreshToken: "saved-token", email: "a@example.com", localId: "u1" });
  fs.writeFileSync(path.join(before, "settings.json"), "{}");

  const app = fakeApp(appData, pkg.build.productName);
  keepUserData(app);
  assert.equal(app.getPath("userData"), before);
  assert.equal(secrets.readSession(app.getPath("userData")).refreshToken, "saved-token");
  assert.equal(fs.existsSync(path.join(app.getPath("userData"), "settings.json")), true);
  assert.equal(fs.existsSync(path.join(appData, pkg.build.productName)), false);
  fs.rmSync(appData, { recursive: true, force: true });
});

test("a folder chosen on the command line is respected", () => {
  const app = fakeApp("/appdata", "picked", ["user-data-dir"]);
  keepUserData(app);
  assert.equal(app.getPath("userData"), path.join("/appdata", "picked"));
});

test("the rename keeps every identifier an installed copy depends on", () => {
  assert.equal(pkg.name, "live-interpret");
  assert.equal(pkg.productName, undefined);
  assert.equal(pkg.build.appId, "com.anyplan.live-interpret");
  assert.equal(pkg.build.nsis.guid, undefined);
  assert.equal(pkg.build.win.executableName, "live-interpret");
  assert.equal(pkg.build.publish[0].repo, "live-interpret");
  const main = fs.readFileSync(path.join(root, "broadcast/main.js"), "utf8");
  const pinned = main.indexOf("keepUserData(app);");
  assert.ok(pinned > 0 && pinned < main.indexOf("requestSingleInstanceLock"));
  assert.equal(pkg.build.nsis.include, "build/installer.nsh");
  const nsh = fs.readFileSync(path.join(root, pkg.build.nsis.include), "utf8");
  assert.match(nsh, /!define APP_FILENAME "live-interpret"/);
});

test("people see Smart CAST on every surface", () => {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  assert.equal(pkg.build.nsis.shortcutName, "Smart CAST");
  assert.equal(pkg.build.nsis.uninstallDisplayName, "Smart CAST");
  [pkg.build.mac, pkg.build.mas, pkg.build.win].forEach((target) => {
    assert.match(target.artifactName, /^Smart CAST-/);
  });
  assert.equal((read("ios/LiveInterpret/Info.plist").match(/<string>Smart CAST<\/string>/g) || []).length, 2);
  [
    "broadcast/renderer/studio.html",
    "broadcast/renderer/index.html",
    "settings/renderer/index.html",
    "docs/index.html",
    "docs/viewer/index.html",
    "docs/participant/index.html",
    "docs/desk/index.html",
    "docs/admin.html",
    "docs/face/index.html",
    "docs/lecture/index.html",
    "docs/mic/index.html",
    "docs/listen.html",
    "docs/overlay.html",
    "docs/overlay/index.html",
    "docs/privacy.html",
    "docs/support.html",
  ].forEach((file) => assert.match(read(file), /<title>[^<]*Smart CAST[^<]*<\/title>/, file));
});
