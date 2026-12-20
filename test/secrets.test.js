const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const secrets = require("../broadcast/lib/secrets");
const { withAuth, setIdToken } = require("../broadcast/lib/firebase");

test("openai key file is not world-readable and session omits the key", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-interpret-secret-"));
  const key = `sk-${"b".repeat(20)}`;
  secrets.writeKey(dir, key);
  const keyStat = fs.statSync(path.join(dir, secrets.KEY_NAME));
  // Windows는 Unix 권한 비트를 그대로 두지 않습니다.
  if (process.platform !== "win32") assert.equal(keyStat.mode & 0o077, 0);
  assert.equal(secrets.readKey(dir), key);
  secrets.writeSession(dir, { refreshToken: "refresh-token", email: "a@b.co", localId: "uid" });
  const sessionStat = fs.statSync(path.join(dir, secrets.SESSION_NAME));
  if (process.platform !== "win32") assert.equal(sessionStat.mode & 0o077, 0);
  const raw = fs.readFileSync(path.join(dir, secrets.SESSION_NAME), "utf8");
  assert.equal(raw.includes(key), false);
  assert.equal(raw.includes("password"), false);
  assert.equal(secrets.readSession(dir).email, "a@b.co");
  secrets.clearSession(dir);
  assert.equal(secrets.readSession(dir), null);
});

test("writeSession still succeeds when chmod throws (Windows-like)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-interpret-secret-chmod-"));
  const original = fs.chmodSync;
  let chmodCalls = 0;
  fs.chmodSync = () => {
    chmodCalls += 1;
    const err = new Error(`EACCES: permission denied, chmod '${dir}'`);
    err.code = "EACCES";
    throw err;
  };
  try {
    secrets.writeSession(dir, { refreshToken: "refresh-token", email: "a@b.co", localId: "uid" });
    assert.equal(secrets.readSession(dir).localId, "uid");
    assert.equal(chmodCalls, 1);
  } finally {
    fs.chmodSync = original;
  }
  const secretsSrc = fs.readFileSync(path.join(__dirname, "../broadcast/lib/secrets.js"), "utf8");
  assert.doesNotMatch(secretsSrc, /chmodSync\(path\.dirname/);
});

test("firebase requests attach the admin token only when signed in", () => {
  setIdToken("");
  assert.equal(withAuth("https://example.test/live.json"), "https://example.test/live.json");
  setIdToken("id-token");
  assert.equal(withAuth("https://example.test/live.json"), "https://example.test/live.json?auth=id-token");
  assert.equal(
    withAuth("https://example.test/live.json?shallow=true"),
    "https://example.test/live.json?shallow=true&auth=id-token"
  );
  setIdToken("");
});
