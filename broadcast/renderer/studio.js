const api = window.broadcast;
const cat = LI.catalog;
const $ = (id) => document.getElementById(id);

const MAX_LINES = 400;
const MAX_PREVIEW = 60;
const SPEAK_LEVEL = 0.04;
const MATERIAL_SLOTS = {
  강연: [["강연자료", "순서·슬라이드·원고"]],
  예배: [["주보", "순서·제목·설교자"], ["성경말씀", "본문·구절"], ["찬송가", "곡 제목·가사"], ["공동기도문", "함께 읽는 글"]],
  회의: [["회의자료", "안건·순서"]],
  "": [["기초자료", "순서·제목·고유명"]],
};

const state = {
  email: "",
  church: null,
  status: null,
  settings: {},
  channels: [],
  phoneInfo: { channels: [] },
  levels: new Map(),
  loudAt: new Map(),
  lines: [],
  lineByKey: new Map(),
  live: new Map(),
  previews: new Map(),
  activeLang: "",
  favorites: [],
  shownMics: new Set(),
  links: null,
  channelKey: "",
  lastNotice: "",
  speechDirty: false,
  speechKey: "",
  style: null,
  editingKey: "",
};
const speechEditors = {};

function personText(err) {
  const raw = err && err.message ? err.message : err;
  if (typeof UserText !== "undefined" && UserText.userText) return UserText.userText(raw);
  const text = String(raw || "").trim();
  if (!text || /firebase|permission denied|401|error:|https?:|at\s+\S/i.test(text)) return "다시 시도해 주세요.";
  return text.slice(0, 180);
}

let toastTimer = null;
function toast(text, error) {
  const box = $("toast");
  if (!text) return;
  box.textContent = text;
  box.classList.toggle("error", !!error);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, error ? 7000 : 3500);
}

