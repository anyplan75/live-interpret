require("./lib/load-env");
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu } = require("electron");
const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");
const catalog = require("./lib/catalog");
const { Engine } = require("./lib/engine");
const firebase = require("./lib/firebase");
const secrets = require("./lib/secrets");
const googleAuth = require("./lib/google-auth");
const bulletinLib = require("./lib/bulletin");
const consent = require("./lib/consent");
const updater = require("./lib/updater");
const { PhoneJoin, pcmFromSignal } = require("./lib/phone-join");
const { useFolder, releaseFolder } = require("./lib/folder-access");
const operator = require("./lib/operator");
const roomSync = require("./lib/room-sync");
const setupReady = require("./lib/setup-ready");
const orgServices = require("../docs/js/org-services");
const cost = require("./lib/cost");
const { userText } = require("./lib/user-text");
const sessionExport = require("./lib/session-export");
const { keepUserData } = require("./lib/user-data");

keepUserData(app);
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion");

let win = null;
let phoneWin = null;
let engine = null;
let phoneJoin = null;
let phoneTimer = null;
let phoneReady = false;
const phoneQueue = [];
let quitting = false;
let idToken = "";
let tokenExpiresAt = 0;

function userDir() {
  return app.getPath("userData");
}

async function ensureAuth() {
  const session = secrets.readSession(userDir());
  if (!session) {
    idToken = "";
    firebase.setIdToken("");
    return "";
  }
  if (idToken && Date.now() < tokenExpiresAt - 60000) {
    firebase.setIdToken(idToken);
    return idToken;
  }
  try {
    const next = await googleAuth.refresh(session.refreshToken);
    idToken = next.idToken;
    tokenExpiresAt = Date.now() + next.expiresIn * 1000;
    secrets.writeSession(userDir(), {
      refreshToken: next.refreshToken,
      email: session.email,
      localId: next.localId || session.localId,
    });
    firebase.setIdToken(idToken);
    return idToken;
  } catch (err) {
    idToken = "";
    firebase.setIdToken("");
    secrets.clearSession(userDir());
    throw err;
  }
}

let quietRefresh = null;

/** 방송 중 요청이 쓰는 토큰입니다. 갱신에 실패해도 로그아웃하지 않고 지금 토큰을 돌려줍니다. */
function liveToken(force) {
  if (!force && idToken && Date.now() < tokenExpiresAt - 60000) return Promise.resolve(idToken);
  const session = secrets.readSession(userDir());
  if (!session || !session.refreshToken) return Promise.resolve(idToken);
  if (!quietRefresh) {
    quietRefresh = googleAuth.refresh(session.refreshToken)
      .then((next) => {
        idToken = next.idToken;
        tokenExpiresAt = Date.now() + next.expiresIn * 1000;
        secrets.writeSession(userDir(), {
          refreshToken: next.refreshToken,
          email: session.email,
          localId: next.localId || session.localId,
        });
        firebase.setIdToken(idToken);
        return idToken;
      })
      .catch(() => idToken)
      .finally(() => { quietRefresh = null; });
  }
  return quietRefresh;
}

firebase.setTokenProvider(liveToken);

function resolveKey() {
  return secrets.readKey(userDir());
}

async function cachePlatformKey() {
  try {
    const remote = await firebase.getPlatformKey();
    if (remote) secrets.writeKey(userDir(), remote);
  } catch (_) { /* 규칙을 아직 안 바꿨으면 이 PC에 있는 키를 씁니다 */ }
  return resolveKey();
}

function bulletinDir(churchId) {
  return path.join(userDir(), "bulletins", churchId);
}

function stageSummary(churchId) {
  const dir = bulletinDir(churchId);
  const manifestPath = path.join(dir, "manifest.json");
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!manifest || typeof manifest.path !== "string" || !fs.existsSync(manifest.path)) return null;
    const extracted = bulletinLib.readStagedExtraction(dir);
    const materialKind = bulletinLib.normalizeMaterialKind(
      (extracted && extracted.materialKind) || manifest.materialKind || "진행자료"
    );
    return {
      path: manifest.path,
      fileName: manifest.fileName || path.basename(manifest.path),
      materialKind,
      extracted,
    };
  } catch (_) {
    return null;
  }
}

function bulletinStatusLabel(churchId) {
  const staged = stageSummary(churchId);
  if (!staged) return "아직 올린 진행자료가 없습니다.";
  const extracted = staged.extracted;
  if (!extracted) return `${staged.materialKind || staged.fileName} 사진을 저장했습니다.`;
  const bits = [];
  if (staged.materialKind) bits.push(staged.materialKind);
  if (Array.isArray(extracted.songTitles) && extracted.songTitles.length) {
    bits.push(extracted.songTitles.slice(0, 3).join(", "));
  }
  if (extracted.preacherName) bits.push(extracted.preacherName);
  if (extracted.scripture) bits.push(extracted.scripture);
  const nouns = []
    .concat(extracted.properNouns || [])
    .concat(extracted.terms || [])
    .filter(Boolean);
  if (nouns.length) bits.push(`고유명·용어 ${nouns.length}개`);
  return bits.length ? `${staged.fileName}: ${bits.join(" · ")}`.slice(0, 120) : `${staged.fileName} 분석을 마쳤습니다.`;
}

function publicChurch(church) {
  return {
    id: church.id,
    name: church.name,
    active: !!church.active,
    email: church.accountEmail || "",
  };
}

async function requireChurch() {
  const token = await ensureAuth();
  if (!token) throw new Error("로그인이 필요합니다.");
  const session = secrets.readSession(userDir());
  if (!session || !session.localId) throw new Error("로그인 정보가 없습니다. 다시 로그인해 주세요.");
  const link = await firebase.getAccountLink(session.localId);
  if (!link) throw new Error("이 계정에 연결된 방송 계정이 없습니다. 등록된 계정으로 로그인해 주세요.");
  const church = await firebase.getChurch(link.churchId);
  if (!church) throw new Error("로그인한 계정이 이 방송과 맞지 않습니다. 다시 로그인해 주세요.");
  // accounts/{uid} 연결을 신뢰한다. account 칸을 못 읽어도(옛 규칙·일시 401) 로그인을 막지 않는다.
  if (church.accountUid && church.accountUid !== session.localId) {
    throw new Error("로그인한 계정이 이 방송과 맞지 않습니다. 다시 로그인해 주세요.");
  }
  if (!church.accountUid) church.accountUid = session.localId;
  return church;
}

async function operatorGate() {
  const token = await ensureAuth();
  if (!token) throw new Error("로그인이 필요합니다.");
  const session = secrets.readSession(userDir());
  const adminUid = await firebase.get("admin/uid");
  if (!operator.isOperatorAccount(session, typeof adminUid === "string" ? adminUid : "")) {
    throw new Error("이 계정은 운영 화면을 열 수 없습니다.");
  }
  return session;
}

function settingsFile() {
  return path.join(app.getPath("userData"), "settings.json");
}

function readSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    if (Object.prototype.hasOwnProperty.call(saved, "apiKey")) {
      delete saved.apiKey;
      fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
      fs.writeFileSync(settingsFile(), JSON.stringify(saved, null, 2));
    }
    return saved;
  } catch (_) {
    return {};
  }
}

function writeSettings(next, options) {
  const internal = !!(options && options.internal);
  const patch = { ...(next || {}) };
  delete patch.apiKey;
  delete patch.model;
  delete patch.folderReady;
  if (!internal) delete patch.folderBookmark;
  const merged = { ...readSettings(), ...patch };
  delete merged.apiKey;
  delete merged.model;
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(merged, null, 2));
  return merged;
}

function openSavedFolder(saved) {
  return useFolder({
    folder: saved && saved.folder,
    bookmark: saved && saved.folderBookmark,
    mas: process.mas === true,
    startAccess(bookmark) {
      return app.startAccessingSecurityScopedResource(bookmark);
    },
  });
}

function presentSettings(saved) {
  const source = saved && typeof saved === "object" ? saved : {};
  const copy = { ...source };
  delete copy.folderBookmark;
  delete copy.apiKey;
  copy.folderReady = openSavedFolder(source);
  return copy;
}

function readLocalPrepaid(churchId) {
  const saved = readSettings();
  const all = saved.prepaidByChurch;
  if (!churchId || !all || typeof all !== "object") return null;
  return all[churchId] || null;
}

