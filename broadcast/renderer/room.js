const signInCard = document.getElementById("signInCard");
const studio = document.getElementById("studio");
const signInMsg = document.getElementById("signInMsg");
const meters = document.getElementById("meters");
const desks = document.getElementById("phoneDesks");
const captions = document.getElementById("captionLinks");
const overlays = document.getElementById("overlayLinks");
const deviceEl = document.getElementById("device");
const phoneCountBox = document.getElementById("phoneCountBox");
const levels = new Map();
let lastChannels = [];
let captionKey = "";
let phoneCountBusy = false;

function personText(err) {
  const raw = err && err.message ? err.message : err;
  if (typeof UserText !== "undefined" && UserText.userText) return UserText.userText(raw);
  const text = String(raw || "").trim();
  if (!text || /firebase|permission denied|401|error:|https?:|at\s+\S/i.test(text)) {
    return "다시 시도해 주세요.";
  }
  return text.slice(0, 180);
}

function say(text) {
  signInMsg.textContent = text || "";
}

function note(text) {
  document.getElementById("phoneMsg").textContent = text || "";
}

function captionNote(text) {
  document.getElementById("captionMsg").textContent = text || "";
}

function overlayNote(text) {
  const box = document.getElementById("overlayMsg");
  if (box) box.textContent = text || "";
}

function actionButtons(url, qrDataUrl, fileName, shareTitle, noteFn) {
  const note = typeof noteFn === "function" ? noteFn : captionNote;
  const row = document.createElement("div");
  row.className = "caption-actions";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "ghost";
  copy.textContent = "복사";
  copy.addEventListener("click", async () => {
    try {
      await window.broadcast.copy(url);
      note("링크를 복사했습니다.");
    } catch (_) {
      note("복사하지 못했습니다.");
    }
  });
  const open = document.createElement("button");
  open.type = "button";
  open.className = "ghost";
  open.textContent = "열기";
  open.addEventListener("click", () => {
    window.broadcast.openExternal(url).catch(() => note("열지 못했습니다."));
  });
  const save = document.createElement("button");
  save.type = "button";
  save.className = "ghost";
  save.textContent = "QR 저장";
  save.addEventListener("click", async () => {
    if (!qrDataUrl) {
      note("QR이 아직 없습니다.");
      return;
    }
    try {
      const result = await window.broadcast.saveImage(qrDataUrl, fileName);
      note(result && result.saved ? "QR을 저장했습니다." : "저장을 취소했습니다.");
    } catch (err) {
      note(personText(err));
    }
  });
  const share = document.createElement("button");
  share.type = "button";
  share.className = "ghost";
  share.textContent = "공유";
  share.addEventListener("click", async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: shareTitle || "자막링크", url, text: url });
        note("공유 창을 열었습니다.");
        return;
      }
      await window.broadcast.copy(url);
      note("공유가 안 되어 링크를 복사했습니다.");
    } catch (_) {
      note("공유하지 못했습니다.");
    }
  });
  row.append(copy, open, save, share);
  return row;
}

function paintCaptionBlock(title, url, qrDataUrl, fileName, noteFn) {
  const card = document.createElement("article");
  card.className = "caption-desk";
  const head = document.createElement("h3");
  head.textContent = title;
  card.append(head);
  if (qrDataUrl) {
    const image = document.createElement("img");
    image.alt = `${title} QR`;
    image.src = qrDataUrl;
    card.append(image);
  }
  const link = document.createElement("p");
  link.className = "caption-url";
  link.textContent = url;
  card.append(link, actionButtons(url, qrDataUrl, fileName, title, noteFn));
  return card;
}

function paintCaptions(info) {
  if (!captions) return;
  captions.innerHTML = "";
  if (!info || !info.home) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "로그인하면 앱 없이 보는 자막링크와 QR이 나옵니다.";
    captions.append(empty);
    return;
  }
  // 맨 위는 앱 없이 언어 고르기 입장, 아래는 언어별 listen 바로보기입니다.
  captions.append(paintCaptionBlock("앱 없이 입장", info.home, info.homeQr, "자막링크-QR.png", captionNote));
  ((info && info.items) || []).forEach((item) => {
    if (!item || !item.listen) return;
    const label = `${item.flag || ""} ${item.name || item.code} 바로보기`.trim();
    captions.append(paintCaptionBlock(label, item.listen, item.listenQr, `자막-${item.code}-QR.png`, captionNote));
  });
}

function paintOverlays(info) {
  if (!overlays) return;
  overlays.innerHTML = "";
  const items = ((info && info.items) || []).filter((item) => item && item.overlay);
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "번역할 언어를 고르면 OBS 오버레이 링크가 나옵니다.";
    overlays.append(empty);
    return;
  }
  // 언어별 OBS 오버레이만 따로 보여 줍니다. (자막 listen 카드는 넣지 않습니다.)
  items.forEach((item) => {
    const label = `${item.flag || ""} ${item.name || item.code} OBS`.trim();
    overlays.append(paintCaptionBlock(label, item.overlay, item.overlayQr, `OBS-${item.code}-QR.png`, overlayNote));
  });
}