async function run(task, msgEl) {
  try {
    return await task();
  } catch (err) {
    if (msgEl) msgEl.textContent = personText(err);
    else toast(personText(err), true);
    return undefined;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, className, onClick) {
  const btn = el("button", className, label);
  btn.type = "button";
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

function markChoice(box, attr, value) {
  box.querySelectorAll(`button[${attr}]`).forEach((btn) => {
    btn.classList.toggle("on", btn.getAttribute(attr) === value);
  });
}

function choiceValue(box, attr, fallback) {
  const on = box.querySelector("button.on");
  return on ? on.getAttribute(attr) : fallback;
}

function idle(node) {
  return document.activeElement !== node;
}

function langName(code) {
  const lang = cat.langByCode[code];
  return lang ? lang.name : code;
}

function langChip(code) {
  const lang = cat.langByCode[code];
  return lang ? `${lang.flag || ""} ${lang.name}`.trim() : code;
}

function spoken() {
  return (state.status && state.status.spoken) || state.settings.spoken || "ko";
}

function stripName(text, name) {
  const body = String(text || "").trim();
  const who = String(name || "").trim();
  if (who && (body.startsWith(`${who}:`) || body.startsWith(`${who}：`))) return body.slice(who.length + 1).trim();
  return body;
}

function meterWidth(peak) {
  return `${Math.max(0, Math.min(100, Math.round((Number(peak) || 0) * 280)))}%`;
}

async function saveLocal(patch) {
  state.settings = { ...state.settings, ...patch };
  try {
    await api.saveSettings(patch);
  } catch (_) { /* 이 PC 설정 저장 실패는 다음 변경에서 다시 씁니다 */ }
}

async function command(patch) {
  return api.command(patch);
}

/* ───────── 로그인 ───────── */

async function enter(session) {
  state.email = session.email || "";
  state.church = session.church || null;
  $("signInCard").hidden = true;
  $("studio").hidden = false;
  $("placeLine").textContent = (state.church && String(state.church.name || "").trim()) || "계정";
  $("accountEmail").textContent = state.email || "-";
  state.settings = (await run(() => api.getSettings())) || {};
  state.shownMics = new Set(Array.isArray(state.settings.studioMics) ? state.settings.studioMics : []);
  $("ttsOn").checked = state.settings.ttsOn === true;
  $("ttsOnSetting").checked = state.settings.ttsOn === true;
  $("ttsRate").value = String(Number(state.settings.ttsRate) || 1);
  await loadDevices();
  await restoreDevice();
  state.phoneInfo = (await run(() => api.phoneJoin())) || { channels: [] };
  const status = await run(() => api.roomStatus());
  if (status) applyStatus(status);
  initFavorites();
  paintTabs();
  paintChannels(true);
}

function leave() {
  $("studio").hidden = true;
  $("signInCard").hidden = false;
  state.status = null;
  state.links = null;
  state.lines = [];
  state.lineByKey.clear();
  state.previews.clear();
  $("transcript").innerHTML = "";
  $("preview").innerHTML = "";
}

$("signInForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("signInMsg").textContent = "";
  try {
    const session = await api.signIn($("email").value, $("password").value);
    if (session && session.operator) {
      $("signInMsg").textContent = "이 계정은 웹 설정에서 엽니다.";
      return;
    }
    $("password").value = "";
    await enter(session || {});
  } catch (err) {
    $("signInMsg").textContent = personText(err);
  }
});

$("signOut").addEventListener("click", async () => {
  try {
    await api.signOut();
  } catch (err) {
    $("accountMsg").textContent = personText(err);
    return;
  }
  $("settingsModal").close();
  leave();
});

/* ───────── 입력 장치 ───────── */

async function loadDevices() {
  const deviceEl = $("device");
  const listed = (await run(() => api.listDevices())) || {};
  const current = deviceEl.value;
  deviceEl.innerHTML = "";
  (listed.devices || []).forEach((device) => {
    const option = el("option", "", device.name || device.key);
    option.value = device.key;
    option.dataset.channels = String(device.inputChannels || device.channels || 1);
    deviceEl.append(option);
  });
  if (current && [...deviceEl.options].some((option) => option.value === current)) deviceEl.value = current;
  if (!deviceEl.options.length) {
    const option = el("option", "", "마이크가 없습니다");
    option.value = "";
    deviceEl.append(option);
  }
}

async function restoreDevice() {
  // 저장된 마이크가 없거나 사라졌으면 목록의 첫 장치를 엽니다.
  // 소리가 없어도(무신호) 열어 두어 시작 확인이 입력 장치 갭에 막히지 않게 합니다.
  const deviceEl = $("device");
  let key = state.settings.deviceKey ? String(state.settings.deviceKey) : "";
  const listed = [...deviceEl.options].map((option) => option.value).filter(Boolean);
  if (!key || !listed.includes(key)) key = listed[0] || "";
  if (!key) return;
  deviceEl.value = key;
  await run(() => api.monitor(key, 0));
}

$("reloadDevices").addEventListener("click", () => loadDevices());
$("device").addEventListener("change", async () => {
  const option = $("device").selectedOptions[0];
  if (!option || !option.value) return;
  await run(() => api.monitor(option.value, 0));
});

/* ───────── 상태 ───────── */

function applyStatus(status) {
  if (!status) return;
  state.status = status;
  const running = status.running === true;
  const paused = running && status.paused === true;
  const badge = $("badge");
  badge.className = `badge${paused ? " paused" : (running ? " live" : "")}`;
  badge.textContent = paused ? "일시정지" : (running ? "LIVE" : "대기");
  $("balance").textContent = status.balanceLabel || "0원";
  $("remaining").textContent = status.remainingLabel || "-";
  $("sessionCost").textContent = String(status.sessionLabel || "").replace(/^이번\s*/, "") || "0원";
  $("accountBalance").textContent = status.balanceLabel || "-";
  $("accountRemaining").textContent = status.remainingLabel || "-";
  const go = $("startStop");
  go.textContent = running ? "종료" : "시작";
  go.className = running ? "stop" : "go";
  const pause = $("pause");
  pause.disabled = !running;
  pause.textContent = paused ? "재개" : "일시정지";
  pause.classList.toggle("on", paused);
  markChoice($("presets"), "data-kind", status.sessionKind || "");
  $("gapLine").textContent = !running && status.gaps && status.gaps.length ? `준비: ${status.gaps.join(", ")}` : "";
  $("folderLine").textContent = status.folderReady ? (status.folderLabel || "골랐습니다") : "고르지 않음";
  if (status.notice && status.notice !== state.lastNotice) toast(status.notice, true);
  state.lastNotice = status.notice || "";
  paintRunPane(status);
  paintMaterialSlots(status.sessionKind || "");
  if (!state.favorites.length && Array.isArray(status.targets) && status.targets.length) {
    state.favorites = status.targets.slice();
    paintTabs();
  }
  paintChannels(false);
}

/* ───────── 상단: 모드 프리셋 · 시작 · 일시정지 ───────── */

function roleLabel(kind) {
  if (kind === "예배") return "설교자";
  if (kind === "회의") return "사회자";
  if (kind === "강연") return "강연자";
  return "이름";
}

$("presets").addEventListener("click", async (event) => {
  const btn = event.target.closest("button[data-kind]");
  if (!btn) return;
  const kind = btn.getAttribute("data-kind");
  markChoice($("presets"), "data-kind", kind);
  const preset = (state.settings.modePresets || {})[kind];
  const patch = { sessionKind: kind };
  if (preset) {
    if (preset.speech) patch.speech = preset.speech;
    if (preset.sensitivity) patch.sensitivity = preset.sensitivity;
    if (preset.ppHoldSec) patch.ppHoldSec = preset.ppHoldSec;
    state.speechDirty = false;
  }
  await run(() => command(patch));
  toast(preset ? `${kind} 프리셋을 불러왔습니다.` : `${kind} 모드입니다.`);
});

$("startStop").addEventListener("click", () => {
  if (state.status && state.status.running) openStop();
  else openStart();
});

$("pause").addEventListener("click", async () => {
  const paused = state.status && state.status.paused;
  $("pause").disabled = true;
  await run(() => (paused ? api.resume() : api.pause()));
  $("pause").disabled = false;
});

function openStart() {
  const status = state.status || {};
  const facts = $("startFacts");
  facts.innerHTML = "";
  const kind = status.sessionKind || "";
  const rows = [
    ["모드", kind || "선택 안 함"],
    [roleLabel(kind), $("preacherName").value.trim() || status.preacherName || "-"],
    ["말하는 언어", langName(spoken())],
    ["번역", state.favorites.map(langName).join(", ") || "번역 없음"],
    ["잔액", status.balanceLabel || "0원"],
    ["남은 시간", status.remainingLabel || "-"],
  ];
  rows.forEach(([key, value]) => facts.append(el("dt", "", key), el("dd", "", value)));
  const gaps = $("startGaps");
  gaps.innerHTML = "";
  (status.gaps || []).forEach((gap) => {
    const item = el("li", "", gap);
    if (gap === "저장 폴더") item.append(" ", button("폴더 고르기", "ghost", pickFolder));
    gaps.append(item);
  });
  gaps.hidden = !gaps.childElementCount;
  $("startModal").showModal();
}

async function ensurePreacher(name) {
  const list = (await api.listPreachers()) || [];
  if (list.length) return;
  const speech = readSpeech();
  await api.savePreacher({
    name: name || "기본",
    traits: speech.traits,
    corrections: speech.fixes,
    terms: speech.terms,
    sensitivity: choiceValue($("sensitivity"), "data-sense", "normal"),
  });
}

$("confirmStart").addEventListener("click", async () => {
  const status = state.status || {};
  const name = $("preacherName").value.trim() || status.preacherName || "";
  $("confirmStart").disabled = true;
  const ok = await run(async () => {
    await ensurePreacher(name);
    await command({
      running: true,
      spoken: spoken(),
      targets: state.favorites.slice(),
      sessionKind: status.sessionKind || "",
      preacherName: name,
      ...speechPatch(),
      ...captionPatch(),
    });
    return true;
  });
  $("confirmStart").disabled = false;
  if (!ok) return;
  $("startModal").close();
  toast("시작합니다.");
});

function openStop() {
  $("stopMsg").textContent = "";
  $("stopModal").showModal();
}

async function stopBroadcast(exportAfter) {
  $("stopExport").disabled = true;
  $("stopOnly").disabled = true;
  $("stopMsg").textContent = "종료하는 중입니다.";
  try {
    await api.stop();
    if (exportAfter) {
      $("stopMsg").textContent = "기록을 묶는 중입니다.";
      const result = await api.exportSession({
        source: $("exSource").checked,
        translations: $("exTranslations").checked,
        summary: $("exSummary").checked,
      });
      toast(result && result.summaryError
        ? `기록을 내보냈습니다. 요약은 만들지 못했습니다: ${result.summaryError}`
        : "기록을 내보냈습니다.", !!(result && result.summaryError));
    } else {
      toast("방송을 종료했습니다.");
    }
    $("stopModal").close();
  } catch (err) {
    $("stopMsg").textContent = personText(err);
  } finally {
    $("stopExport").disabled = false;
    $("stopOnly").disabled = false;
  }
}

$("stopExport").addEventListener("click", () => stopBroadcast(true));
$("stopOnly").addEventListener("click", () => stopBroadcast(false));

/* ───────── 좌: 채널 카드 ───────── */

function engineIndexFor(input) {
  if (input.kind === "mic") return Number(input.key.slice(2));
  const row = state.channels.find((item) => item.connectionId === input.code);
  return row ? row.index : -1;
}

function visibleInputs() {
  const rows = (state.status && state.status.inputs) || [];
  return rows.filter((row) => row.kind === "phone" || row.live || state.shownMics.has(row.key));
}

function hiddenMics() {
  const rows = (state.status && state.status.inputs) || [];
  return rows.filter((row) => row.kind === "mic" && !row.live && !state.shownMics.has(row.key));
}

function desiredInput(row) {
  const next = { key: row.key, live: row.live !== false, name: row.name || "", showName: row.showName !== false };
  if (row.spoken) next.spoken = row.spoken;
  if (row.kind === "mic") next.mix = !!row.mix;
  return next;
}

async function saveInput(key, patch) {
  const rows = (state.status && state.status.inputs) || [];
  const inputs = rows.map((row) => desiredInput(row.key === key ? { ...row, ...patch } : row));
  if (state.status) {
    state.status = { ...state.status, inputs: rows.map((row) => (row.key === key ? { ...row, ...patch } : row)) };
  }
  await run(() => command({ inputs }));
}

async function rememberMics() {
  await saveLocal({ studioMics: [...state.shownMics] });
}

function fillSpoken(select, code) {
  cat.languages.forEach((lang) => {
    const option = el("option", "", `${lang.flag || ""} ${lang.name}`.trim());
    option.value = lang.code;
    select.append(option);
  });
  select.value = cat.langByCode[code] ? code : "ko";
}

function phoneDesk(code) {
  return (state.phoneInfo.channels || []).find((desk) => desk.connectionId === code) || null;
}

function channelCard(row) {
  const card = el("article", `ch${row.live === false ? " muted-ch" : ""}`);
  card.dataset.key = row.key;
  const top = el("div", "ch-top");
  const name = el("input", "ch-name");
  name.value = row.name || "";
  name.placeholder = row.title;
  name.maxLength = 40;
  name.setAttribute("aria-label", `${row.title} 이름`);
  name.addEventListener("change", () => saveInput(row.key, { name: name.value.trim() }));
  name.addEventListener("keydown", (event) => { if (event.key === "Enter") name.blur(); });
  const kind = el("span", "ch-kind", row.kind === "phone" ? "폰" : row.title.replace("채널 ", "CH"));
  let stateText = "";
  if (row.kind === "phone") stateText = row.connected ? "연결됨" : (row.joining ? "연결중" : "대기");
  const stateEl = el("span", `ch-state${row.connected && row.kind === "phone" ? " on" : ""}`, stateText);
  top.append(kind, name, stateEl);
  const removable = row.kind === "mic" || !row.connected;
  if (removable) {
    top.append(button("✕", "icon", async () => {
      if (row.kind === "mic") {
        state.shownMics.delete(row.key);
        await rememberMics();
        await saveInput(row.key, { live: false });
      } else {
        await run(async () => { state.phoneInfo = await api.dropPhone(row.code); });
      }
      paintChannels(true);
    }));
  }
  const mid = el("div", "ch-mid");
  const lang = el("select");
  lang.setAttribute("aria-label", `${row.title} 말하는 언어`);
  fillSpoken(lang, row.spoken || "ko");
  lang.addEventListener("change", () => saveInput(row.key, { spoken: lang.value }));
  const mute = button("Mute", `mute${row.live === false ? " on" : ""}`, async () => {
    if (row.kind === "mic") {
      state.shownMics.add(row.key);
      await rememberMics();
    }
    await saveInput(row.key, { live: row.live === false });
  });
  mute.title = row.live === false ? "다시 켜기" : "이 입력 끄기";
  mid.append(lang, mute);
  if (row.kind === "mic" && row.canMix) {
    const mix = button("L+R", row.mix ? "" : "ghost", () => saveInput(row.key, { mix: !row.mix }));
    mix.title = "다음 채널과 합쳐 한 줄로 듣기";
    mid.append(mix);
  }
  const meter = el("div", "meter");
  const fill = el("span");
  fill.dataset.level = row.key;
  meter.append(fill);
  card.append(top, mid, meter);
  if (row.kind === "phone" && !row.connected) {
    const desk = phoneDesk(row.code);
    const qr = el("div", "ch-qr");
    if (desk && desk.qrDataUrl) {
      const img = el("img");
      img.alt = "참여 QR";
      img.src = desk.qrDataUrl;
      qr.append(img);
    }
    qr.append(el("p", "", `연결 번호 ${row.code}`));
    card.append(qr);
  }
  return card;
}

function paintChannels(force) {
  const box = $("channels");
  const rows = visibleInputs();
  const desks = (state.phoneInfo.channels || []).map((desk) => `${desk.connectionId}:${desk.qrDataUrl ? 1 : 0}`).join(",");
  const key = rows.map((row) => [
    row.key, row.title, row.name, row.spoken, row.live, row.connected, row.joining, row.mix, row.canMix,
  ].join("|")).join(";") + desks;
  if (!force && key === state.channelKey && box.childElementCount) return;
  const focused = document.activeElement && box.contains(document.activeElement);
  if (focused && !force) return;
  state.channelKey = key;
  box.innerHTML = "";
  if (!rows.length) {
    box.append(el("p", "empty", "입력이 없습니다. 아래에서 마이크나 휴대폰을 추가하세요."));
    return;
  }
  rows.forEach((row) => box.append(channelCard(row)));
}

function setLevel(index, peak) {
  if (!Number.isInteger(index) || index < 0) return;
  const value = Number(peak) || 0;
  state.levels.set(index, value);
  if (value >= SPEAK_LEVEL) state.loudAt.set(index, Date.now());
}

function tickMeters() {
  const now = Date.now();
  visibleInputs().forEach((row) => {
    const card = $("channels").querySelector(`[data-key="${row.key}"]`);
    if (!card) return;
    const index = engineIndexFor(row);
    const peak = state.levels.get(index) || 0;
    const fill = card.querySelector("[data-level]");
    if (fill) fill.style.width = meterWidth(peak);
    const loud = now - (state.loudAt.get(index) || 0) < 600;
    card.classList.toggle("speaking", loud && row.live !== false);
  });
}
setInterval(tickMeters, 100);

function paintAddMenu() {
  const menu = $("addMenu");
  menu.innerHTML = "";
  const phones = (state.phoneInfo.channels || []).length;
  const phoneBtn = button(phones >= 8 ? "휴대폰 (8대까지)" : "휴대폰 추가 · QR 초대", "", async () => {
    menu.hidden = true;
    await run(() => command({ phoneCount: phones + 1 }));
  });
  phoneBtn.disabled = phones >= 8;
  menu.append(phoneBtn);
  hiddenMics().forEach((row) => {
    menu.append(button(`${row.title} 켜기`, "", async () => {
      menu.hidden = true;
      state.shownMics.add(row.key);
      await rememberMics();
      await saveInput(row.key, { live: true });
      paintChannels(true);
    }));
  });
}

$("addInput").addEventListener("click", () => {
  const menu = $("addMenu");
  if (menu.hidden) paintAddMenu();
  menu.hidden = !menu.hidden;
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".add-wrap")) $("addMenu").hidden = true;
});

