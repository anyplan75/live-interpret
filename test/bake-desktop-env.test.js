const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bake = require("../scripts/bake-desktop-env");

const root = path.join(__dirname, "..");

test("desktop package receives only the firebase web key", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.build.afterPack, "scripts/bake-desktop-env.js");
  const secret = "web-key-for-package-only";
  const other = "do-not-ship-this-secret";
  const appOut = fs.mkdtempSync(path.join(os.tmpdir(), "li-bake-"));
  fs.mkdirSync(path.join(appOut, "Smart CAST.app", "Contents"), { recursive: true });
  const logs = [];
  try {
    const dest = await bake({
      appOutDir: appOut,
      electronPlatformName: "darwin",
    }, {
      envText: `DEPOSIT_HMAC_SECRET=${other}\nFIREBASE_API_KEY=${secret}\nLIVE_INTERPRET_FIREBASE_REFRESH_TOKEN=${other}\n`,
      log: (message) => logs.push(message),
    });
    const text = fs.readFileSync(dest, "utf8");
    assert.equal(text, `FIREBASE_API_KEY=${secret}\n`);
    assert.equal(text.includes(other), false);
    assert.equal(logs.join("\n").includes(secret), false);
    assert.match(logs.join("\n"), /길이 24/);
    assert.match(logs.join("\n"), /권한 600/);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(appOut, { recursive: true, force: true });
  }
});

test("mas bake keeps world-readable env for App Store sandbox", async () => {
  const secret = "mas-web-key-only";
  const appOut = fs.mkdtempSync(path.join(os.tmpdir(), "li-bake-mas-"));
  fs.mkdirSync(path.join(appOut, "Smart CAST.app", "Contents"), { recursive: true });
  const logs = [];
  try {
    const dest = await bake({
      appOutDir: appOut,
      electronPlatformName: "mas",
    }, {
      envText: `FIREBASE_API_KEY=${secret}\n`,
      log: (message) => logs.push(message),
    });
    assert.match(logs.join("\n"), /권한 644/);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dest).mode & 0o777, 0o644);
    }
  } finally {
    fs.rmSync(appOut, { recursive: true, force: true });
  }
});

test("packaged env text keeps a single key line", () => {
  assert.equal(bake.packagedEnvText("abc"), "FIREBASE_API_KEY=abc\n");
  assert.equal(bake.parseEnvValue('FIREBASE_API_KEY="quoted"\n', "FIREBASE_API_KEY"), "quoted");
  assert.throws(() => bake.packagedEnvText(""));
});

test("Actions bake uses FIREBASE_API_KEY env when .env file is absent", async () => {
  const secret = "actions-web-key-only";
  const appOut = fs.mkdtempSync(path.join(os.tmpdir(), "li-bake-actions-"));
  fs.mkdirSync(path.join(appOut, "resources"), { recursive: true });
  const logs = [];
  const prevActions = process.env.GITHUB_ACTIONS;
  const prevKey = process.env.FIREBASE_API_KEY;
  process.env.GITHUB_ACTIONS = "true";
  process.env.FIREBASE_API_KEY = secret;
  try {
    const dest = await bake({
      appOutDir: appOut,
      electronPlatformName: "win32",
    }, {
      projectDir: appOut,
      log: (message) => logs.push(message),
    });
    assert.equal(fs.readFileSync(dest, "utf8"), `FIREBASE_API_KEY=${secret}\n`);
    assert.match(logs.join("\n"), /GitHub Actions 비밀/);
    assert.equal(logs.join("\n").includes(secret), false);
  } finally {
    if (prevActions === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = prevActions;
    if (prevKey === undefined) delete process.env.FIREBASE_API_KEY;
    else process.env.FIREBASE_API_KEY = prevKey;
    fs.rmSync(appOut, { recursive: true, force: true });
  }
});