function writeLocalPrepaid(churchId, block) {
  const saved = readSettings();
  const all = { ...(saved.prepaidByChurch && typeof saved.prepaidByChurch === "object" ? saved.prepaidByChurch : {}) };
  if (!block) delete all[churchId];
  else all[churchId] = block;
  writeSettings({ prepaidByChurch: all });
  return block;
}

const peaks = new Map();
const hearingBoard = { live: "", heard: [], cards: [] };
const hearingLogs = [];
let publishRoom = () => {};
let shutdownBroadcast = async () => {};

function clipHearing(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

// 교정 줄에 heardId가 없으면 마지막으로 들은 줄에 붙여, 교정이 새 줄로 따로 뜨지 않게 합니다.
function boardHeardId(payload) {
  const id = clipHearing(payload && payload.heardId, 24);
  if (id) return id;
  const last = hearingBoard.heard[hearingBoard.heard.length - 1];
  return last ? last.id : "";
}

function rememberHearing(payload) {
  if (!payload || typeof payload !== "object") return;
  if (payload.type === "live") {
    hearingBoard.live = clipHearing(payload.text, 280);
    return;
  }
  if (payload.type === "heard") {
    const body = clipHearing(payload.text, 280);
    if (!body) return;
    const id = clipHearing(payload.id, 24) || String(hearingBoard.heard.length + 1);
    if (!hearingBoard.heard.some((item) => item.id === id)) {
      hearingBoard.heard.push({ id, body, fixes: [] });
      if (hearingBoard.heard.length > 8) hearingBoard.heard.shift();
    }
    hearingBoard.live = "";
    return;
  }
  if (payload.type === "line") {
    const body = clipHearing(payload.text, 280);
    const raw = clipHearing(payload.raw, 280);
    const spoken = engine && engine.spoken ? engine.spoken : "ko";
    if (!payload.lang || payload.lang === spoken) {
      if (body && raw && body !== raw) {
        const id = boardHeardId(payload);
        let row = hearingBoard.heard.find((item) => item.id === id);
        if (!row) {
          row = { id: id || `h${hearingBoard.heard.length + 1}`, body: raw || body, fixes: [] };
          hearingBoard.heard.push(row);
          if (hearingBoard.heard.length > 8) hearingBoard.heard.shift();
        }
        if (!row.fixes.includes(body)) {
          row.fixes.push(body);
          if (row.fixes.length > 3) row.fixes.shift();
        }
      }
      return;
    }
    if (body) {
      const lang = String(payload.lang).slice(0, 12);
      hearingBoard.cards.push({ lang, body });
      if (hearingBoard.cards.length > 8) hearingBoard.cards.shift();
    }
    return;
  }
  if (payload.type === "log") {
    const body = userText(payload.text || "").slice(0, 180);
    if (!body || /firebase|permission denied|error:/i.test(body)) return;
    hearingLogs.push({ level: payload.level === "error" ? "error" : "info", body });
    if (hearingLogs.length > 12) hearingLogs.shift();
  }
}

function clearHearing() {
  hearingBoard.live = "";
  hearingBoard.heard = [];
  hearingBoard.cards = [];
}

function openSettingsApp() {
  // Pages desk 캐시는 HTML 안의 ?v= 꼬리표로 맞춥니다. 여기 옛 꼬리표를 붙이지 않습니다.
  const page = "https://anyplan75.github.io/live-interpret/desk/";
  const session = secrets.readSession(userDir());
  const refresh = session && typeof session.refreshToken === "string" ? session.refreshToken : "";
  let target = page;
  if (refresh) {
    const hash = new URLSearchParams();
    hash.set("r", refresh);
    if (session.email) hash.set("e", session.email);
    if (session.localId) hash.set("u", session.localId);
    target = `${page}#${hash.toString()}`;
  }
  shell.openExternal(target).catch(() => {});
}

function send(payload) {
  rememberHearing(payload);
  // 엔진이 스스로 방송을 끄면(충전금 부족 등) 모니터 잔여 글도 바로 지웁니다.
  if (payload && payload.type === "session" && payload.running === false) clearHearing();
  if (payload && payload.type === "level" && Number.isInteger(payload.channel)) {
    peaks.set(payload.channel, Number(payload.peak) || 0);
  }
  if (payload && payload.type === "levels" && Array.isArray(payload.peaks)) {
    payload.peaks.forEach((peak, index) => peaks.set(index, Number(peak) || 0));
  }
  if (win && !win.isDestroyed()) win.webContents.send("engine", payload);
  try { publishRoom(); } catch (_) { /* 상태 기록은 다음 변화에서 다시 보냅니다 */ }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: "#121212",
    title: "Smart CAST",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.webContents.once("did-finish-load", () => {
    updater.startAutoUpdate({
      app,
      log: (level, text) => send({ type: "log", level, text }),
    });
  });
  win.on("closed", () => {
    win = null;
    if (phoneWin && !phoneWin.isDestroyed()) phoneWin.destroy();
  });
  const template = [
    {
      label: "방송실",
      submenu: [
        { label: "웹 설정 열기 (다른 기기)", click: () => openSettingsApp() },
        { type: "separator" },
        { role: "quit", label: "종료" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  win.loadFile(path.join(__dirname, "renderer", "studio.html"));
}

function sendPhone(msg) {
  if (!phoneReady || !phoneWin || phoneWin.isDestroyed()) {
    phoneQueue.push(msg);
    return;
  }
  phoneWin.webContents.send("phone-signal", msg);
}

function flushPhone() {
  phoneReady = true;
  if (!phoneWin || phoneWin.isDestroyed()) return;
  while (phoneQueue.length) phoneWin.webContents.send("phone-signal", phoneQueue.shift());
}

function createPhoneWindow() {
  phoneWin = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 320,
    height: 240,
    webPreferences: {
      preload: path.join(__dirname, "phone", "answer-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  phoneWin.webContents.setBackgroundThrottling(false);
  phoneWin.setOpacity(0);
  phoneWin.setIgnoreMouseEvents(true);
  phoneWin.showInactive();
  phoneWin.loadFile(path.join(__dirname, "phone", "answer.html"));
}

function registerIpc() {
  let appliedRev = 0;
  let roomChurchId = "";
  let stopDesired = null;
  let statusTimer = null;
  let lastNotice = "";
  let noticeUntil = 0;
  let applying = false;
  let pendingDesired = null;
  let cachedBalance = null;
  let balanceAt = 0;
  let lastStatus = null;

  function note(text) {
    lastNotice = userText(text).slice(0, 180);
    noticeUntil = Date.now() + 12000;
    publishRoom();
  }

  let placeNameCache = { id: "", name: "" };

  async function currentPlaceName() {
    if (!roomChurchId) return "";
    if (placeNameCache.id === roomChurchId && placeNameCache.name) return placeNameCache.name;
    try {
      const church = await firebase.getChurch(roomChurchId);
      const name = orgServices.cleanPlaceName(church && church.name);
      placeNameCache = { id: roomChurchId, name };
      return name;
    } catch (_) {
      return placeNameCache.id === roomChurchId ? placeNameCache.name : "";
    }
  }

  async function writeLectureJoin(connectionId) {
    if (!phoneJoin || !/^[a-f0-9]{32}$/.test(phoneJoin.token || "")) {
      throw new Error("휴대폰 연결을 아직 준비하지 못했습니다.");
    }
    const placeName = await currentPlaceName();
    await firebase.set(
      `lectureJoins/${connectionId}`,
      orgServices.lectureJoinRecord(phoneJoin.token, placeName, roomChurchId),
    );
  }

  function roomInputs() {
    const channels = engine.publicChannels();
    const info = phoneJoin ? phoneJoin.info() : { channels: [] };
    const seen = new Set();
    const inputs = [];
    const joinUrl = (connectionId) => {
      try {
        if (!phoneJoin || !phoneJoin.token) return "";
        return orgServices.lectureSlotUrl(catalog.pagesBase, connectionId, phoneJoin.token);
      } catch (_) {
        return "";
      }
    };
    channels.forEach((row) => {
      if (row.source === "phone" && row.connectionId) {
        const key = `p:${row.connectionId}`;
        seen.add(key);
        inputs.push({
          key,
          kind: "phone",
          title: row.name || "휴대폰",
          name: row.name || "",
          spoken: row.spoken || "ko",
          level: peaks.get(row.index) || 0,
          live: !!row.on && row.captionLive !== false,
          connected: !!row.connected,
          joining: false,
          showName: row.showName !== false,
          joinUrl: joinUrl(row.connectionId),
        });
        return;
      }
      const before = channels[row.index - 1];
      // 앞 채널과 합쳐 듣는 채널은 따로 보여 주지 않습니다.
      if (before && before.source !== "phone" && before.mix) return;
      const after = channels[row.index + 1];
      const canMix = !!after && after.source !== "phone";
      inputs.push({
        key: `c:${row.index}`,
        kind: "mic",
        title: row.mix && canMix ? `채널 ${row.index + 1}·${row.index + 2}` : `채널 ${row.index + 1}`,
        mix: !!row.mix && canMix,
        canMix,
        name: row.name || "",
        spoken: row.spoken || "ko",
        level: peaks.get(row.index) || 0,
        // 마이크는 실제로 켠 채널(on)만 켜짐으로 보여, 선택·인식이 맞습니다.
        live: !!row.on && row.captionLive !== false,
        connected: true,
        showName: row.showName !== false,
        joinUrl: "",
      });
    });
    (info.channels || []).forEach((desk, index) => {
      if (!desk.connectionId) return;
      const key = `p:${desk.connectionId}`;
      if (seen.has(key)) return;
      inputs.push({
        key,
        kind: "phone",
        title: `휴대폰 ${index + 1}`,
        name: desk.name || "",
        spoken: desk.spoken || desk.operatorSpoken || "ko",
        level: 0,
        live: true,
        connected: !!desk.connected,
        joining: !!desk.joining,
        showName: desk.showName !== false,
        joinUrl: joinUrl(desk.connectionId),
      });
    });
    return inputs;
  }

  async function publishStatus() {
    if (!roomChurchId || !engine) return;
    if (!(engine.sessionCharge && engine.sessionCharge.balance != null) && Date.now() - balanceAt > 5000) {
      try {
        cachedBalance = await engine.readBalance(roomChurchId);
        balanceAt = Date.now();
      } catch (_) { /* 잔액은 다음 기록에서 다시 읽습니다 */ }
    }
    if (engine.sessionCharge && engine.sessionCharge.balance != null) cachedBalance = engine.sessionCharge.balance;
    const remaining = engine.remainingNow();
    const charged = engine.sessionCharge ? engine.sessionCharge.charged : 0;
    const saved = readSettings();
    // 공개 status·갭 판정은 저장된 모드를 쓴다. 옛 값(설교·강의 등)도 그대로 둔다.
    const publicKind = ["강연", "예배", "회의", "강의", "연설", "행사"].includes(saved.sessionKind)
      ? saved.sessionKind
      : "";
    const deviceKey = (engine.device && engine.device.key) || saved.deviceKey || "";
    const gaps = setupReady.missingSetup({
      folder: saved.folder || "",
      folderReady: openSavedFolder(saved),
      preacherId: saved.preacherId || "",
      sessionKind: saved.sessionKind || "",
      targets: engine.outputs || [],
      deviceKey,
    });
    const speech = saved.deskSpeech && typeof saved.deskSpeech === "object" ? saved.deskSpeech : {};
    const caption = engine.captionSourceStatus ? engine.captionSourceStatus() : {};
    const status = roomSync.publicStatus({
      updatedAt: Date.now(),
      online: true,
      running: !!engine.running,
      paused: !!engine.paused,
      balanceLabel: cachedBalance == null ? "0원" : cost.formatKrw(cachedBalance),
      remainingLabel: remaining > 0 ? cost.prepaidLabel(remaining) : "남은 시간 없음",
      sessionLabel: `이번 ${cost.formatKrw(charged || 0)}`,
      notice: Date.now() < noticeUntil ? lastNotice : "",
      showName: engine.showPreacherName !== false,
      spoken: engine.spoken || "ko",
      targets: engine.outputs || [],
      inputs: roomInputs(),
      folderReady: !gaps.includes("저장 폴더"),
      folderLabel: saved.folder ? path.basename(saved.folder) : "",
      deviceReady: !gaps.includes("입력 장치"),
      gaps,
      sensitivity: saved.sensitivity || engine.sessionSensitivity || "normal",
      sessionKind: publicKind,
      phoneCount: phoneJoin ? phoneJoin.phoneCount : (Number(saved.phoneCount) || 0),
      preacherName: engine.preacherName || saved.preacherName || "",
      speech: {
        traits: speech.traits || "",
        fixes: speech.corrections || "",
        terms: speech.terms || "",
      },
      bulletinLabel: bulletinStatusLabel(roomChurchId),
      captionSourceMode: caption.captionSourceMode || saved.captionSourceMode || "hybrid_pp_priority",
      ppHoldSec: caption.ppHoldSec || saved.ppHoldSec || 4,
      ppHybridGraceSec: caption.ppHybridGraceSec || saved.ppHybridGraceSec || 5,
      ppStripLabels: caption.ppStripLabels !== false,
      ppBridge: !!caption.ppBridge,
      // 방송이 꺼져 있으면 모니터용 board를 비워, Firebase에 남은 이전 글을 덮어씁니다.
      board: engine.running ? hearingBoard : { live: "", heard: [], cards: [] },
      logs: hearingLogs,
    });
    lastStatus = status;
    if (win && !win.isDestroyed()) win.webContents.send("engine", { type: "room-status", status });
    try {
      await firebase.set(`churches/${roomChurchId}/room/status`, status);
    } catch (_) { /* 다음 상태 기록에서 다시 보냅니다 */ }
  }

  // 방송이 꺼진 뒤 이전 방송 글과 「방송 중」이 desk에 남지 않게 빈 상태를 올립니다.
  async function publishIdleStatus() {
    clearHearing();
    await publishStatus();
  }

  publishRoom = () => {
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      publishStatus().catch(() => {});
    }, 400);
  };

  async function applyInput(action) {
    if (action.key.startsWith("c:")) {
      const index = Number(action.key.slice(2));
      try { engine.ensureDeviceSlots(); } catch (_) { /* 장치가 아직 없으면 아래 칸 검사에서 넘어갑니다 */ }
      const rows = engine.publicChannels();
      if (!Number.isInteger(index) || index < 0 || !rows[index] || rows[index].source === "phone") return;
      try {
        engine.setChannelCaption(index, { name: action.name, showName: action.showName });
        if (Object.prototype.hasOwnProperty.call(action, "mix")) {
          await engine.setChannelMix(roomChurchId, index, action.mix);
        }
        if (Object.prototype.hasOwnProperty.call(action, "spoken") && action.spoken) {
          await engine.setChannelSpoken(roomChurchId, index, action.spoken);
        }
        // 통역 설정의 켜짐/꺼짐은 그 채널 STT·교정·번역을 열고 닫습니다.
        const wantOn = action.live !== false;
        if (engine.running) {
          const listening = !!(engine.channelSessions && engine.channelSessions.has(index));
          if (wantOn !== listening) {
            await engine.setChannelOn(roomChurchId, index, wantOn);
          } else if (wantOn) {
            try { engine.setInputLive(index, true); } catch (_) { /* 이미 켠 칸은 그대로 둡니다 */ }
          }
        } else if (engine.channelRows && engine.channelRows[index]) {
          engine.channelRows[index].on = wantOn;
          engine.channelRows[index].captionLive = wantOn;
          engine.emitPhones();
        }
      } catch (_) { /* 아직 없는 마이크 칸은 방송실에서 장치를 고른 뒤에 적용합니다 */ }
      return;
    }
    const connectionId = action.key.slice(2);
    if (phoneJoin) {
      phoneJoin.setDisplay(connectionId, {
        name: action.name,
        showName: action.showName,
        spoken: Object.prototype.hasOwnProperty.call(action, "spoken") ? action.spoken : undefined,
      });
    }
    const row = engine.publicChannels().find((item) => item.connectionId === connectionId);
    if (!row) return;
    try {
      // 이름만 비어 있어도 showName 켜기/끄기는 반영합니다.
      engine.setPhoneDisplay(connectionId, {
        name: Object.prototype.hasOwnProperty.call(action, "name") ? action.name : (row.name || ""),
        showName: action.showName,
      });
    } catch (_) { /* 자막 칸이 없으면 연결 기록만 바꿉니다 */ }
    if ((row.captionLive !== false) !== action.live) {
      try { engine.setInputLive(row.index, action.live); } catch (_) { /* 꺼진 칸은 다음에 다시 맞춥니다 */ }
    }
    if (Object.prototype.hasOwnProperty.call(action, "spoken") && action.spoken) {
      try { await engine.setChannelSpoken(roomChurchId, row.index, action.spoken); } catch (_) { /* 다음 연결에서 다시 맞춥니다 */ }
    }
  }

  function applyDeskStyle(action) {
    const saved = readSettings();
    const prev = saved.deskSpeech && typeof saved.deskSpeech === "object" ? saved.deskSpeech : {};
    const sensitivity = action.sensitivity === "high" || action.sensitivity === "low"
      ? action.sensitivity
      : (saved.sensitivity || "normal");
    const style = {
      traits: action.type === "speech" ? String(action.traits || "") : String(prev.traits || ""),
      corrections: action.type === "speech" ? String(action.fixes || "") : String(prev.corrections || ""),
      terms: action.type === "speech" ? String(action.terms || "") : String(prev.terms || ""),
      sensitivity,
    };
    engine.sessionSensitivity = sensitivity;
    const keys = new Set(["device:0"]);
    (engine.publicChannels ? engine.publicChannels() : []).forEach((row, index) => {
      if (row && row.source === "phone" && row.connectionId) keys.add(`phone:${row.connectionId}`);
      else keys.add(`device:${index}`);
    });
    keys.forEach((key) => engine.applySourceStyle(key, style));
    writeSettings({
      sensitivity,
      deskSpeech: { traits: style.traits, corrections: style.corrections, terms: style.terms },
    });
  }

  function applyPreacherName(name) {
    const next = String(name || "").trim().slice(0, 40);
    engine.preacherName = next;
    engine.setShowPreacherName(engine.showPreacherName !== false);
    writeSettings({ preacherName: next });
  }

  async function applySheet(action) {
    const church = await requireChurch();
    const dir = bulletinDir(church.id);
    fs.mkdirSync(dir, { recursive: true });
    const incoming = path.join(dir, "incoming.jpg");
    fs.writeFileSync(incoming, Buffer.from(action.image, "base64"));
    const materialKind = bulletinLib.normalizeMaterialKind(action && action.name);
    let stored = null;
    try {
      stored = bulletinLib.stageBulletin(dir, incoming);
    } catch (_) {
      note("진행자료 사진을 올리지 못했습니다.");
      return;
    } finally {
      try { fs.rmSync(incoming, { force: true }); } catch (_) { /* 임시 사진은 없어도 됩니다 */ }
    }
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
      path: stored.absolutePath,
      fileName: stored.fileName,
      materialKind,
    }));
    const key = await cachePlatformKey();
    if (!key) {
      note(`${materialKind} 사진을 저장했습니다. 이 컴퓨터에 번역 키가 없어 분석은 나중에 합니다.`);
      return;
    }
    try {
      const extracted = await bulletinLib.analyzeBulletinImage({
        apiKey: key,
        model: church.model,
        imagePath: stored.absolutePath,
        materialKind,
      });
      bulletinLib.writeExtractionFile(dir, stored.fileName, extracted);
      const nounCount = (extracted.properNouns || []).length + (extracted.terms || []).length;
      note(nounCount
        ? `${materialKind} 분석을 마쳤습니다. 고유명·용어 ${nounCount}개를 교정에 반영합니다.`
        : `${materialKind} 분석을 마쳤습니다.`);
    } catch (_) {
      note(`${materialKind} 사진은 저장했습니다. 분석은 다시 시도해 주세요.`);
    }
  }

  // 방송실에서 바꾼 휴대폰 대수를 설정 웹 desired에도 맞춰, 서로 덮어쓰지 않게 합니다.
  async function mirrorDesiredPhoneCount(count) {
    if (!roomChurchId) return;
    try {
      const current = await firebase.get(`churches/${roomChurchId}/room/desired`);
      const next = roomSync.withRev(current, { phoneCount: count });
      appliedRev = next.rev;
      await firebase.set(`churches/${roomChurchId}/room/desired`, next);
    } catch (_) { /* 다음 상태·설정 맞춤에서 다시 맞춥니다 */ }
  }

  // 앱 종료·강제 종료 뒤에도 desired.running 이 참이면 desk「방송 중」·재시작 자동방송이 남습니다.
  async function clearDesiredRunning(current) {
    if (!roomChurchId) return null;
    try {
      const base = current && typeof current === "object"
        ? current
        : await firebase.get(`churches/${roomChurchId}/room/desired`);
      if (!base || base.running !== true) return base || null;
      const next = roomSync.withRev(base, { running: false });
      appliedRev = next.rev;
      await firebase.set(`churches/${roomChurchId}/room/desired`, next);
      return next;
    } catch (_) {
      return null;
    }
  }

  async function applyPhoneCount(count, opts) {
    await ensureAuth();
    if (!phoneJoin) throw new Error("휴대폰 연결을 아직 준비하지 못했습니다.");
    const next = Math.max(0, Math.min(8, Math.round(Number(count) || 0)));
    const fromDesired = !!(opts && opts.fromDesired);
    if (phoneJoin.countChosen && phoneJoin.phoneCount === next) {
      writeSettings({ phoneCount: next });
      send({ type: "phone-join", info: phoneJoin.info() });
      publishRoom();
      return phoneJoin.info();
    }
    if (!/^[a-f0-9]{32}$/.test(phoneJoin.token || "")) await phoneJoin.start();
    if (!/^[a-f0-9]{32}$/.test(phoneJoin.token || "")) {
      throw new Error("휴대폰 연결을 아직 준비하지 못했습니다.");
    }
    let changed;
    try {
      changed = phoneJoin.setPhoneCount(next);
    } catch (err) {
      send({ type: "phone-join", info: phoneJoin.info() });
      throw err;
    }
    try {
      for (const connectionId of changed.added) {
        await writeLectureJoin(connectionId);
      }
      for (const connectionId of changed.removed) {
        try { await firebase.remove(`lectureJoins/${connectionId}`); } catch (_) { /* 이미 없는 칸은 넘어갑니다 */ }
      }
    } catch (_) {
      changed.added.forEach((connectionId) => phoneJoin.dropDesk(connectionId));
      send({ type: "phone-join", info: phoneJoin.info() });
      throw new Error("휴대폰 QR을 만들지 못했습니다. 다시 시도해 주세요.");
    }
    await phoneJoin.refreshQrs();
    writeSettings({ phoneCount: next });
    send({ type: "phone-join", info: phoneJoin.info() });
    publishRoom();
    if (!fromDesired) await mirrorDesiredPhoneCount(next);
    return phoneJoin.info();
  }

  async function applyDesired(raw) {
    if (!roomChurchId) return;
    // 적용 중이면 최신 desired만 남겨 두고, 끝난 뒤 바로 이어서 적용합니다.
    if (applying) {
      pendingDesired = raw;
      return;
    }
    const plan = roomSync.actionsFor(appliedRev, raw);
    if (!plan.actions.length) return;
    applying = true;
    let startFailed = false;
    try {
      for (const action of plan.actions) {
        try {
          if (action.type === "showName") engine.setShowPreacherName(action.on);
          else if (action.type === "languages") {
            await engine.setTargets(roomChurchId, action.targets, action.spoken);
            // 자막링크 QR은 고른 언어가 바뀌면 바로 다시 그립니다.
            send({ type: "caption-links", spoken: action.spoken, targets: action.targets });
          }
          else if (action.type === "kind" && action.sessionKind) writeSettings({ sessionKind: action.sessionKind });
          else if (action.type === "sensitivity" || action.type === "speech") applyDeskStyle(action);
          else if (action.type === "captionSource") {
            const next = engine.setCaptionSource(action);
            writeSettings({
              captionSourceMode: next.captionSourceMode,
              ppHoldSec: next.ppHoldSec,
              ppHybridGraceSec: next.ppHybridGraceSec,
              ppStripLabels: next.ppStripLabels,
            });
          }
          else if (action.type === "phones") await applyPhoneCount(action.phoneCount, { fromDesired: true });
          else if (action.type === "preacher") applyPreacherName(action.name);
          else if (action.type === "sheet") await applySheet(action);
          else if (action.type === "input") await applyInput(action);
          else if (action.type === "running" && action.on && !engine.running) {
            await beginBroadcast({
              sessionKind: action.sessionKind,
              spoken: action.spoken,
              targets: action.targets,
              sensitivity: action.sensitivity,
              preacherName: action.preacherName,
            });
          } else if (action.type === "running" && !action.on && engine.running) await endBroadcast();
        } catch (err) {
          note(err);
          // 시작/종료 실패는 같은 rev를 다시 시도할 수 있게 남깁니다.
          if (action.type === "running") {
            startFailed = true;
            break;
          }
        }
      }
      if (!startFailed) appliedRev = plan.rev;
    } finally {
      applying = false;
      publishRoom();
      if (pendingDesired) {
        const next = pendingDesired;
        pendingDesired = null;
        await applyDesired(next);
      }
    }
  }

  function watchRoom(churchId) {
    if (!churchId) return;
    if (churchId === roomChurchId && stopDesired) return;
    if (stopDesired) stopDesired();
    roomChurchId = churchId;
    if (placeNameCache.id !== churchId) placeNameCache = { id: "", name: "" };
    appliedRev = 0;
    // 앱을 켠 직후 이전 종료에서 남은 「시작」은 먼저 끈 뒤 desired를 듣습니다. 시작은 desk에서 다시 누릅니다.
    clearDesiredRunning().catch(() => null).then(() => {
      if (roomChurchId !== churchId || stopDesired) return;
      stopDesired = firebase.listen(`churches/${churchId}/room/desired`, (value) => {
        applyDesired(value).catch((err) => note(err));
      });
    });
    publishRoom();
  }

  function leaveRoom() {
    if (stopDesired) stopDesired();
    stopDesired = null;
    roomChurchId = "";
    lastStatus = null;
    placeNameCache = { id: "", name: "" };
    appliedRev = 0;
  }

  ipcMain.handle("settings:get", () => {
    const saved = readSettings();
    if (!Array.isArray(saved.targets) || !saved.targets.length) {
      saved.targets = catalog.defaultSelectedTargets();
    }
    if (!saved.sensitivity) saved.sensitivity = "normal";
    saved.spoken = catalog.spokenLanguage(saved.spoken);
    return presentSettings(saved);
  });
  ipcMain.handle("settings:set", (_event, patch) => presentSettings(writeSettings(patch || {})));
  ipcMain.handle("catalog", () => ({
    languages: catalog.languages.map((lang) => ({
      code: lang.code,
      name: lang.name,
      nameEn: lang.nameEn,
      flag: lang.flag,
      defaultSelected: !!lang.defaultSelected,
      defaultFont: catalog.subtitleFontId(undefined, lang.code),
    })),
    subtitleFonts: catalog.subtitleFonts.map((face) => ({ id: face.id, label: face.label })),
    pagesBase: catalog.pagesBase,
    defaultTargets: catalog.defaultSelectedTargets(),
  }));
  ipcMain.handle("auth:status", async () => {
    const saved = secrets.readSession(userDir());
    if (!saved) return { signedIn: false, operator: false, email: "", church: null, keyReady: Boolean(resolveKey()) };
    try {
      if (operator.isOperatorEmail(saved.email)) {
        await ensureAuth();
        const adminUid = await firebase.get("admin/uid");
        if (!operator.isOperatorAccount(secrets.readSession(userDir()), typeof adminUid === "string" ? adminUid : "")) {
          idToken = "";
          tokenExpiresAt = 0;
          firebase.setIdToken("");
          secrets.clearSession(userDir());
          return { signedIn: false, operator: false, email: "", church: null, keyReady: Boolean(resolveKey()) };
        }
        return { signedIn: false, operator: false, email: "", church: null, keyReady: false };
      }
      const church = await requireChurch();
      watchRoom(church.id);
      return {
        signedIn: true,
        operator: false,
        email: saved.email,
        church: publicChurch(church),
        keyReady: Boolean(await cachePlatformKey()),
      };
    } catch (err) {
      const message = err && err.message ? err.message : "";
      if (/다시 로그인|연결된 방송 계정|맞지 않습니다/.test(message)) {
        idToken = "";
        tokenExpiresAt = 0;
        firebase.setIdToken("");
        secrets.clearSession(userDir());
      }
      return { signedIn: false, email: "", church: null, keyReady: Boolean(resolveKey()) };
    }
  });
  ipcMain.handle("auth:signIn", async (_event, email, password) => {
    if (!catalog.validAdminEmail(email) || !catalog.validAdminPassword(password)) {
      throw new Error("이메일과 비밀번호를 확인해 주세요. 비밀번호는 6자 이상입니다.");
    }
    const session = await googleAuth.signIn(String(email).trim(), password);
    idToken = session.idToken;
    tokenExpiresAt = Date.now() + session.expiresIn * 1000;
    firebase.setIdToken(idToken);
    secrets.writeSession(userDir(), {
      refreshToken: session.refreshToken,
      email: session.email,
      localId: session.localId,
    });
    try {
      if (operator.isOperatorEmail(session.email)) {
        const adminUid = await firebase.get("admin/uid");
        if (!operator.isOperatorAccount(session, typeof adminUid === "string" ? adminUid : "")) {
          throw new Error("이 계정은 운영 화면을 열 수 없습니다.");
        }
        throw new Error("계정 사용은 설정 앱에서 합니다.");
      }
      const church = await requireChurch();
      watchRoom(church.id);
      return {
        signedIn: true,
        operator: false,
        email: session.email,
        church: publicChurch(church),
        keyReady: Boolean(await cachePlatformKey()),
      };
    } catch (err) {
      idToken = "";
      tokenExpiresAt = 0;
      firebase.setIdToken("");
      secrets.clearSession(userDir());
      throw err;
    }
  });
  ipcMain.handle("auth:signOut", async () => {
    if (engine && engine.running) throw new Error("방송을 종료한 다음 로그아웃해 주세요.");
    idToken = "";
    tokenExpiresAt = 0;
    firebase.setIdToken("");
    secrets.clearSession(userDir());
    leaveRoom();
    return { signedIn: false };
  });
  ipcMain.handle("operator:list", async () => {
    await operatorGate();
    const index = await firebase.get("churchIndex");
    const entries = index && typeof index === "object" ? Object.entries(index) : [];
    const accounts = [];
    for (const [id, row] of entries) {
      if (!catalog.isChurchId(id) || !row || typeof row !== "object") continue;
      const [billing, usage, sessionIndex] = await Promise.all([
        firebase.get(`churches/${id}/billing`),
        firebase.get(`churches/${id}/live/usage`),
        firebase.get(`churches/${id}/sessionIndex`),
      ]);
      accounts.push(operator.accountRow(id, row, billing, usage, sessionIndex));
    }
    accounts.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    return { accounts };
  });
  ipcMain.handle("operator:credit", async (_event, accountId, amountKrw) => {
    const session = await operatorGate();
    if (!catalog.isChurchId(accountId)) throw new Error("계정을 골라 주세요.");
    const amount = Math.round(Number(amountKrw) || 0);
    if (amount <= 0) throw new Error("충전할 금액을 적으세요");
    const index = await firebase.get("churchIndex");
    if (!index || typeof index !== "object" || !index[accountId]) throw new Error("계정을 찾지 못했습니다.");
    const billing = (await firebase.get(`churches/${accountId}/billing`)) || {};
    const update = operator.creditUpdate({
      balance: billing.balance,
      amount,
      accountId,
      who: session.localId,
      now: Date.now(),
    });
    if (!update.ok) throw new Error("선불 잔액을 더하지 못했습니다.");
    await firebase.update(`churches/${accountId}/billing`, update.patch);
    return { balanceKrw: update.balance, balanceLabel: update.balanceLabel };
  });
  ipcMain.handle("operator:testPeriod", async () => {
    await operatorGate();
    return { on: (await firebase.get("billing/testPeriod")) === true };
  });
  ipcMain.handle("operator:setTestPeriod", async (_event, on) => {
    await operatorGate();
    const next = on === true;
    await firebase.set("billing/testPeriod", next);
    return { on: next };
  });
  ipcMain.handle("church:current", async () => {
    const church = await requireChurch();
    // live/settings·preachers·billing 은 churches/{id} 부모 읽기(account/uid)에 묶여 있다.
    // 로그인 직후 여기 401이 나도 로그인 자체는 유지되게, 칸마다 넘긴다.
    let settings = null;
    try {
      settings = await firebase.get(`churches/${church.id}/live/settings`);
    } catch (_) {
      settings = null;
    }
    const staged = stageSummary(church.id);
    let balanceKrw = 0;
    try {
      balanceKrw = (await engine.previewCharge(church.id, [])).balanceKrw;
    } catch (_) {
      balanceKrw = 0;
    }
    let preachers = [];
    try {
      preachers = await firebase.listPreachers(church.id);
    } catch (_) {
      preachers = [];
    }
    return {
      church: publicChurch(church),
      style: catalog.styleFromSettings(settings),
      preachers,
      bulletin: staged ? { fileName: staged.fileName, extracted: staged.extracted } : null,
      keyReady: Boolean(await cachePlatformKey()),
      balanceKrw,
    };
  });
  ipcMain.handle("billing:preview", async (_event, targets, spoken, extraChannels) => {
    const church = await requireChurch();
    return engine.previewCharge(church.id, targets, spoken, extraChannels);
  });
  ipcMain.handle("style:set", async (_event, style) => {
    const church = await requireChurch();
    return engine.saveStyle(church.id, style || {});
  });
  ipcMain.handle("preachers:save", async (_event, payload) => {
    const church = await requireChurch();
    const name = payload && typeof payload.name === "string" ? payload.name.trim() : "";
    if (!name) throw new Error("강연자 이름을 입력해 주세요.");
    const id = payload && catalog.isPreacherId(payload.id) ? payload.id : catalog.makePreacherId(name);
    const existing = (await firebase.listPreachers(church.id)).find((item) => item.id === id);
    const sense = payload && (payload.sensitivity === "high" || payload.sensitivity === "low")
      ? payload.sensitivity
      : (existing && existing.sensitivity) || "normal";
    return firebase.savePreacher(church.id, id, {
      name,
      traits: payload && typeof payload.traits === "string" ? payload.traits : "",
      corrections: payload && typeof payload.corrections === "string" ? payload.corrections : "",
      terms: payload && typeof payload.terms === "string" ? payload.terms : "",
      sensitivity: sense,
      pausePoints: existing ? existing.pausePoints : "",
      accuracy: existing ? existing.accuracy : "",
      naturalness: existing ? existing.naturalness : "",
      sermonCount: existing ? existing.sermonCount : 0,
      createdAt: existing && existing.createdAt ? existing.createdAt : Date.now(),
    });
  });
  ipcMain.handle("bulletin:pick", async () => {
    const church = await requireChurch();
    const picked = await dialog.showOpenDialog(win, {
      title: "진행자료 사진",
      properties: ["openFile"],
      filters: [{ name: "이미지", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const dir = bulletinDir(church.id);
    const stored = bulletinLib.stageBulletin(dir, picked.filePaths[0]);
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
      path: stored.absolutePath,
      fileName: stored.fileName,
    }));
    const key = await cachePlatformKey();
    if (!key) {
      return {
        fileName: stored.fileName,
        extracted: null,
        error: "이 컴퓨터에 번역 키가 없어 진행자료를 아직 분석하지 못했습니다. 사진은 이 PC에 저장했습니다.",
      };
    }
    try {
      const extracted = await bulletinLib.analyzeBulletinImage({
        apiKey: key,
        model: church.model,
        imagePath: stored.absolutePath,
      });
      bulletinLib.writeExtractionFile(dir, stored.fileName, extracted);
      return { fileName: stored.fileName, extracted };
    } catch (err) {
      return { fileName: stored.fileName, extracted: null, error: catalog.redactSecrets(err.message || String(err)) };
    }
  });
  ipcMain.handle("platform:keyStatus", async () => ({ configured: Boolean(resolveKey()) }));
  ipcMain.handle("phone:set-count", async (_event, count) => applyPhoneCount(count));
  ipcMain.handle("phone:add-channel", async () => {
    if (!phoneJoin || !phoneJoin.sessionOpen) {
      throw new Error("방송을 시작한 뒤에 휴대폰 채널을 추가할 수 있습니다.");
    }
    const desk = phoneJoin.addDesk();
    try {
      await writeLectureJoin(desk.connectionId);
    } catch (err) {
      phoneJoin.dropDesk(desk.connectionId);
      send({ type: "phone-join", info: phoneJoin.info() });
      throw new Error("휴대폰 칸을 열지 못했습니다. 다시 시도해 주세요.");
    }
    await phoneJoin.refreshQrs();
    send({ type: "phone-join", info: phoneJoin.info() });
    return { connectionId: desk.connectionId };
  });
  ipcMain.handle("phone:info", () => (phoneJoin ? phoneJoin.info() : {
    url: "",
    qrDataUrl: "",
    host: "",
    ips: [],
    note: "송출 컴퓨터를 같은 Wi-Fi에 연결하면 참여 주소가 나옵니다.",
  }));
  ipcMain.on("phone-answer", (_event, msg) => {
    if (!phoneJoin || !msg || typeof msg !== "object") return;
    if (msg.type === "ready") {
      flushPhone();
      return;
    }
    if (msg.type === "answer") {
      phoneJoin.publishAnswer(msg.peerId, msg.sdp).catch((err) => {
        send({ type: "log", level: "error", text: err.message || String(err) });
      });
      return;
    }
    if (msg.type === "macIce") {
      phoneJoin.publishMacIce(msg).catch((err) => {
        send({ type: "log", level: "error", text: err.message || String(err) });
      });
      return;
    }
    if (msg.type === "text") phoneJoin.ingestText(msg.peerId, msg.text);
    else if (msg.type === "pcm") phoneJoin.ingestPcm(msg.peerId, pcmFromSignal(msg.pcm));
    else if (msg.type === "leave") phoneJoin.peerLeft(msg.peerId);
    else if (msg.type === "error" && msg.message) {
      if (msg.peerId) phoneJoin.forgetOffer(msg.peerId);
      send({ type: "log", level: "error", text: String(msg.message) });
    }
  });
  ipcMain.handle("devices:list", () => {
    try {
      return engine.listDevices();
    } catch (err) {
      return { devices: [], notes: [err.message || String(err)] };
    }
  });
  ipcMain.handle("dialog:folder", async () => {
    const result = await dialog.showOpenDialog(win, {
      title: "텍스트를 저장할 폴더",
      properties: ["openDirectory", "createDirectory"],
      securityScopedBookmarks: true,
    });
    if (result.canceled || !result.filePaths[0]) return "";
    const folder = result.filePaths[0];
    const bookmark = Array.isArray(result.bookmarks) ? String(result.bookmarks[0] || "") : "";
    if (process.mas === true && !bookmark) return "";
    writeSettings({ folder, folderBookmark: bookmark }, { internal: true });
    if (!openSavedFolder(readSettings())) {
      writeSettings({ folder: "", folderBookmark: "" }, { internal: true });
      return "";
    }
    return folder;
  });
  ipcMain.handle("app:open-settings", () => {
    openSettingsApp();
    return true;
  });
  ipcMain.handle("audio:monitor", (_event, deviceKey, channel) => {
    const snap = engine.monitor(deviceKey, channel);
    const key = engine.device && engine.device.key ? engine.device.key : String(deviceKey || "");
    if (key) writeSettings({ deviceKey: key });
    return snap;
  });
  ipcMain.handle("audio:channel", (_event, index) => engine.setChannel(index));
  ipcMain.handle("spoken:set", async (_event, spoken) => {
    const church = await requireChurch();
    return engine.setSpoken(church.id, spoken);
  });
  ipcMain.handle("channel:spoken", async (_event, index, spoken) => {
    const church = await requireChurch();
    return engine.setChannelSpoken(church.id, index, spoken);
  });
  ipcMain.handle("preacher:show-name", (_event, on) => engine.setShowPreacherName(on));
  ipcMain.handle("source-style:set", (_event, key, style) => engine.applySourceStyle(key, style));
  ipcMain.handle("channel:caption", (_event, index, patch) => engine.setChannelCaption(index, patch || {}));
  ipcMain.handle("phone:display", (_event, connectionId, patch) => {
    const next = patch || {};
    try {
      const shown = engine.setPhoneDisplay(connectionId, next);
      if (phoneJoin) phoneJoin.setDisplay(connectionId, { ...shown, spoken: next.spoken });
      return shown;
    } catch (err) {
      // 아직 안 들어온 휴대폰 칸은 연결 기록(이름·말하는 언어)만 바꿉니다.
      if (phoneJoin) {
        const saved = phoneJoin.setDisplay(connectionId, next);
        if (saved) return saved;
      }
      throw err;
    }
  });
  ipcMain.handle("channel:on", async (_event, index, on) => {
    const church = await requireChurch();
    return engine.setChannelOn(church.id, index, on);
  });
  ipcMain.handle("input:live", (_event, index, on) => engine.setInputLive(index, on));
  ipcMain.handle("targets:set", async (_event, _churchId, targets, spoken) => {
    const church = await requireChurch();
    return engine.setTargets(church.id, targets, spoken);
  });
  ipcMain.handle("links", async (_event, _churchId, targets, spoken) => {
    const church = await requireChurch();
    const saved = readSettings();
    const source = catalog.spokenLanguage(
      spoken || (engine && engine.spoken) || saved.spoken || "ko",
    );
    const picked = Array.isArray(targets) && targets.length
      ? targets
      : (engine && Array.isArray(engine.outputs) && engine.outputs.length
        ? engine.outputs
        : (saved.targets || []));
    const codes = [source, ...catalog.translationTargets(picked, source)];
    const home = catalog.homeLink(catalog.pagesBase, church.id);
    const makeQr = (url) => QRCode.toDataURL(url, { margin: 1, width: 320, errorCorrectionLevel: "M" });
    const items = [];
    for (const item of catalog.buildLinks(catalog.pagesBase, church.id, codes)) {
      items.push({
        ...item,
        // 성도 자막·OBS 주소는 catalog.buildLinks 형식을 그대로 씁니다.
        listenQr: await makeQr(item.listen),
        overlayQr: await makeQr(item.overlay),
      });
    }
    return {
      home,
      homeQr: await makeQr(home),
      items,
    };
  });
  ipcMain.handle("save-image", async (_event, dataUrl, suggestedName) => {
    const raw = String(dataUrl || "");
    const match = /^data:image\/(png|jpeg|jpg);base64,(.+)$/i.exec(raw);
    if (!match) throw new Error("그림을 저장하지 못했습니다.");
    const ext = match[1].toLowerCase() === "png" ? "png" : "jpg";
    const safe = String(suggestedName || `자막.${ext}`).replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80);
    const result = await dialog.showSaveDialog(win || undefined, {
      title: "QR 저장",
      defaultPath: safe.endsWith(`.${ext}`) ? safe : `${safe}.${ext}`,
      filters: [{ name: "그림", extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    fs.writeFileSync(result.filePath, Buffer.from(match[2], "base64"));
    return { saved: true, path: result.filePath };
  });
  async function beginBroadcast(opts) {
    const church = await requireChurch();
    const saved = readSettings();
    if (!openSavedFolder(saved)) {
      throw new Error("저장 폴더를 다시 선택해 주세요. 고른 폴더에 기록을 만들 수 없습니다.");
    }
    const staged = stageSummary(church.id);
    const spoken = catalog.spokenLanguage((opts && opts.spoken) || engine.spoken || saved.spoken || "ko");
    const targets = Array.isArray(opts && opts.targets) && opts.targets.length
      ? opts.targets
      : (Array.isArray(engine.outputs) && engine.outputs.length ? engine.outputs : (saved.targets || []));
    // 다른 계정에 남은 강연자 아이디(형식만 맞는 값)는 이 계정 목록에 없으면 버립니다.
    const preachers = await firebase.listPreachers(church.id);
    let preacherId = (opts && opts.preacherId) || saved.preacherId || "";
    if (!catalog.isPreacherId(preacherId) || !preachers.some((row) => row && row.id === preacherId)) {
      preacherId = preachers[0] && preachers[0].id ? preachers[0].id : "";
      if (preacherId) writeSettings({ preacherId });
    }
    if (!catalog.isPreacherId(preacherId)) {
      throw new Error("등록된 이름이 없습니다. 관리 페이지에서 이름을 먼저 등록해 주세요.");
    }
    const kinds = ["강연", "예배", "회의", "설교", "강의", "연설", "행사"];
    const sessionKind = kinds.includes(opts && opts.sessionKind)
      ? opts.sessionKind
      : (kinds.includes(saved.sessionKind) ? saved.sessionKind : "강연");
    const deskSpeech = saved.deskSpeech && typeof saved.deskSpeech === "object" ? saved.deskSpeech : {};
    // 저장된 키가 없어도 기본 마이크를 엽니다. 마이크 무신호(레벨 0)는 시작을 막지 않습니다.
    if (!engine.capture.opened) {
      const key = (opts && opts.deviceKey) || saved.deviceKey || "";
      engine.monitor(key, Number(opts && opts.channel) || 0);
      const openedKey = engine.device && engine.device.key ? engine.device.key : "";
      if (openedKey) writeSettings({ deviceKey: openedKey });
    }
    const started = await engine.start({
      ...(opts || {}),
      folder: saved.folder,
      apiKey: await cachePlatformKey(),
      churchId: church.id,
      preacherId,
      sessionKind,
      spoken,
      targets,
      deviceKey: (opts && opts.deviceKey) || saved.deviceKey || (engine.device && engine.device.key) || "",
      sensitivity: (opts && opts.sensitivity) || saved.sensitivity || "normal",
      speechStyle: {
        traits: deskSpeech.traits || "",
        corrections: deskSpeech.corrections || "",
        terms: deskSpeech.terms || "",
        sensitivity: (opts && opts.sensitivity) || saved.sensitivity || "normal",
      },
      showPreacherName: engine.showPreacherName !== false,
      channels: engine.publicChannels(),
      bulletinPath: staged ? staged.path : "",
      bulletinExtracted: staged ? staged.extracted : null,
      bulletinMaterialKind: staged ? staged.materialKind : "",
    });
    if (started && started.already) {
      if (phoneJoin) send({ type: "phone-join", info: phoneJoin.info() });
      return {
        already: true,
        folderName: started.folderName,
        dir: started.dir,
        targets: started.targets,
        channels: started.channels || [],
      };
    }
    if (opts && opts.preacherName) {
      engine.preacherName = String(opts.preacherName).slice(0, 40);
      engine.setShowPreacherName(engine.showPreacherName !== false);
    }
    clearHearing();
    if (phoneJoin) {
      let opened = [];
      try {
        const desk = await phoneJoin.openSession();
        opened = phoneJoin.desks.map((item) => item.connectionId).filter(Boolean);
        if (!opened.length && desk.connectionId) opened = [desk.connectionId];
        for (const connectionId of opened) {
          await writeLectureJoin(connectionId);
        }
        await phoneJoin.refreshQrs();
        send({ type: "phone-join", info: phoneJoin.info() });
      } catch (err) {
        const created = phoneJoin.closeSession();
        const ids = created.length ? created : opened;
        for (const connectionId of ids) {
          try { await firebase.remove(`lectureJoins/${connectionId}`); } catch (_) { /* 없는 번호는 지울 것이 없습니다 */ }
        }
        send({ type: "phone-join", info: phoneJoin.info() });
        try { await engine.stop(); } catch (_) { /* 시작이 취소되면 방송도 멈춥니다 */ }
        throw new Error("휴대폰 QR을 열지 못했습니다. 방송을 다시 시작해 주세요.");
      }
    }
    return {
      folderName: started.folderName,
      dir: started.dir,
      targets: started.targets,
      channels: started.channels || [],
    };
  }

  async function endBroadcast() {
    const stopped = await engine.stop();
    clearHearing();
    const ids = phoneJoin ? phoneJoin.closeSession() : [];
    const fresh = phoneJoin && Array.isArray(phoneJoin.preparedAfterClose) ? phoneJoin.preparedAfterClose : [];
    if (phoneJoin) {
      await phoneJoin.refreshQrs();
      send({ type: "phone-join", info: phoneJoin.info() });
    }
    for (const connectionId of ids) {
      try { await firebase.remove(`lectureJoins/${connectionId}`); } catch (_) { /* 이미 지워진 번호는 무시합니다 */ }
    }
    for (const connectionId of fresh) {
      try { await writeLectureJoin(connectionId); } catch (_) { /* 다음 시작 때 다시 엽니다 */ }
    }
    // desired.running 도 같이 꺼, 앱을 다시 켤 때 「방송 중」·자동 시작이 남지 않게 합니다.
    try { await clearDesiredRunning(); } catch (_) { /* status 기록으로 화면은 맞춥니다 */ }
    // 종료 직후 빈 모니터를 room/status에 올려, desk가 이전 방송 글을 다시 읽지 않게 합니다.
    try { await publishIdleStatus(); } catch (_) { publishRoom(); }
    return stopped;
  }

  shutdownBroadcast = async () => {
    if (!engine) return;
    try {
      if (engine.running) await endBroadcast();
      else {
        try { await clearDesiredRunning(); } catch (_) { /* 아래 status로 맞춥니다 */ }
        try { await publishIdleStatus(); } catch (_) { /* 종료 중이라 다음 실행에서 덮습니다 */ }
      }
    } finally {
      try { engine.capture.stop(); } catch (_) { /* 이미 닫힌 장치는 무시합니다 */ }
    }
  };

  ipcMain.handle("broadcast:start", (_event, opts) => beginBroadcast(opts));
  ipcMain.handle("broadcast:stop", () => endBroadcast());
  ipcMain.handle("broadcast:pause", async () => {
    const result = await engine.pause();
    publishRoom();
    return result;
  });
  ipcMain.handle("broadcast:resume", async () => {
    const result = await engine.resume();
    publishRoom();
    return result;
  });

  // 앱 화면도 웹 설정과 같은 desired 명령을 씁니다. 그래서 두 화면이 서로 같은 값을 봅니다.
  ipcMain.handle("room:command", async (_event, patch) => {
    const church = await requireChurch();
    watchRoom(church.id);
    const current = await firebase.get(`churches/${church.id}/room/desired`);
    const next = roomSync.withRev(current, patch && typeof patch === "object" ? patch : {});
    await firebase.set(`churches/${church.id}/room/desired`, next);
    await applyDesired(next);
    return { rev: next.rev };
  });
  ipcMain.handle("room:status", async () => {
    await publishStatus();
    return lastStatus;
  });
  ipcMain.handle("glossary:get", async () => {
    const church = await requireChurch();
    const raw = await firebase.get(`churches/${church.id}/glossary`);
    return typeof raw === "string" && raw.trim() ? raw : catalog.defaultGlossary(church.name || "");
  });
  ipcMain.handle("glossary:set", async (_event, text) => {
    const church = await requireChurch();
    const body = String(text || "").trim();
    if (!body) throw new Error("용어집이 비어 있습니다. 한 줄 이상 적어 주세요.");
    if (body.length > 12000) throw new Error("용어집이 너무 깁니다. 12,000자 이하로 줄여 주세요.");
    await firebase.set(`churches/${church.id}/glossary`, body);
    return body;
  });
  ipcMain.handle("glossary:reset", async () => {
    const church = await requireChurch();
    const body = catalog.defaultGlossary(church.name || "");
    await firebase.set(`churches/${church.id}/glossary`, body);
    return body;
  });
  ipcMain.handle("preachers:list", async () => {
    const church = await requireChurch();
    return firebase.listPreachers(church.id);
  });
  ipcMain.handle("style:get", async () => {
    const church = await requireChurch();
    const existing = await firebase.get(`churches/${church.id}/live/settings`);
    return catalog.styleFromSettings(existing || catalog.defaultLiveSettings());
  });
  ipcMain.handle("phone:drop", async (_event, connectionId) => {
    await ensureAuth();
    const id = orgServices.normalizeConnectionId(connectionId);
    if (!phoneJoin || !phoneJoin.dropDesk(id)) throw new Error("연결된 휴대폰 칸은 뺄 수 없습니다.");
    phoneJoin.countChosen = true;
    phoneJoin.phoneCount = phoneJoin.desks.length;
    try { await firebase.remove(`lectureJoins/${id}`); } catch (_) { /* 이미 없는 번호는 지울 것이 없습니다 */ }
    writeSettings({ phoneCount: phoneJoin.phoneCount });
    send({ type: "phone-join", info: phoneJoin.info() });
    publishRoom();
    await mirrorDesiredPhoneCount(phoneJoin.phoneCount);
    return phoneJoin.info();
  });
  ipcMain.handle("session:export", async (_event, opts) => {
    const church = await requireChurch();
    const dir = engine.sessionDir;
    if (!dir || !fs.existsSync(dir)) throw new Error("내보낼 방송 기록이 없습니다.");
    const include = {
      source: !(opts && opts.source === false),
      translations: !(opts && opts.translations === false),
      summary: !(opts && opts.summary === false),
    };
    const texts = sessionExport.readSessionTexts(dir, engine.spoken || readSettings().spoken || "ko");
    let summary = "";
    let summaryError = "";
    if (include.summary) {
      try {
        summary = await sessionExport.summarize({
          apiKey: await cachePlatformKey(),
          model: church.model,
          text: texts.source.text,
        });
      } catch (err) {
        summaryError = userText(err);
      }
    }
    const title = `${orgServices.cleanPlaceName(church.name) || "통역 기록"} · ${engine.folderName || ""}`.trim();
    const file = path.join(dir, sessionExport.exportFileName(engine.folderName));
    fs.writeFileSync(file, sessionExport.buildExport({ title, texts, summary, include }), "utf8");
    shell.showItemInFolder(file);
    return { path: file, summary, summaryError };
  });
  ipcMain.handle("copy", (_event, text) => {
    clipboard.writeText(String(text || ""));
    return true;
  });
  ipcMain.handle("open-external", (_event, url) => {
    if (typeof url === "string" && /^https:\/\/[^\s]+$/.test(url)) return shell.openExternal(url);
    return false;
  });
  ipcMain.handle("show-session", () => {
    if (engine.sessionDir && fs.existsSync(engine.sessionDir)) {
      shell.showItemInFolder(engine.sessionDir);
      return engine.sessionDir;
    }
    return "";
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(async () => {
    let agreed = false;
    try {
      agreed = await consent.askConsent(dialog);
    } catch (_) {
      agreed = false;
    }
    if (!agreed) {
      quitting = true;
      app.quit();
      return;
    }
    engine = new Engine(send, {
      readLocalPrepaid,
      writeLocalPrepaid,
    });
    phoneJoin = new PhoneJoin({
      onHello: (phone) => {
        // 설정·방송실에서 미리 고른 말하는 언어가 있으면 그 값을 씁니다.
        const desk = (phoneJoin.desks || []).find((item) => item.connectionId === phone.connectionId);
        const preferred = desk && desk.operatorSpoken;
        const spoken = preferred && catalog.langByCode[preferred] ? preferred : phone.spoken;
        return engine.acceptPhone({ ...phone, spoken });
      },
      onPcm: (phoneId, pcm) => engine.pushPhonePcm(phoneId, pcm),
      onLine: (phoneId, text) => engine.hearPhoneLine(phoneId, text),
      onLeave: (phoneId) => engine.markPhoneAway(phoneId),
      onChange: () => {
        if (!phoneJoin) return;
        send({ type: "phone-join", info: phoneJoin.info() });
      },
      onError: (err) => send({ type: "log", level: "error", text: err.message || String(err) }),
    });
    phoneJoin.attachLink({
      offer: (msg) => sendPhone({ type: "offer", peerId: msg.peerId, sdp: msg.sdp }),
      ice: (msg) => sendPhone({
        type: "phoneIce",
        peerId: msg.peerId,
        candidate: msg.candidate,
        sdpMid: msg.sdpMid,
        sdpMLineIndex: msg.sdpMLineIndex,
      }),
      send: (peerId, text) => sendPhone({ type: "send", peerId, text }),
      close: (peerId) => sendPhone({ type: "close", peerId }),
    });
    engine.bindPhoneLink((phoneId, listening) => phoneJoin.setListening(phoneId, listening));
    registerIpc();
    createWindow();
    createPhoneWindow();
    phoneJoin.start().then((info) => {
      send({ type: "phone-join", info });
      if (info.url) send({ type: "log", level: "info", text: `휴대폰 마이크 참여 주소: ${info.url}` });
      phoneTimer = setInterval(() => {
        if (!phoneJoin) return;
        phoneJoin.refresh().then((next) => {
          if (next && next.changed) send({ type: "phone-join", info: next });
        }).catch((err) => {
          send({ type: "log", level: "error", text: err.message || String(err) });
        });
      }, 15000);
    }).catch((err) => {
      send({ type: "log", level: "error", text: err.message || String(err) });
    });
  });
  app.on("window-all-closed", () => app.quit());
  function closePhones() {
    if (phoneTimer) {
      clearInterval(phoneTimer);
      phoneTimer = null;
    }
    phoneReady = false;
    phoneQueue.length = 0;
    if (phoneWin && !phoneWin.isDestroyed()) {
      const closingWindow = phoneWin;
      phoneWin = null;
      closingWindow.destroy();
    }
    if (!phoneJoin) return;
    const closing = phoneJoin;
    phoneJoin = null;
    closing.stop().catch(() => {});
  }

  app.on("before-quit", (event) => {
    closePhones();
    if (quitting || !engine) {
      releaseFolder();
      return;
    }
    // 종료 시 방송 끄기 + desired.running 해제 + status 반영. 안 하면 「방송 중」이 남거나 재실행 때 다시 켜집니다.
    event.preventDefault();
    shutdownBroadcast().finally(() => {
      releaseFolder();
      quitting = true;
      app.quit();
    });
  });
}