/* ───────── 중: 원문 · 교정 ───────── */

function lineKey(channel, id) {
  return `${Number.isInteger(channel) ? channel : 0}:${id}`;
}

function ensureLine(key, name, channel) {
  let row = state.lineByKey.get(key);
  if (row) return row;
  row = { key, name: name || "", channel, raw: "", fix: "", edit: "", node: null };
  state.lines.push(row);
  state.lineByKey.set(key, row);
  while (state.lines.length > MAX_LINES) {
    const old = state.lines.shift();
    state.lineByKey.delete(old.key);
    if (old.node) old.node.remove();
  }
  return row;
}

function lineText(row) {
  return row.edit || row.fix || row.raw;
}

function paintLine(row) {
  if (state.editingKey === row.key && row.node) return;
  const node = row.node || el("div", "line");
  node.className = "line";
  node.innerHTML = "";
  const head = el("div", "raw");
  if (row.name) head.append(el("span", "who", row.name));
  head.append(document.createTextNode(row.fix && row.fix !== row.raw ? row.raw : ""));
  const body = el("div", "fix", lineText(row));
  if (row.edit) body.append(el("span", "edited", "수정"));
  node.append(head, body);
  if (!row.node) {
    node.addEventListener("click", () => openEditor(row));
    row.node = node;
    $("transcript").append(node);
  }
  followScroll($("transcript"));
}

