const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { alignMacAppNames, alignMasBundleName, EXECUTABLE_NAME, PRODUCT_NAME } = require("../scripts/name-mac-app");

function writePlist(file, values) {
  const body = Object.entries(values)
    .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
    .join("");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${body}</dict></plist>
`);
}

function readPlist(file, key) {
  const { spawnSync } = require("child_process");
  const result = spawnSync("plutil", ["-extract", key, "raw", "-o", "-", file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return String(result.stdout || "").trim();
}

test("mac helpers are renamed to match the main app's bundle name", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "li-names-"));
  const app = path.join(dir, "live-interpret.app");
  const helperName = "실시간 통역시스템 Helper (GPU)";
  const helper = path.join(app, "Contents", "Frameworks", `${helperName}.app`);
  fs.mkdirSync(path.join(helper, "Contents", "MacOS"), { recursive: true });
  fs.mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
  fs.writeFileSync(path.join(helper, "Contents", "MacOS", helperName), "");
  fs.writeFileSync(path.join(app, "Contents", "MacOS", "Smart CAST"), "");
  writePlist(path.join(helper, "Contents", "Info.plist"), {
    CFBundleName: "Electron Helper (GPU)",
    CFBundleExecutable: helperName,
    CFBundleDisplayName: helperName,
  });
  writePlist(path.join(app, "Contents", "Info.plist"), {
    CFBundleName: "실시간 통역시스템",
    CFBundleExecutable: "Smart CAST",
    CFBundleDisplayName: "실시간 통역시스템",
  });

  const kept = alignMacAppNames(dir, { keepBundleName: true });
  const renamed = path.join(app, "Contents", "Frameworks", "Smart CAST Helper (GPU).app");
  assert.equal(kept, app);
  assert.equal(fs.existsSync(app), true);
  assert.equal(fs.existsSync(renamed), true);
  assert.equal(readPlist(path.join(renamed, "Contents", "Info.plist"), "CFBundleName"), "Smart CAST Helper (GPU)");
  assert.equal(readPlist(path.join(renamed, "Contents", "Info.plist"), "CFBundleExecutable"), "Smart CAST Helper (GPU)");
  assert.equal(fs.existsSync(path.join(renamed, "Contents", "MacOS", "Smart CAST Helper (GPU)")), true);
  assert.equal(readPlist(path.join(app, "Contents", "Info.plist"), "CFBundleName"), "Smart CAST");
  assert.equal(readPlist(path.join(app, "Contents", "Info.plist"), "CFBundleExecutable"), "live-interpret");
  assert.equal(readPlist(path.join(app, "Contents", "Info.plist"), "CFBundleDisplayName"), "Smart CAST");
});

test("the store build's bundle name matches its helper folder", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "li-mas-"));
  const app = path.join(dir, `${PRODUCT_NAME}.app`);
  const helper = path.join(app, "Contents", "Frameworks", `${PRODUCT_NAME} Helper (GPU).app`);
  const plist = path.join(app, "Contents", "Info.plist");
  fs.mkdirSync(path.join(helper, "Contents", "MacOS"), { recursive: true });
  writePlist(plist, {
    CFBundleName: "다른 이름",
    CFBundleExecutable: "live-interpret",
    CFBundleDisplayName: "다른 이름",
  });

  alignMasBundleName(dir);
  const bundleName = readPlist(plist, "CFBundleName");
  assert.equal(fs.existsSync(path.join(app, "Contents", "Frameworks", `${bundleName} Helper (GPU).app`)), true);
  assert.equal(readPlist(plist, "CFBundleDisplayName"), PRODUCT_NAME);
  assert.equal(readPlist(plist, "CFBundleExecutable"), "live-interpret");
});

test("the product name stays ascii and matches the packaging config", () => {
  const { build } = require("../package.json");
  assert.equal(PRODUCT_NAME, "Smart CAST");
  assert.match(PRODUCT_NAME, /^[\x20-\x7e]+$/);
  assert.equal(build.productName, PRODUCT_NAME);
  assert.equal(build.mac.extendInfo.CFBundleDisplayName, PRODUCT_NAME);
  assert.equal(build.mas.extendInfo.CFBundleDisplayName, PRODUCT_NAME);
  assert.equal(build.mac.executableName, EXECUTABLE_NAME);
  assert.equal(build.mas.executableName, EXECUTABLE_NAME);
});