async function refreshCaptions(targets, spoken) {
  try {
    const info = await window.broadcast.links(targets, spoken);
    const nextKey = JSON.stringify({
      home: info && info.home,
      listens: ((info && info.items) || []).map((item) => item.listen),
      overlays: ((info && info.items) || []).map((item) => item.overlay),
    });
    if (
      nextKey === captionKey
      && captions
      && captions.childElementCount
      && overlays
      && overlays.childElementCount
    ) {
      return;
    }
    captionKey = nextKey;
    paintCaptions(info);
    paintOverlays(info);
  } catch (err) {
    captionNote(personText(err));
    overlayNote(personText(err));
  }
}

function openStudio(email, church) {
  signInCard.hidden = true;
  studio.hidden = false;
  const place = church && church.name ? String(church.name).trim() : "";
  document.getElementById("placeLine").textContent = place || "계정";
  document.getElementById("accountLine").textContent = email
    ? `${email} 로 연결했습니다.`
    : "계정으로 연결했습니다.";
}

async function restoreDevice() {
  const saved = await window.broadcast.getSettings();
  if (saved && saved.folderReady) document.getElementById("folderLine").textContent = "기록 폴더를 골랐습니다.";
  // 저장된 마이크가 없거나 사라졌으면 목록의 첫 장치를 엽니다.
  // 소리가 없어도(무신호) 열어 두어 desk 시작확인이 입력 장치 갭에 막히지 않게 합니다.
  let key = saved && saved.deviceKey ? String(saved.deviceKey) : "";
  const listed = [...deviceEl.options].map((option) => option.value).filter(Boolean);
  if (!key || !listed.includes(key)) key = listed[0] || "";
  if (!key) return;
  deviceEl.value = key;
  await window.broadcast.monitor(key, 0);
}

async function loadDevices() {
  const listed = await window.broadcast.listDevices();
  const current = deviceEl.value;
  deviceEl.innerHTML = "";
  (listed.devices || []).forEach((device) => {
    const option = document.createElement("option");
    option.value = device.key;
    option.textContent = device.name || device.key;
    option.dataset.channels = String(device.inputChannels || device.channels || 1);
    deviceEl.append(option);
  });
  if (current && [...deviceEl.options].some((option) => option.value === current)) deviceEl.value = current;
  if (!deviceEl.options.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "마이크가 없습니다";
    deviceEl.append(option);
  }
}

function paintMeters(channels) {
  const rows = (channels || []).filter((row) => row.source !== "phone");
  meters.innerHTML = "";
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "마이크를 고르면 소리 막대가 나옵니다.";
    meters.append(empty);
    return;
  }
  rows.forEach((row) => {
    const wrap = document.createElement("div");
    wrap.className = "phone-level";
    const title = document.createElement("p");
    title.textContent = row.name ? `채널 ${row.index + 1} ${row.name}` : `채널 ${row.index + 1}`;
    const bar = document.createElement("div");
    bar.className = "meter";
    const fill = document.createElement("span");
    const peak = levels.get(row.index) || 0;
    fill.style.width = meterWidth(peak);
    bar.append(fill);
    wrap.append(title, bar);
    meters.append(wrap);
  });
}

function paintPhoneCount(count) {
  if (!phoneCountBox) return;
  if (!phoneCountBox.childElementCount) {
    for (let n = 0; n <= 8; n += 1) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.count = String(n);
      btn.textContent = String(n);
      btn.addEventListener("click", async () => {
        if (phoneCountBusy) return;
        phoneCountBusy = true;
        paintPhoneCount(n);
        try {
          const info = await window.broadcast.setPhoneCount(n);
          paintDesks(info || {});
        } catch (err) {
          note(personText(err));
        } finally {
          phoneCountBusy = false;
        }
      });
      phoneCountBox.append(btn);
    }
  }
  const value = String(Math.max(0, Math.min(8, Math.round(Number(count) || 0))));
  phoneCountBox.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("on", btn.dataset.count === value);
  });
}

function paintDesks(info) {
  desks.innerHTML = "";
  const channels = info && Array.isArray(info.channels) ? info.channels : [];
  paintPhoneCount(channels.length);
  if (!channels.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "휴대폰 대수를 고르면 연결 번호와 QR이 나옵니다.";
    desks.append(empty);
    note(info && info.note ? info.note : "");
    return;
  }
  channels.forEach((desk, index) => {
    const card = document.createElement("article");
    card.className = "phone-desk";
    const title = document.createElement("h3");
    title.textContent = desk.connected
      ? `휴대폰 ${index + 1} 연결됨`
      : (desk.joining ? `휴대폰 ${index + 1} 연결중` : `휴대폰 ${index + 1} 아직 연결되지 않았습니다`);
    const code = document.createElement("p");
    code.textContent = desk.connectionId ? `연결 번호 ${desk.connectionId}` : "연결 번호 준비 중";
    card.append(title, code);
    if (desk.qrDataUrl) {
      const image = document.createElement("img");
      image.alt = "휴대폰이 스캔할 QR";
      image.src = desk.qrDataUrl;
      card.append(image);
    }
    if (desk.joinUrl) {
      const url = document.createElement("p");
      url.className = "hint";
      url.textContent = `웹 마이크 ${desk.joinUrl}`;
      card.append(url);
    }
    const bar = document.createElement("div");
    bar.className = "meter";
    const fill = document.createElement("span");
    fill.style.width = "0%";
    fill.dataset.phoneLevel = desk.connectionId || "";
    bar.append(fill);
    card.append(bar);
    desks.append(card);
  });
  note(info && info.note ? info.note : "");
}