function followScroll(box) {
  if ($("follow").checked) box.scrollTop = box.scrollHeight;
}

function diffPair(before, after) {
  const a = String(before || "");
  const b = String(after || "");
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s += 1;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e += 1;
  let start = s;
  while (start > 0 && !/\s/.test(a[start - 1])) start -= 1;
  let endA = a.length - e;
  while (endA < a.length && !/\s/.test(a[endA])) endA += 1;
  const endB = b.length - e + (endA - (a.length - e));
  return { wrong: a.slice(start, endA).trim(), right: b.slice(start, endB).trim() };
}

function openEditor(row) {
  if (state.editingKey === row.key) return;
  if (state.editingKey) {
    const prev = state.lineByKey.get(state.editingKey);
    state.editingKey = "";
    if (prev) paintLine(prev);
  }
  state.editingKey = row.key;
  const node = row.node;
  const base = lineText(row);
  node.className = "line editing";
  node.innerHTML = "";
  const box = el("div", "editor");
  if (row.name) box.append(el("span", "who", row.name));
  const text = el("textarea");
  text.rows = 2;
  text.value = base;
  const pair = el("div", "pair");
  const wrong = el("input");
  wrong.placeholder = "잘못 들은 말";
  const right = el("input");
  right.placeholder = "바른 말";
  pair.append(wrong, right);
  let pairTouched = false;
  [wrong, right].forEach((input) => input.addEventListener("input", () => { pairTouched = true; }));
  text.addEventListener("input", () => {
    if (pairTouched) return;
    const diff = diffPair(base, text.value);
    wrong.value = diff.wrong;
    right.value = diff.right;
  });
  const close = () => {
    state.editingKey = "";
    paintLine(row);
  };
  const actions = el("div", "row");
  actions.append(
    button("수정", "", () => {
      const next = text.value.trim();
      row.edit = next && next !== (row.fix || row.raw) ? next : "";
      close();
    }),
    button("용어집에 바로 등록", "go", async () => {
      const from = wrong.value.trim();
      const to = right.value.trim();
      if (!from || !to || from === to) {
        toast("잘못 들은 말과 바른 말을 적어 주세요.", true);
        return;
      }
      const next = text.value.trim();
      row.edit = next && next !== (row.fix || row.raw) ? next : row.edit;
      const ok = await registerFix(from, to);
      if (ok) close();
    }),
    button("취소", "ghost", close),
  );
  box.append(text, pair, actions);
  box.addEventListener("click", (event) => event.stopPropagation());
  node.append(box);
  text.focus();
}

