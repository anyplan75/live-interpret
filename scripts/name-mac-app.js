const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// Electron은 메인 앱의 CFBundleName으로 도우미(Helper) 폴더를 찾는다. 둘이 다르면 앱이 시작하자마자 꺼진다.
// 한글 이름은 맥 디스크의 풀어쓰기 저장 때문에 글자가 어긋난 적이 있어 ASCII 이름만 받는다.
const PRODUCT_NAME = "Smart CAST";
if (!/^[\x20-\x7e]+$/.test(PRODUCT_NAME)) throw new Error("맥 앱 이름은 ASCII 글자만 씁니다.");
const DISPLAY_APP = `${PRODUCT_NAME}.app`;
// 실행 파일 이름은 표시 이름이 바뀌어도 그대로 둔다.
const EXECUTABLE_NAME = "live-interpret";
const DEFAULT_DIR = path.join(__dirname, "..", "dist", "mac-arm64");

function plistGet(file, key) {
  const result = spawnSync("plutil", ["-extract", key, "raw", "-o", "-", file], { encoding: "utf8" });
  if (result.status !== 0) return "";
  return String(result.stdout || "").trim();
}

function plistSet(file, key, value) {
  let result = spawnSync("plutil", ["-replace", key, "-string", value, file], { encoding: "utf8" });
  if (result.status !== 0) {
    result = spawnSync("plutil", ["-insert", key, "-string", value, file], { encoding: "utf8" });
  }
  if (result.status !== 0) {
    throw new Error(String(result.stderr || result.stdout || `${key} 를 바꾸지 못했습니다.`));
  }
}

function helperBase(appFileName) {
  const base = appFileName.replace(/\.app$/, "");
  const match = base.match(/ Helper( \(GPU\)| \(Plugin\)| \(Renderer\))?$/);
  if (!match) return "";
  return `${PRODUCT_NAME} Helper${match[1] || ""}`;
}

function renameExecutable(macOsDir, fromName, toName) {
  if (!fromName || fromName === toName) return;
  const src = path.join(macOsDir, fromName);
  const dst = path.join(macOsDir, toName);
  if (!fs.existsSync(src) || fs.existsSync(dst)) return;
  fs.renameSync(src, dst);
}

function fixHelper(frameworks, entry) {
  const targetBase = helperBase(entry);
  if (!targetBase) return;
  let appPath = path.join(frameworks, entry);
  const targetApp = `${targetBase}.app`;
  if (entry !== targetApp) {
    const dest = path.join(frameworks, targetApp);
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(appPath, dest);
    appPath = dest;
  }
  const plist = path.join(appPath, "Contents", "Info.plist");
  const macOs = path.join(appPath, "Contents", "MacOS");
  renameExecutable(macOs, plistGet(plist, "CFBundleExecutable"), targetBase);
  plistSet(plist, "CFBundleExecutable", targetBase);
  plistSet(plist, "CFBundleName", targetBase);
  plistSet(plist, "CFBundleDisplayName", targetBase);
}

function alignMacAppNames(dir, options = {}) {
  const appPath = mainApp(dir);
  const frameworks = path.join(appPath, "Contents", "Frameworks");
  if (fs.existsSync(frameworks)) {
    fs.readdirSync(frameworks).forEach((entry) => {
      if (entry.endsWith(".app")) fixHelper(frameworks, entry);
    });
  }
  const plist = path.join(appPath, "Contents", "Info.plist");
  const macOs = path.join(appPath, "Contents", "MacOS");
  renameExecutable(macOs, plistGet(plist, "CFBundleExecutable"), EXECUTABLE_NAME);
  plistSet(plist, "CFBundleExecutable", EXECUTABLE_NAME);
  plistSet(plist, "CFBundleName", PRODUCT_NAME);
  plistSet(plist, "CFBundleDisplayName", PRODUCT_NAME);

  if (options.keepBundleName) {
    console.log(appPath);
    return appPath;
  }
  const finalPath = path.join(dir, DISPLAY_APP);
  if (appPath !== finalPath) {
    if (fs.existsSync(finalPath)) fs.rmSync(finalPath, { recursive: true, force: true });
    fs.renameSync(appPath, finalPath);
  }
  console.log(finalPath);
  return finalPath;
}

function mainApp(dir) {
  const fresh = path.join(dir, `${EXECUTABLE_NAME}.app`);
  if (fs.existsSync(fresh)) return fresh;
  const wanted = path.join(dir, DISPLAY_APP);
  if (fs.existsSync(wanted)) return wanted;
  const apps = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith(".app"))
    .map((entry) => entry.name);
  if (!apps.length) throw new Error(`${dir} 에 .app 이 없습니다. (${DISPLAY_APP})`);
  return path.join(dir, apps[0]);
}

// 앱스토어판은 electron-builder가 만든 도우미 이름을 그대로 두고 메인 앱의 이름표만 맞춘다.
function alignMasBundleName(dir) {
  const appPath = mainApp(dir);
  const plist = path.join(appPath, "Contents", "Info.plist");
  plistSet(plist, "CFBundleName", PRODUCT_NAME);
  plistSet(plist, "CFBundleDisplayName", PRODUCT_NAME);
  console.log(appPath);
  return appPath;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dirArg = args.find((arg) => !arg.startsWith("--"));
  const dir = dirArg || DEFAULT_DIR;
  if (args.includes("--mas-bundle-name")) {
    alignMasBundleName(dir);
  } else {
    alignMacAppNames(dir, { keepBundleName: args.includes("--keep-bundle-name") });
  }
}

module.exports = { alignMacAppNames, alignMasBundleName, EXECUTABLE_NAME, PRODUCT_NAME };