async function refreshPhones() {
  paintDesks(await window.broadcast.phoneJoin());
}

function meterWidth(peak) {
  // 표시 배율 280(예전 140의 2배). 작은 소리도 막대가 더 잘 보이게 합니다.
  const pct = Math.max(0, Math.min(100, Math.round((Number(peak) || 0) * 280)));
  return `${pct}%`;
}

function ensureMicMeters(count) {
  if (meters.querySelectorAll(".meter span").length >= count) return;
  const rows = [];
  for (let index = 0; index < count; index += 1) rows.push({ index, source: "device", name: "" });
  paintMeters(rows);
}

function paintMicPeaks(peaks) {
  if (!Array.isArray(peaks) || !peaks.length) return;
  ensureMicMeters(peaks.length);
  peaks.forEach((peak, index) => {
    levels.set(index, Number(peak) || 0);
    const fill = meters.querySelectorAll(".meter span")[index];
    if (fill) fill.style.width = meterWidth(peak);
  });
}

window.broadcast.onEvent((event) => {
  if (!event || typeof event !== "object") return;
  if (event.type === "levels") paintMicPeaks(event.peaks);
  if (event.type === "level" && Number.isInteger(event.channel)) {
    levels.set(event.channel, Number(event.peak) || 0);
    const micFill = meters.querySelectorAll(".meter span")[event.channel];
    if (micFill) micFill.style.width = meterWidth(event.peak);
    const phone = lastChannels.find((row) => row.index === event.channel && row.connectionId);
    if (phone) {
      const fill = desks.querySelector(`[data-phone-level="${phone.connectionId}"]`);
      if (fill) fill.style.width = meterWidth(event.peak);
    }
  }
  if (event.type === "phones" && event.channels) {
    lastChannels = event.channels;
    paintMeters(event.channels);
  }
  if (event.type === "phone-join") paintDesks(event.info || {});
  if (event.type === "caption-links") {
    refreshCaptions(event.targets, event.spoken).catch(() => {});
  }
});

document.getElementById("signIn").addEventListener("click", async () => {
  say("");
  try {
    const session = await window.broadcast.signIn(
      document.getElementById("email").value,
      document.getElementById("password").value,
    );
    if (session && session.operator) {
      say("계정 사용은 설정 사이트에서 합니다.");
      return;
    }
    openStudio(session && session.email, session && session.church);
    await loadDevices();
    await restoreDevice();
    await refreshPhones();
    await refreshCaptions();
  } catch (err) {
    say(personText(err));
  }
});

document.getElementById("signOut").addEventListener("click", async () => {
  try {
    await window.broadcast.signOut();
  } catch (err) {
    note(personText(err));
    return;
  }
  studio.hidden = true;
  signInCard.hidden = false;
  document.getElementById("placeLine").textContent = "계정";
  document.getElementById("accountLine").textContent = "";
  captionKey = "";
  if (captions) captions.innerHTML = "";
  captionNote("");
});

document.getElementById("pickFolder").addEventListener("click", async () => {
  try {
    const folder = await window.broadcast.pickFolder();
    document.getElementById("folderLine").textContent = folder ? "기록 폴더를 골랐습니다." : "폴더를 아직 고르지 않았습니다.";
  } catch (err) {
    note(personText(err));
  }
});

document.getElementById("openSettings").addEventListener("click", () => {
  window.broadcast.openSettings().catch(() => {
    note("설정 사이트를 열지 못했습니다. 다시 시도해 주세요.");
  });
});

document.getElementById("reloadDevices").addEventListener("click", () => loadDevices().catch(() => {}));

deviceEl.addEventListener("change", async () => {
  const option = deviceEl.selectedOptions[0];
  if (!option || !option.value) return;
  const count = Math.max(1, Number(option.dataset.channels) || 1);
  try {
    await window.broadcast.monitor(option.value, 0);
    const rows = [];
    for (let index = 0; index < count; index += 1) rows.push({ index, source: "device", name: "" });
    paintMeters(rows);
  } catch (err) {
    note(personText(err) || "마이크를 열지 못했습니다.");
  }
});

window.broadcast.authStatus().then(async (session) => {
  if (!session || !session.signedIn || session.operator) return;
  openStudio(session.email, session.church);
  await loadDevices();
  await restoreDevice();
  await refreshPhones();
  await refreshCaptions();
}).catch(() => {});