async function registerFix(from, to) {
  return run(async () => {
    const glossary = String(await api.glossary() || "").trim();
    const entry = `- ${to} (${from} X)`;
    if (!glossary.split("\n").some((line) => line.trim() === entry)) {
      await api.saveGlossary(glossary ? `${glossary}\n${entry}` : entry);
    }
    const speech = readSpeech();
    const fixLine = cat.formatSpeechLine({ action: "apply", from, to });
    const rows = speech.fixes.split("\n").filter(Boolean);
    if (!rows.includes(fixLine)) rows.push(fixLine);
    const fixes = rows.join("\n");
    if (speechEditors.fixes) speechEditors.fixes.setValue(fixes);
    await command({ ...speechPatch(), speech: { ...speech, fixes } });
    toast(`「${from} → ${to}」를 용어집과 교정에 넣었습니다.`);
    return true;
  });
}

function onHeard(event) {
  const row = ensureLine(lineKey(event.channel, event.id), event.name, event.channel);
  row.raw = stripName(event.text, event.name);
  if (event.name) row.name = event.name;
  state.live.delete(event.channel);
  paintLive();
  paintLine(row);
}

function onLine(event) {
  if (event.skipped) return;
  if (event.raw) {
    const row = ensureLine(lineKey(event.channel, event.heardId || event.id), event.name, event.channel);
    if (!row.raw) row.raw = stripName(event.raw, event.name);
    row.fix = stripName(event.text, event.name);
    paintLine(row);
    return;
  }
  const text = String(event.text || "").trim();
  if (!text || !event.lang) return;
  const list = state.previews.get(event.lang) || [];
  list.push(text);
  while (list.length > MAX_PREVIEW) list.shift();
  state.previews.set(event.lang, list);
  if (event.lang === state.activeLang) {
    appendPreview(list[list.length - 1]);
    speak(text, event.lang);
  }
}

function onLive(event) {
  const text = stripName(event.text, event.name);
  if (text) state.live.set(event.channel, event.name ? `${event.name}: ${text}` : text);
  else state.live.delete(event.channel);
  paintLive();
}

function paintLive() {
  $("liveLine").textContent = [...state.live.values()].join("  ·  ");
}

/* ───────── 우: 번역 언어 · 미리보기 · TTS ───────── */

function initFavorites() {
  if (Array.isArray(state.settings.favoriteLangs) && state.settings.favoriteLangs.length) {
    state.favorites = state.settings.favoriteLangs.filter((code) => cat.langByCode[code]);
  } else if (state.status && Array.isArray(state.status.targets) && state.status.targets.length) {
    state.favorites = state.status.targets.slice();
  } else {
    state.favorites = cat.defaultSelectedTargets ? cat.defaultSelectedTargets() : [];
  }
  state.favorites = state.favorites.filter((code) => code !== spoken());
  if (!state.favorites.includes(state.activeLang)) state.activeLang = state.favorites[0] || "";
}

function paintTabs() {
  const box = $("langTabs");
  box.innerHTML = "";
  state.favorites.forEach((code) => {
    const tab = button(langChip(code), code === state.activeLang ? "on" : "", () => {
      state.activeLang = code;
      paintTabs();
      paintPreview();
    });
    tab.setAttribute("role", "tab");
    box.append(tab);
  });
  if (!state.favorites.length) box.append(el("span", "muted", "번역 없음"));
  $("previewLang").textContent = state.activeLang ? `${langName(state.activeLang)} 송출 미리보기` : "";
}

function appendPreview(text) {
  const box = $("preview");
  box.querySelectorAll(".empty").forEach((node) => node.remove());
  box.append(el("p", "", text));
  while (box.childElementCount > MAX_PREVIEW) box.firstChild.remove();
  followScroll(box);
}

function paintPreview() {
  const box = $("preview");
  box.innerHTML = "";
  (state.previews.get(state.activeLang) || []).forEach((text) => box.append(el("p", "", text)));
  if (!box.childElementCount) box.append(el("p", "empty", "번역이 여기에 나옵니다."));
  followScroll(box);
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

async function setFavorites(next) {
  state.favorites = next.filter((code, index) => cat.langByCode[code] && code !== spoken() && next.indexOf(code) === index);
  if (!state.favorites.includes(state.activeLang)) state.activeLang = state.favorites[0] || "";
  paintTabs();
  paintPreview();
  paintFontRows();
  state.links = null;
  await saveLocal({ favoriteLangs: state.favorites });
  await run(() => command({ spoken: spoken(), targets: state.favorites.slice() }));
}

function paintLangChips() {
  const box = $("langChips");
  box.innerHTML = "";
  cat.languages.filter((lang) => lang.code !== spoken()).forEach((lang) => {
    const on = state.favorites.includes(lang.code);
    box.append(button(`${lang.flag || ""} ${lang.name}`.trim(), on ? "on" : "", async () => {
      const next = on ? state.favorites.filter((code) => code !== lang.code) : [...state.favorites, lang.code];
      await setFavorites(next);
      paintLangChips();
    }));
  });
}

$("addLang").addEventListener("click", () => {
  paintLangChips();
  $("langModal").showModal();
});

function ttsEnabled() {
  return state.settings.ttsOn === true && !!window.speechSynthesis;
}

function speak(text, lang) {
  if (!ttsEnabled() || !text) return;
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = lang;
  utter.rate = Number(state.settings.ttsRate) || 1;
  const voice = (window.speechSynthesis.getVoices() || []).find((item) => item.lang && item.lang.toLowerCase().startsWith(lang.toLowerCase().slice(0, 2)));
  if (voice) utter.voice = voice;
  window.speechSynthesis.speak(utter);
}

async function setTts(on) {
  $("ttsOn").checked = on;
  $("ttsOnSetting").checked = on;
  if (!on && window.speechSynthesis) window.speechSynthesis.cancel();
  await saveLocal({ ttsOn: on });
  $("ttsMsg").textContent = on && !window.speechSynthesis ? "이 컴퓨터는 읽기를 지원하지 않습니다." : "";
}
$("ttsOn").addEventListener("change", (event) => setTts(event.target.checked));
$("ttsOnSetting").addEventListener("change", (event) => setTts(event.target.checked));
$("ttsRate").addEventListener("change", (event) => saveLocal({ ttsRate: Number(event.target.value) || 1 }));

/* ───────── QR · OBS ───────── */

function linkActions(url, qr, fileName, msg) {
  const row = [];
  row.push(button("복사", "ghost", async () => {
    await run(() => api.copy(url), msg);
    msg.textContent = "복사했습니다.";
  }));
  row.push(button("열기", "ghost", () => run(() => api.openExternal(url), msg)));
  if (qr) {
    row.push(button("QR 저장", "ghost", async () => {
      const result = await run(() => api.saveImage(qr, fileName), msg);
      if (result && result.saved) msg.textContent = "QR을 저장했습니다.";
    }));
  }
  return row;
}

async function refreshLinks() {
  const info = await run(() => api.links(state.favorites.slice(), spoken()), $("shareMsg"));
  if (!info) return;
  state.links = info;
  paintShare();
}

function joinDesk() {
  return (state.phoneInfo.channels || []).find((desk) => !desk.connected && !desk.joining && desk.qrDataUrl) || null;
}

let joinAdding = false;
async function ensureJoinSlot() {
  if (joinDesk() || joinAdding) return;
  const count = (state.phoneInfo.channels || []).length;
  if (count >= 8) return;
  joinAdding = true;
  try {
    await command({ phoneCount: count + 1 });
  } catch (err) {
    $("shareMsg").textContent = personText(err);
  } finally {
    joinAdding = false;
  }
}

function paintShare() {
  const msg = $("shareMsg");
  const info = state.links;
  if (info && info.home) {
    $("audienceQr").src = info.homeQr || "";
    $("audienceUrl").textContent = info.home;
    $("audienceActions").replaceChildren(...linkActions(info.home, info.homeQr, "자막링크-QR.png", msg));
  }
  const desk = joinDesk();
  if (desk) {
    $("joinQr").src = desk.qrDataUrl;
    $("joinCode").textContent = `연결 번호 ${desk.connectionId}`;
    const web = state.phoneInfo.webMicUrl || "";
    $("joinActions").replaceChildren(...(web ? linkActions(web, desk.qrDataUrl, `참여-${desk.connectionId}-QR.png`, msg) : []));
  } else {
    $("joinQr").removeAttribute("src");
    $("joinCode").textContent = (state.phoneInfo.channels || []).length >= 8 ? "휴대폰은 8대까지입니다." : "QR을 준비하는 중입니다.";
    $("joinActions").replaceChildren();
  }
  const table = $("linkTable");
  table.innerHTML = "";
  ((info && info.items) || []).forEach((item) => {
    const label = `${item.flag || ""} ${item.name || item.code}`.trim();
    if (item.listen) {
      table.append(el("span", "", `${label} 바로보기`), el("span", "url", item.listen));
      const cell = el("span", "row");
      cell.append(...linkActions(item.listen, item.listenQr, `자막-${item.code}-QR.png`, msg));
      table.append(cell);
    }
    if (item.overlay) {
      table.append(el("span", "", `${label} OBS`), el("span", "url", item.overlay));
      const cell = el("span", "row");
      cell.append(...linkActions(item.overlay, item.overlayQr, `OBS-${item.code}-QR.png`, msg));
      table.append(cell);
    }
  });
}

$("openShare").addEventListener("click", async () => {
  $("shareMsg").textContent = "";
  paintShare();
  $("shareModal").showModal();
  await refreshLinks();
  await ensureJoinSlot();
});

/* ───────── 설정 ───────── */

function openPane(name) {
  markChoice($("settingsNav"), "data-pane", name);
  document.querySelectorAll(".pane[data-pane]").forEach((pane) => {
    pane.hidden = pane.getAttribute("data-pane") !== name;
  });
  if (name === "glossary") loadGlossary();
  if (name === "obs") loadStyle();
}

$("settingsNav").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-pane]");
  if (btn) openPane(btn.getAttribute("data-pane"));
});

$("openSettings").addEventListener("click", () => {
  paintRunPane(state.status || {}, true);
  $("settingsModal").showModal();
  const current = choiceValue($("settingsNav"), "data-pane", "run");
  openPane(current);
});

function readSpeech() {
  return {
    traits: speechEditors.traits ? speechEditors.traits.getValue() : "",
    fixes: speechEditors.fixes ? speechEditors.fixes.getValue() : "",
    terms: speechEditors.terms ? speechEditors.terms.getValue() : "",
  };
}

function speechPatch() {
  return { sensitivity: choiceValue($("sensitivity"), "data-sense", "normal"), speech: readSpeech() };
}

function captionPatch() {
  const hold = Math.max(1, Math.min(30, Math.round(Number($("ppHoldSec").value) || 4)));
  return {
    captionSourceMode: choiceValue($("captionSourceMode"), "data-caption-source", "hybrid_pp_priority"),
    ppStripLabels: $("ppStripLabels").checked,
    ppHoldSec: hold,
  };
}

function paintRunPane(status, force) {
  const kind = status.sessionKind || "";
  $("roleNameLabel").textContent = roleLabel(kind);
  $("presetLine").textContent = kind
    ? `${kind}${(state.settings.modePresets || {})[kind] ? " · 저장된 프리셋 있음" : ""}`
    : "모드를 고르세요";
  if (force || idle($("preacherName"))) $("preacherName").value = status.preacherName || "";
  $("showName").checked = status.showName !== false;
  markChoice($("sensitivity"), "data-sense", status.sensitivity || "normal");
  markChoice($("captionSourceMode"), "data-caption-source", status.captionSourceMode || "hybrid_pp_priority");
  $("ppStripLabels").checked = status.ppStripLabels !== false;
  if (force || idle($("ppHoldSec"))) $("ppHoldSec").value = String(status.ppHoldSec || 4);
  const speech = status.speech || {};
  const speechKey = JSON.stringify([speech.traits || "", speech.fixes || "", speech.terms || ""]);
  const editing = document.activeElement && document.activeElement.closest
    && document.activeElement.closest("#traitsList, #fixesList, #termsList");
  if (!editing && !state.speechDirty && (force || speechKey !== state.speechKey)) {
    state.speechKey = speechKey;
    if (speechEditors.traits) speechEditors.traits.setValue(speech.traits || "");
    if (speechEditors.fixes) speechEditors.fixes.setValue(speech.fixes || "");
    if (speechEditors.terms) speechEditors.terms.setValue(speech.terms || "");
  }
}

$("preacherName").addEventListener("change", (event) => run(() => command({ preacherName: event.target.value.trim() })));
$("showName").addEventListener("change", (event) => run(() => command({ showName: event.target.checked })));
$("sensitivity").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-sense]");
  if (!btn) return;
  markChoice($("sensitivity"), "data-sense", btn.getAttribute("data-sense"));
  run(() => command(speechPatch()));
});
$("captionSourceMode").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-caption-source]");
  if (!btn) return;
  markChoice($("captionSourceMode"), "data-caption-source", btn.getAttribute("data-caption-source"));
  run(() => command(captionPatch()));
});
$("ppStripLabels").addEventListener("change", () => run(() => command(captionPatch())));
$("ppHoldSec").addEventListener("change", () => run(() => command(captionPatch())));

async function pickFolder() {
  const folder = await run(() => api.pickFolder(), $("runMsg"));
  if (folder) toast("기록 폴더를 골랐습니다.");
  await run(() => api.roomStatus()).then((status) => status && applyStatus(status));
  if ($("startModal").open) openStart();
}
$("pickFolder").addEventListener("click", pickFolder);

$("savePreset").addEventListener("click", async () => {
  const kind = (state.status && state.status.sessionKind) || "";
  if (!kind) {
    $("runMsg").textContent = "먼저 위에서 모드를 고르세요.";
    return;
  }
  const presets = { ...(state.settings.modePresets || {}) };
  const patch = speechPatch();
  presets[kind] = { speech: patch.speech, sensitivity: patch.sensitivity, ppHoldSec: captionPatch().ppHoldSec };
  await saveLocal({ modePresets: presets });
  $("runMsg").textContent = `${kind} 프리셋을 이 컴퓨터에 저장했습니다.`;
  paintRunPane(state.status || {});
});

function matchPreacher(list, name) {
  const norm = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
  const target = norm(name);
  if (!target) return null;
  return list.find((row) => {
    const current = norm(row && row.name);
    return current && (current === target || current.includes(target) || target.includes(current));
  }) || null;
}

$("loadProfile").addEventListener("click", () => run(async () => {
  const name = $("preacherName").value.trim();
  const matched = matchPreacher((await api.listPreachers()) || [], name);
  if (!matched) {
    $("runMsg").textContent = name ? `"${name}" 이름으로 저장된 사람이 없습니다.` : "먼저 이름을 입력하세요.";
    return;
  }
  if (speechEditors.traits) speechEditors.traits.setValue(matched.traits || "");
  if (speechEditors.fixes) speechEditors.fixes.setValue(matched.corrections || "");
  if (speechEditors.terms) speechEditors.terms.setValue(matched.terms || "");
  markChoice($("sensitivity"), "data-sense", matched.sensitivity || "normal");
  await command({ preacherName: matched.name, ...speechPatch() });
  $("runMsg").textContent = `${matched.name} 말투·감도를 불러왔습니다.`;
}, $("runMsg")));

$("saveProfile").addEventListener("click", () => run(async () => {
  const name = $("preacherName").value.trim();
  if (!name) {
    $("runMsg").textContent = "저장할 이름을 입력하세요.";
    return;
  }
  const matched = matchPreacher((await api.listPreachers()) || [], name);
  const speech = readSpeech();
  await api.savePreacher({
    id: matched ? matched.id : undefined,
    name,
    traits: speech.traits,
    corrections: speech.fixes,
    terms: speech.terms,
    sensitivity: choiceValue($("sensitivity"), "data-sense", "normal"),
  });
  state.speechDirty = false;
  await command({ preacherName: name, ...speechPatch() });
  $("runMsg").textContent = `${name} 말투·감도를 이 계정에 저장했습니다.`;
}, $("runMsg")));

$("speechTabs").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-speech-tab]");
  if (!btn) return;
  const id = btn.getAttribute("data-speech-tab");
  markChoice($("speechTabs"), "data-speech-tab", id);
  document.querySelectorAll(".speech-frame[data-speech-panel]").forEach((panel) => {
    panel.hidden = panel.getAttribute("data-speech-panel") !== id;
  });
});

let speechTimer = null;
function bindSpeechEditors() {
  const ui = LI.speechStyleUi;
  if (!ui || typeof ui.mount !== "function") return;
  const onChange = () => {
    state.speechDirty = true;
    clearTimeout(speechTimer);
    speechTimer = setTimeout(async () => {
      await run(() => command(speechPatch()));
      state.speechDirty = false;
    }, 700);
  };
  speechEditors.traits = ui.mount($("traitsList"), { fromLabel: "원 말투", toLabel: "변환 말투", onChange });
  speechEditors.fixes = ui.mount($("fixesList"), { fromLabel: "잘못 들은 말", toLabel: "바른 말", onChange });
  speechEditors.terms = ui.mount($("termsList"), { fromLabel: "원 용어", toLabel: "통일 표기", onChange });
}

async function loadGlossary() {
  const text = await run(() => api.glossary(), $("glossaryMsg"));
  if (typeof text === "string" && idle($("glossaryText"))) $("glossaryText").value = text;
}

$("saveGlossary").addEventListener("click", () => run(async () => {
  await api.saveGlossary($("glossaryText").value);
  $("glossaryMsg").textContent = "용어집을 저장했습니다. 다음 방송 교정에 반영됩니다.";
}, $("glossaryMsg")));

$("resetGlossary").addEventListener("click", () => run(async () => {
  $("glossaryText").value = await api.resetGlossary();
  $("glossaryMsg").textContent = "기본 용어집으로 되돌렸습니다.";
}, $("glossaryMsg")));

/* 기초자료: 웹 설정과 같은 크기 규칙으로 줄여 desired sheet로 보냅니다. */
let materialMode = null;
function paintMaterialSlots(kind) {
  const mode = MATERIAL_SLOTS[kind] ? kind : "";
  if (materialMode === mode) return;
  materialMode = mode;
  const box = $("materialSlots");
  box.innerHTML = "";
  MATERIAL_SLOTS[mode].forEach(([name, hint]) => {
    const slot = el("div", "material-slot");
    slot.append(el("strong", "", name), el("p", "muted", hint));
    const input = el("input");
    input.type = "file";
    input.accept = "image/jpeg,image/png,image/webp,image/gif";
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      input.value = "";
      if (file) await run(() => uploadMaterial(file, name), $("materialMsg"));
    });
    slot.append(input);
    box.append(slot);
  });
}

async function uploadMaterial(file, name) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const image = canvas.toDataURL("image/jpeg", 0.62).split(",")[1] || "";
  if (image.length > 160000) throw new Error("자료 사진이 너무 큽니다. 더 작은 사진을 올려 주세요.");
  $("materialMsg").textContent = `${name}을(를) 보내는 중입니다.`;
  await command({ sheet: { name, image } });
  $("materialLog").append(el("li", "", `${name} 올림`));
  $("materialMsg").textContent = `${name}을(를) 올렸습니다. 분석이 끝나면 교정에 씁니다.`;
}

/* OBS 디자인 */
function styleCodes() {
  return [spoken(), ...state.favorites].filter((code, index, list) => cat.langByCode[code] && list.indexOf(code) === index);
}

async function loadStyle() {
  const style = await run(() => api.getStyle(), $("styleMsg"));
  if (!style) return;
  state.style = style;
  const global = style.global || {};
  $("layout").value = global.layout || "bottom";
  $("align").value = global.align || "center";
  $("color").value = global.color || "#ffffff";
  $("bgColor").value = global.bgColor || "#000000";
  $("opacity").value = String(global.bgOpacity !== undefined ? global.bgOpacity : 0.7);
  paintFontRows();
}

function paintFontRows() {
  const box = $("fontRows");
  if (!state.style) return;
  box.innerHTML = "";
  styleCodes().forEach((code) => {
    const lang = cat.langByCode[code];
    const font = (state.style.fonts && state.style.fonts[code]) || {};
    const row = el("div", "font-row");
    row.dataset.code = code;
    const face = el("select");
    face.dataset.role = "font";
    (cat.subtitleFonts || []).forEach((item) => {
      const option = el("option", "", item.label);
      option.value = item.id;
      face.append(option);
    });
    face.value = font.font || cat.subtitleFontId(undefined, code);
    const size = el("input");
    size.type = "number";
    size.min = "8";
    size.max = "240";
    size.dataset.role = "size";
    size.title = "크기";
    size.value = String(font.fontSize || lang.defaultSize || 48);
    const space = el("input");
    space.type = "number";
    space.step = "0.5";
    space.dataset.role = "space";
    space.title = "자간";
    space.value = String(font.letterSpacing !== undefined ? font.letterSpacing : (lang.defaultSpacing || 0));
    row.append(el("span", "", langChip(code)), face, size, space);
    box.append(row);
  });
}

function readStyleForm() {
  const fonts = { ...((state.style && state.style.fonts) || {}) };
  $("fontRows").querySelectorAll(".font-row").forEach((row) => {
    fonts[row.dataset.code] = {
      font: row.querySelector('[data-role="font"]').value,
      fontSize: row.querySelector('[data-role="size"]').value,
      letterSpacing: row.querySelector('[data-role="space"]').value,
    };
  });
  return {
    layout: $("layout").value,
    align: $("align").value,
    color: $("color").value,
    bgColor: $("bgColor").value,
    bgOpacity: $("opacity").value,
    fonts,
  };
}

$("saveStyle").addEventListener("click", () => run(async () => {
  state.style = await api.saveStyle(readStyleForm());
  paintFontRows();
  $("styleMsg").textContent = "OBS 자막 모양을 저장했습니다.";
}, $("styleMsg")));

$("openCharge").addEventListener("click", () => run(() => api.openExternal(`${cat.pagesBase}/support.html`), $("accountMsg")));

/* ───────── 모달 공통 ───────── */

document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target.closest("[data-close]")) dialog.close();
    else if (event.target === dialog) dialog.close();
  });
});

/* ───────── 엔진 이벤트 ───────── */

api.onEvent((event) => {
  if (!event || typeof event !== "object") return;
  switch (event.type) {
    case "room-status":
      applyStatus(event.status);
      break;
    case "levels":
      (event.peaks || []).forEach((peak, index) => setLevel(index, peak));
      break;
    case "level":
      setLevel(event.channel, event.peak);
      break;
    case "phones":
      state.channels = event.channels || [];
      break;
    case "phone-join":
      state.phoneInfo = event.info || { channels: [] };
      paintChannels(false);
      if ($("shareModal").open) {
        paintShare();
        ensureJoinSlot();
      }
      break;
    case "caption-links":
      if ($("shareModal").open) refreshLinks();
      else state.links = null;
      break;
    case "live":
      onLive(event);
      break;
    case "heard":
      onHeard(event);
      break;
    case "line":
      onLine(event);
      break;
    case "prepaid":
      if (event.label) $("remaining").textContent = event.label;
      break;
    case "log":
      if (event.level === "error" && event.text) toast(personText(event.text), true);
      break;
    default:
      break;
  }
});

bindSpeechEditors();
paintMaterialSlots("");
paintPreview();

api.authStatus().then(async (session) => {
  if (!session || !session.signedIn || session.operator) return;
  await enter(session);
}).catch(() => {});
