/**
 * 웹 통역 설정.
 * 방송실이 올린 room/status 를 보고, room/desired 에 시작·언어·이름·감도·말투를 적습니다.
 * 로그인 열쇠는 주소에 남기지 않고 이 탭 저장소에만 둡니다.
 */
(function () {
  const SESSION_KEY = "liDeskSession";
  const OPERATOR_EMAIL = "anyplan@me.com";
  const signInCard = document.getElementById("signInCard");
  const desk = document.getElementById("desk");
  const operator = document.getElementById("operator");
  const signInMsg = document.getElementById("signInMsg");
  const notice = document.getElementById("notice");
  const inputs = document.getElementById("inputs");
  let languages = [];
  let chosen = new Set();
  let watched = new Set();
  let prevChosen = new Set();
  let startArmed = false;
  let startCountLeft = 0;
  let startCountTimer = null;
  // 방송실 앱이 꺼지거나 멈추면 status가 더 오지 않습니다. 오래된 running은 방송 중으로 보지 않습니다.
  const STATUS_FRESH_MS = 30000;
  function isBroadcastLive(row) {
    return !!row && row.running === true && Date.now() - (Number(row.updatedAt) || 0) < STATUS_FRESH_MS;
  }
  let startPaintKey = "";
  let statusShellKey = "";
  let spoken = "ko";
  let latest = null;
  let operatorAccounts = [];
  let session = null;
  let idToken = "";
  let tokenExpiresAt = 0;
  let churchId = "";
  let stopWatch = null;
  let styleState = LI.catalog.styleFromSettings(LI.catalog.defaultLiveSettings());
  let captionKey = "";
  let overlayKey = "";
  let fontKey = "";
  let captionBusy = 0;
  let overlayBusy = 0;
  let speechEditors = { traits: null, fixes: null, terms: null };
  let speechDirty = false;
  let preacherCache = [];
  let activePreacherId = "";

  function say(text) {
    signInMsg.textContent = text || "";
  }

  function personText(err) {
    let text = err && err.message ? String(err.message) : "다시 시도해 주세요.";
    text = text.replace(/auth=[^&\s]+/gi, "").replace(/refresh_token=[^&\s]+/gi, "").trim();
    if (!text || /firebase|permission denied|401|error:|https?:/i.test(text)) {
      return "다시 시도해 주세요.";
    }
    return text.slice(0, 180);
  }

  function readSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed.refreshToken !== "string" || !parsed.refreshToken) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeSession(next) {
    session = next;
    try {
      if (!next) sessionStorage.removeItem(SESSION_KEY);
      else sessionStorage.setItem(SESSION_KEY, JSON.stringify({
        refreshToken: next.refreshToken,
        email: next.email || "",
        localId: next.localId || "",
      }));
    } catch (_) { /* 저장이 막혀도 이번 탭의 로그인은 유지합니다 */ }
  }

  function dbUrl(rel) {
    const path = LI.catalog.underRoot(rel);
    return `${LI.catalog.firebase.databaseURL.replace(/\/$/, "")}/${path}.json`;
  }

  function authed(url) {
    const join = url.includes("?") ? "&" : "?";
    return `${url}${join}auth=${encodeURIComponent(idToken)}`;
  }

  async function readJson(res) {
    const text = await res.text();
    if (!text || text === "null") return null;
    return JSON.parse(text);
  }

  async function dbGet(rel) {
    const res = await fetch(authed(dbUrl(rel)), { cache: "no-store" });
    if (!res.ok) throw new Error("다시 시도해 주세요.");
    return readJson(res);
  }

  async function dbPut(rel, value) {
    const res = await fetch(authed(dbUrl(rel)), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
      cache: "no-store",
    });
    if (!res.ok) throw new Error("다시 시도해 주세요.");
  }

  async function dbPatch(rel, value) {
    const res = await fetch(authed(dbUrl(rel)), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
      cache: "no-store",
    });
    if (!res.ok) throw new Error("다시 시도해 주세요.");
  }

  async function refreshToken() {
    const key = LI.catalog.firebase.apiKey;
    if (!key) {
      throw new Error("웹 접속 키를 아직 받지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
    }
    if (!session || !session.refreshToken) throw new Error("다시 로그인해 주세요.");
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
    });
    const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data = await readJson(res);
    if (!res.ok || !data || !data.id_token) throw new Error("다시 로그인해 주세요.");
    idToken = data.id_token;
    tokenExpiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    writeSession({
      refreshToken: data.refresh_token || session.refreshToken,
      email: session.email || "",
      localId: data.user_id || session.localId || "",
    });
    return idToken;
  }

  async function ensureToken() {
    if (idToken && tokenExpiresAt - Date.now() > 60 * 1000) return idToken;
    return refreshToken();
  }

  async function signInPassword(email, password) {
    const key = LI.catalog.firebase.apiKey;
    if (!key) {
      throw new Error("웹 접속 키를 아직 받지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
    }
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const data = await readJson(res);
    if (!res.ok || !data || !data.idToken || !data.refreshToken) {
      throw new Error("이메일과 비밀번호를 확인해 주세요. 비밀번호는 6자 이상입니다.");
    }
    idToken = data.idToken;
    tokenExpiresAt = Date.now() + (Number(data.expiresIn) || 3600) * 1000;
    writeSession({
      refreshToken: data.refreshToken,
      email: data.email || email,
      localId: data.localId || "",
    });
  }

  function isOperatorEmail(email) {
    return String(email || "").trim().toLowerCase() === OPERATOR_EMAIL;
  }

  let placeName = "";

  async function requireChurch() {
    await ensureToken();
    if (!session || !session.localId) throw new Error("로그인 정보가 없습니다. 다시 로그인해 주세요.");
    const link = await dbGet(`accounts/${session.localId}`);
    if (!link || !LI.catalog.isChurchId(link.churchId)) {
      throw new Error("이 계정에 연결된 방송 계정이 없습니다. 등록된 계정으로 로그인해 주세요.");
    }
    const account = await dbGet(`churches/${link.churchId}/account`);
    if (!account || account.uid !== session.localId) {
      throw new Error("로그인한 계정이 이 방송과 맞지 않습니다. 다시 로그인해 주세요.");
    }
    churchId = link.churchId;
    const name = await dbGet(`churches/${link.churchId}/name`);
    const kind = await dbGet(`churches/${link.churchId}/orgKind`);
    const rawName = typeof name === "string" ? name : "";
    const services = LI && LI.orgServices;
    const labeled = services && typeof services.placeLabel === "function"
      ? services.placeLabel({
        name: rawName,
        kind: kind === "company" ? "company" : "church",
      })
      : "";
    const cleaned = services && typeof services.cleanPlaceName === "function"
      ? services.cleanPlaceName(name)
      : rawName.trim();
    placeName = labeled || cleaned || "계정";
    return churchId;
  }

  function paintAudienceCount(raw) {
    const el = document.getElementById("audienceCountLine");
    if (!el || !LI.audience) return;
    const n = LI.audience.countActive(raw);
    el.textContent = `웹 청중: ${n}명 (최대 ${LI.catalog.MAX_WEB_AUDIENCE}명 · 휴대폰 입력 ${LI.catalog.MAX_PHONE_INPUTS}대와 별개 · 요금 없음)`;
  }

  let stopAudience = null;

  function watchAudience() {
    if (stopAudience) stopAudience();
    let stopped = false;
    let source = null;
    let current = null;
    let timer = null;
    const open = async () => {
      if (stopped || !churchId) return;
      try { await ensureToken(); } catch (_) {
        timer = setTimeout(open, 2000);
        return;
      }
      source = new EventSource(authed(dbUrl(`churches/${churchId}/live/audience`)));
      const onEvent = (event) => {
        let payload = null;
        try { payload = JSON.parse(event.data); } catch (err) { return; }
        // put의 data는 { path, data }, patch도 합쳐 전체를 다시 읽기보다 누적합니다.
        if (event.type === "put") {
          if (payload && payload.path === "/") current = payload.data || null;
          else if (payload && typeof payload.path === "string" && payload.path.startsWith("/")) {
            const id = payload.path.slice(1).split("/")[0];
            if (!current || typeof current !== "object") current = {};
            if (payload.data == null) delete current[id];
            else current[id] = payload.data;
          }
        } else if (event.type === "patch" && payload && payload.path === "/" && payload.data) {
          current = { ...(current || {}), ...payload.data };
        }
        paintAudienceCount(current);
      };
      source.addEventListener("put", onEvent);
      source.addEventListener("patch", onEvent);
      source.onerror = () => {
        try { source.close(); } catch (err) { /* 끊긴 줄은 다시 엽니다 */ }
        if (!stopped) timer = setTimeout(open, 2000);
      };
    };
    open();
    stopAudience = () => {
      stopped = true;
      clearTimeout(timer);
      if (source) source.close();
    };
  }

  function watchStatus() {
    if (stopWatch) stopWatch();
    let stopped = false;
    let source = null;
    let current = null;
    let timer = null;
    const open = async () => {
      if (stopped) return;
      try { await ensureToken(); } catch (_) {
        timer = setTimeout(open, 1500);
        return;
      }
      source = new EventSource(authed(dbUrl(`churches/${churchId}/room/status`)));
      const onEvent = (event) => {
        let payload = null;
        try { payload = JSON.parse(event.data); } catch (err) { return; }
        current = LI.roomSync.applyStreamEvent(current, event.type, payload);
        if (!desk.hidden) showStatus(LI.roomSync.publicStatus(current));
      };
      source.addEventListener("put", onEvent);
      source.addEventListener("patch", onEvent);
      source.onerror = () => {
        try { source.close(); } catch (err) { /* 끊긴 줄은 다시 엽니다 */ }
        if (!stopped) timer = setTimeout(open, 1500);
      };
    };
    open();
    stopWatch = () => {
      stopped = true;
      clearTimeout(timer);
      if (source) source.close();
    };
  }

  async function command(patch) {
    await ensureToken();
    const current = await dbGet(`churches/${churchId}/room/desired`);
    const next = LI.roomSync.withRev(current, patch || {});
    await dbPut(`churches/${churchId}/room/desired`, next);
    return next;
  }

  function paintMoney(status) {
    const row = status || {};
    const ready = row.updatedAt > 0;
    document.getElementById("balanceCost").textContent = ready ? (row.balanceLabel || "0원") : "불러오는 중";
    document.getElementById("sessionCost").textContent = ready ? (row.sessionLabel || "이번 0원") : "불러오는 중";
    document.getElementById("prepaidTime").textContent = ready ? (row.remainingLabel || "남은 시간 없음") : "불러오는 중";
    notice.textContent = row.notice || "";
    document.getElementById("offline").hidden = row.online !== false && row.updatedAt > 0;
    const show = document.getElementById("showName");
    if (document.activeElement !== show) show.checked = row.showName !== false;
  }

  let languageKey = "";
  let watchKey = "";

  function syncWatchedToChosen() {
    const next = new Set();
    chosen.forEach((code) => {
      if (watched.has(code) || !prevChosen.has(code) || watched.size === 0) next.add(code);
    });
    if (!next.size) chosen.forEach((code) => next.add(code));
    watched = next;
    prevChosen = new Set(chosen);
  }

  function paintWatchLangs() {
    const box = document.getElementById("watchLangs");
    if (!box) return;
    const codes = [...chosen].sort();
    const nextKey = codes.join(",");
    if (nextKey === watchKey && box.childElementCount) {
      box.querySelectorAll("button.chip").forEach((btn) => {
        btn.classList.toggle("on", watched.has(btn.dataset.code));
        btn.hidden = !chosen.has(btn.dataset.code);
      });
      return;
    }
    watchKey = nextKey;
    box.innerHTML = "";
    if (!codes.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "아래에 번역할 언어를 먼저 고르세요.";
      box.append(empty);
      return;
    }
    codes.forEach((code) => {
      const lang = languages.find((row) => row.code === code);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = watched.has(code) ? "chip on" : "chip";
      btn.dataset.code = code;
      btn.textContent = lang ? `${lang.flag || ""} ${lang.name}`.trim() : code;
      btn.addEventListener("click", () => {
        if (watched.has(code) && watched.size <= 1) return;
        if (watched.has(code)) watched.delete(code);
        else watched.add(code);
        btn.classList.toggle("on", watched.has(code));
        applyWatchFilter();
      });
      box.append(btn);
    });
  }

  function applyWatchFilter() {
    const box = document.getElementById("cards");
    if (!box) return;
    box.querySelectorAll(".card[data-lang]").forEach((card) => {
      card.hidden = !watched.has(card.dataset.lang);
    });
  }

  function styleOutputCodes() {
    const codes = [spoken, ...[...chosen].filter((code) => code !== spoken)];
    return codes.filter((code) => LI.catalog.langByCode[code]);
  }

  function makeQr(url) {
    return new Promise((resolve) => {
      if (!window.LIQR || typeof LIQR.toDataURL !== "function") {
        resolve("");
        return;
      }
      try {
        LIQR.toDataURL(url, { margin: 1, width: 320, errorCorrectionLevel: "M" }, (err, dataUrl) => {
          resolve(err || !dataUrl ? "" : dataUrl);
        });
      } catch (_) {
        resolve("");
      }
    });
  }

  function captionNote(text) {
    const box = document.getElementById("captionMsg");
    if (box) box.textContent = text || "";
  }

  function overlayNote(text) {
    const box = document.getElementById("overlayMsg");
    if (box) box.textContent = text || "";
  }

  function downloadDataUrl(dataUrl, fileName, noteFn) {
    const note = typeof noteFn === "function" ? noteFn : captionNote;
    if (!dataUrl) {
      note("QR이 아직 없습니다.");
      return;
    }
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = fileName || "자막-QR.png";
    document.body.append(link);
    link.click();
    link.remove();
    note("QR을 저장했습니다.");
  }

  function captionActions(url, qrDataUrl, fileName, title, noteFn) {
    const note = typeof noteFn === "function" ? noteFn : captionNote;
    const row = document.createElement("div");
    row.className = "caption-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "ghost";
    copy.textContent = "복사";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(url);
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
      window.open(url, "_blank", "noopener,noreferrer");
    });
    const save = document.createElement("button");
    save.type = "button";
    save.className = "ghost";
    save.textContent = "QR 저장";
    save.addEventListener("click", () => downloadDataUrl(qrDataUrl, fileName, note));
    const share = document.createElement("button");
    share.type = "button";
    share.className = "ghost";
    share.textContent = "공유";
    share.addEventListener("click", async () => {
      try {
        if (navigator.share) {
          await navigator.share({ title: title || "자막링크", url, text: url });
          note("공유 창을 열었습니다.");
          return;
        }
        await navigator.clipboard.writeText(url);
        note("공유가 안 되어 링크를 복사했습니다.");
      } catch (_) {
        note("공유하지 못했습니다.");
      }
    });
    row.append(copy, open, save, share);
    return row;
  }

  function paintCaptionCard(title, url, qrDataUrl, fileName, noteFn) {
    const card = document.createElement("article");
    card.className = "caption-card";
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
    card.append(link, captionActions(url, qrDataUrl, fileName, title, noteFn));
    return card;
  }

  async function refreshCaptions() {
    const box = document.getElementById("captionLinks");
    if (!box || !churchId) return;
    const home = LI.catalog.homeLink(LI.catalog.pagesBase, churchId);
    const codes = styleOutputCodes();
    const nextKey = `${churchId}|${home}|${codes.join(",")}`;
    if (nextKey === captionKey && box.childElementCount) return;
    const ticket = ++captionBusy;
    captionKey = nextKey;
    const homeQr = await makeQr(home);
    const items = LI.catalog.buildLinks(LI.catalog.pagesBase, churchId, codes);
    const painted = [];
    for (const item of items) {
      painted.push({
        ...item,
        listenQr: await makeQr(item.listen),
      });
    }
    if (ticket !== captionBusy) return;
    box.innerHTML = "";
    // 맨 위는 앱 없이 언어 고르기 입장, 아래는 언어별 listen 바로보기입니다.
    box.append(paintCaptionCard("앱 없이 입장", home, homeQr, "자막링크-QR.png", captionNote));
    painted.forEach((item) => {
      const label = `${item.flag || ""} ${item.name || item.code} 바로보기`.trim();
      box.append(paintCaptionCard(label, item.listen, item.listenQr, `자막-${item.code}-QR.png`, captionNote));
    });
  }

  async function refreshOverlays() {
    const box = document.getElementById("overlayLinks");
    if (!box || !churchId) return;
    const codes = styleOutputCodes();
    const nextKey = `${churchId}|${codes.join(",")}`;
    if (nextKey === overlayKey && box.childElementCount) return;
    const ticket = ++overlayBusy;
    overlayKey = nextKey;
    const items = LI.catalog.buildLinks(LI.catalog.pagesBase, churchId, codes);
    const painted = [];
    for (const item of items) {
      painted.push({
        ...item,
        overlayQr: await makeQr(item.overlay),
      });
    }
    if (ticket !== overlayBusy) return;
    box.innerHTML = "";
    if (!painted.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "번역할 언어를 고르면 OBS 오버레이 링크가 나옵니다.";
      box.append(empty);
      return;
    }
    // 언어별 OBS 오버레이만 따로 보여 줍니다. (자막 listen 카드는 넣지 않습니다.)
    painted.forEach((item) => {
      const label = `${item.flag || ""} ${item.name || item.code} OBS`.trim();
      box.append(paintCaptionCard(label, item.overlay, item.overlayQr, `OBS-${item.code}-QR.png`, overlayNote));
    });
  }

  function fillStyleControls() {
    const global = (styleState && styleState.global) || {};
    markChoice(document.getElementById("layout"), "data-layout", global.layout || "bottom");
    markChoice(document.getElementById("align"), "data-align", global.align || "center");
    const color = document.getElementById("color");
    const bg = document.getElementById("bgColor");
    const opacity = document.getElementById("opacity");
    if (color) color.value = global.color || "#ffffff";
    if (bg) bg.value = global.bgColor || "#000000";
    if (opacity && document.activeElement !== opacity) {
      opacity.value = global.bgOpacity !== undefined ? global.bgOpacity : 0.7;
    }
  }

  function paintFontRows() {
    const rows = document.getElementById("fontRows");
    if (!rows) return;
    const codes = styleOutputCodes();
    const nextKey = codes.join(",");
    if (nextKey === fontKey && rows.childElementCount) return;
    fontKey = nextKey;
    rows.innerHTML = "";
    if (!codes.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "오늘 번역할 언어를 고르면 나라별 글자 설정이 나타납니다.";
      rows.append(empty);
      return;
    }
    const faces = LI.catalog.subtitleFonts || [];
    codes.forEach((code) => {
      const lang = LI.catalog.langByCode[code];
      if (!lang) return;
      const font = (styleState.fonts && styleState.fonts[code]) || {};
      const row = document.createElement("div");
      row.className = "font-row";
      const name = document.createElement("span");
      name.textContent = `${lang.flag || ""} ${lang.name}`.trim();
      const controls = document.createElement("span");
      controls.className = "font-controls";
      const faceBox = document.createElement("div");
      faceBox.className = "font-faces choice";
      faceBox.setAttribute("role", "group");
      faceBox.setAttribute("aria-label", `${lang.name} 글꼴`);
      const selected = faces.some((face) => face.id === font.font)
        ? font.font
        : LI.catalog.subtitleFontId(undefined, code);
      faces.forEach((face) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.font = face.id;
        btn.textContent = face.label;
        if (face.id === selected) btn.classList.add("on");
        btn.addEventListener("click", () => {
          markChoice(faceBox, "data-font", face.id);
        });
        faceBox.append(btn);
      });
      const sizeLabel = document.createElement("span");
      sizeLabel.textContent = "크기";
      const size = document.createElement("input");
      size.type = "number";
      size.min = "8";
      size.max = "240";
      size.dataset.size = code;
      size.value = font.fontSize || lang.defaultSize || 48;
      const spaceLabel = document.createElement("span");
      spaceLabel.textContent = "자간";
      const space = document.createElement("input");
      space.type = "number";
      space.step = "0.5";
      space.dataset.space = code;
      space.value = font.letterSpacing !== undefined ? font.letterSpacing : (lang.defaultSpacing || 0);
      faceBox.dataset.lang = code;
      controls.append(faceBox, sizeLabel, size, spaceLabel, space);
      row.append(name, controls);
      rows.append(row);
    });
  }

  function readStyleForm() {
    const fonts = { ...(styleState && styleState.fonts ? styleState.fonts : {}) };
    styleOutputCodes().forEach((code) => {
      const size = document.querySelector(`[data-size="${code}"]`);
      const space = document.querySelector(`[data-space="${code}"]`);
      const faceBox = document.querySelector(`.font-faces[data-lang="${code}"]`);
      const on = faceBox && faceBox.querySelector("button.on");
      if (!size || !space) return;
      fonts[code] = {
        font: on ? on.getAttribute("data-font") : LI.catalog.subtitleFontId(undefined, code),
        fontSize: size.value,
        letterSpacing: space.value,
      };
    });
    return {
      layout: choiceValue(document.getElementById("layout"), "data-layout", "bottom"),
      align: choiceValue(document.getElementById("align"), "data-align", "center"),
      color: document.getElementById("color").value,
      bgColor: document.getElementById("bgColor").value,
      bgOpacity: document.getElementById("opacity").value,
      fonts,
    };
  }

  async function loadStyle() {
    if (!churchId) return;
    try {
      const existing = await dbGet(`churches/${churchId}/live/settings`);
      styleState = LI.catalog.styleFromSettings(existing || LI.catalog.defaultLiveSettings());
      fontKey = "";
      fillStyleControls();
      paintFontRows();
    } catch (err) {
      const msg = document.getElementById("styleMsg");
      if (msg) msg.textContent = personText(err);
    }
  }

  function paintLanguages() {
    const box = document.getElementById("langs");
    const nextKey = `${spoken}|${[...chosen].sort().join(",")}|${languages.map((lang) => lang.code).join(",")}`;
    if (nextKey === languageKey && box.childElementCount) {
      box.querySelectorAll("button.chip").forEach((btn) => {
        btn.classList.toggle("on", chosen.has(btn.dataset.code));
      });
      syncWatchedToChosen();
      paintWatchLangs();
      paintFontRows();
      refreshCaptions().catch(() => {});
      refreshOverlays().catch(() => {});
      return;
    }
    languageKey = nextKey;
    box.innerHTML = "";
    languages.filter((lang) => lang.code !== spoken).forEach((lang) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = chosen.has(lang.code) ? "chip on" : "chip";
      btn.dataset.code = lang.code;
      btn.textContent = `${lang.flag || ""} ${lang.name}`.trim();
      btn.addEventListener("click", async () => {
        if (chosen.has(lang.code)) chosen.delete(lang.code);
        else chosen.add(lang.code);
        btn.classList.toggle("on", chosen.has(lang.code));
        syncWatchedToChosen();
        paintWatchLangs();
        applyWatchFilter();
        fontKey = "";
        captionKey = "";
        overlayKey = "";
        paintFontRows();
        refreshCaptions().catch(() => {});
        refreshOverlays().catch(() => {});
        try {
          await command({ spoken, targets: [...chosen] });
        } catch (err) {
          notice.textContent = personText(err);
        }
      });
      box.append(btn);
    });
    syncWatchedToChosen();
    paintWatchLangs();
    paintFontRows();
    refreshCaptions().catch(() => {});
    refreshOverlays().catch(() => {});
  }

  function paintStartButton(running, gaps) {
    const start = document.getElementById("start");
    const stop = document.getElementById("stop");
    const hint = document.getElementById("confirmHint");
    if (!start) return;
    // 마이크 레벨만 자주 바뀌어도 시작/시작확인 단추 DOM을 다시 쓰지 않습니다.
    // textContent를 거듭 고치면 클릭이 씹혀 「시작확인」이 되다 말다 합니다.
    const row = latest || {};
    const gapText = Array.isArray(gaps) ? gaps.join("|") : "";
    const targetsKey = (row.targets || [...chosen]).join(",");
    const nextPaint = [
      running ? "1" : "0",
      startArmed ? "1" : "0",
      gapText,
      row.spoken || spoken,
      targetsKey,
      row.balanceLabel || "",
      row.remainingLabel || "",
    ].join("|");
    if (nextPaint === startPaintKey) return;
    startPaintKey = nextPaint;
    if (running) {
      startArmed = false;
      start.textContent = "시작";
      start.classList.remove("confirm-ready");
      start.disabled = true;
      start.setAttribute("aria-label", "시작");
      if (stop) {
        stop.disabled = false;
        stop.textContent = "종료";
      }
      if (hint) hint.hidden = true;
      return;
    }
    if (startArmed) {
      // 같은 단추 글자만 「시작확인」으로 바꿉니다. 다시 누르면 방송이 시작됩니다.
      // 준비 갭·마이크 무신호(레벨 0)가 있어도 단추는 눌러지게 둡니다.
      // 「종료」는 이 단계에서 「취소」로 바뀌어 시작확인을 되돌립니다.
      start.textContent = "시작확인";
      start.classList.add("confirm-ready");
      start.setAttribute("aria-label", "confirmStart");
      start.disabled = false;
      if (stop) {
        stop.disabled = false;
        stop.textContent = "취소";
      }
      if (hint) {
        const spokenName = langLabel(row.spoken || spoken);
        const targets = (row.targets || [...chosen]).map(langLabel).join(", ") || "번역 없음";
        const blocked = Array.isArray(gaps) && gaps.length > 0;
        hint.hidden = false;
        hint.textContent = blocked
          ? `아직 준비되지 않았습니다: ${(gaps || []).join(", ")}. 입력 장치와 기록 폴더는 방송실 앱에서 맞춥니다. 마이크에 소리가 없어도 시작할 수 있습니다. 「취소」로 되돌릴 수 있습니다.`
          : `말하는 언어 ${spokenName}. 번역 ${targets}. 남은 충전금 ${row.balanceLabel || "0원"}. ${row.remainingLabel || "남은 시간 없음"}. 마이크에 소리가 없어도 됩니다. 다시 누르면 시작합니다. 아니면 「취소」를 누르세요.`;
      }
    } else {
      // 시작 전 대기: 설정을 다 본 뒤 「시작」을 누르라고 안내합니다.
      start.textContent = "시작";
      start.classList.remove("confirm-ready");
      start.setAttribute("aria-label", "시작");
      start.disabled = false;
      if (stop) {
        stop.disabled = true;
        stop.textContent = "종료";
      }
      if (hint) {
        hint.hidden = false;
        hint.textContent = "모든 설정을 확인한 뒤 「시작」을 누르세요.";
      }
    }
  }

  // 소리 막대(level)만 바뀐 갱신인지 봅니다. 시작 단추·언어 목록은 그대로 둡니다.
  function statusShell(status) {
    const row = status || {};
    const inputs = Array.isArray(row.inputs) ? row.inputs : [];
    const inputShell = inputs.map((item) => (
      `${item.key}|${item.title}|${item.connected}|${item.joining}|${item.code}|${item.live}|${item.name}|${item.spoken || "ko"}|${item.showName !== false}`
    )).join(";");
    return [
      row.running === true ? "1" : "0",
      row.online === false ? "0" : "1",
      (row.gaps || []).join("|"),
      row.spoken || "",
      (row.targets || []).join(","),
      row.sessionKind || "",
      row.preacherName || "",
      row.sensitivity || "",
      String(row.phoneCount || 0),
      row.folderReady === true ? "1" : "0",
      row.folderLabel || "",
      row.deviceReady === true ? "1" : "0",
      row.balanceLabel || "",
      row.remainingLabel || "",
      row.sessionLabel || "",
      row.notice || "",
      row.bulletinLabel || "",
      row.showName === false ? "0" : "1",
      JSON.stringify(row.speech || {}),
      inputShell,
      JSON.stringify(row.board || {}),
      JSON.stringify(row.logs || []),
    ].join("\n");
  }

  function markChoice(box, attr, value) {
    if (!box) return;
    box.querySelectorAll("button").forEach((btn) => {
      btn.classList.toggle("on", btn.getAttribute(attr) === value);
    });
  }

  function paintPhoneCount(count) {
    const box = document.getElementById("phoneCount");
    if (!box) return;
    if (!box.childElementCount) {
      for (let n = 0; n <= 8; n += 1) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.count = String(n);
        btn.textContent = String(n);
        btn.addEventListener("click", () => {
          markChoice(box, "data-count", String(n));
          sendPatch({ phoneCount: n });
        });
        box.append(btn);
      }
    }
    markChoice(box, "data-count", String(count || 0));
  }

  let inputKey = "";
  let heardKey = "";
  let cardKey = "";
  let logKey = "";
  let gapKey = "";

  function fieldIdle(id) {
    const el = document.getElementById(id);
    return !el || document.activeElement !== el;
  }

  function speechFocusIdle() {
    const focus = document.activeElement;
    if (!focus || !focus.closest) return true;
    return !focus.closest("#traitsList, #fixesList, #termsList");
  }

  function syncSpeechHidden() {
    const traits = speechEditors.traits ? speechEditors.traits.getValue() : "";
    const fixes = speechEditors.fixes ? speechEditors.fixes.getValue() : "";
    const terms = speechEditors.terms ? speechEditors.terms.getValue() : "";
    document.getElementById("traits").value = traits;
    document.getElementById("fixes").value = fixes;
    document.getElementById("terms").value = terms;
    return { traits, fixes, terms };
  }

  function setSpeechValues(speech) {
    const row = speech && typeof speech === "object" ? speech : {};
    if (speechEditors.traits) speechEditors.traits.setValue(row.traits || "");
    if (speechEditors.fixes) speechEditors.fixes.setValue(row.fixes || "");
    if (speechEditors.terms) speechEditors.terms.setValue(row.terms || "");
    syncSpeechHidden();
  }

  function matchPreacherByName(name) {
    const norm = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
    const target = norm(name);
    if (!target) return null;
    return preacherCache.find((row) => {
      const current = norm(row && row.name);
      return current && (current === target || current.includes(target) || target.includes(current));
    }) || null;
  }

  function glossaryMsg(text) {
    const el = document.getElementById("churchGlossaryMsg");
    if (el) el.textContent = String(text || "");
  }

  async function loadChurchGlossary() {
    const box = document.getElementById("churchGlossary");
    if (!box || !churchId) return "";
    const raw = await dbGet(`churches/${churchId}/glossary`);
    const text = typeof raw === "string" && raw.trim()
      ? raw
      : LI.catalog.defaultGlossary(placeName || "");
    if (fieldIdle("churchGlossary")) box.value = text;
    return text;
  }

  async function refreshPreachers() {
    if (!churchId) {
      preacherCache = [];
      return [];
    }
    const raw = (await dbGet(`churches/${churchId}/preachers`)) || {};
    preacherCache = Object.entries(raw)
      .filter(([id, row]) => LI.catalog.isPreacherId(id) && row && typeof row === "object")
      .map(([id, row]) => ({
        id,
        name: typeof row.name === "string" ? row.name : id,
        traits: typeof row.traits === "string" ? row.traits : "",
        corrections: typeof row.corrections === "string" ? row.corrections : "",
        terms: typeof row.terms === "string" ? row.terms : "",
        sensitivity: row.sensitivity === "high" || row.sensitivity === "low" ? row.sensitivity : "normal",
        pausePoints: typeof row.pausePoints === "string" ? row.pausePoints : "",
        accuracy: typeof row.accuracy === "string" ? row.accuracy : "",
        naturalness: typeof row.naturalness === "string" ? row.naturalness : "",
        sermonCount: Number(row.sermonCount) || 0,
        createdAt: Number(row.createdAt) || Date.now(),
        updatedAt: Number(row.updatedAt) || 0,
      }));
    return preacherCache;
  }

  function profileMsg(text) {
    const el = document.getElementById("preacherProfileMsg");
    if (el) el.textContent = text || "";
  }

  function normalizeSessionKind(kind) {
    const raw = String(kind || "");
    if (raw === "강의" || raw === "연설") return "강연";
    if (raw === "설교") return "예배";
    if (raw === "행사") return "회의";
    if (raw === "강연" || raw === "예배" || raw === "회의") return raw;
    return "";
  }

  function roleLabel(kind) {
    const mode = normalizeSessionKind(kind);
    if (mode === "예배") return "설교자";
    if (mode === "회의") return "사회자";
    if (mode === "강연") return "강연자";
    return "이름";
  }

  function paintRoleLabel(kind) {
    const label = document.getElementById("roleNameLabel");
    const input = document.getElementById("preacherName");
    const role = roleLabel(kind);
    if (label) label.textContent = role;
    if (input) input.placeholder = `자막에 보일 ${role}`;
  }

  function paintMaterialMode(kind) {
    const slots = document.getElementById("materialSlots");
    const hint = document.getElementById("materialHint");
    const mode = normalizeSessionKind(kind);
    if (slots) slots.setAttribute("data-mode", mode);
    if (!hint) return;
    if (mode === "강연") hint.textContent = "강연 모드: 강연자료를 올리면 순서·제목·고유명을 뽑아 교정에 씁니다.";
    else if (mode === "예배") hint.textContent = "예배 모드: 주보·성경·찬송·공동기도문을 올리면 고유명·용어를 교정에 반영합니다.";
    else if (mode === "회의") hint.textContent = "회의 모드: 회의자료를 올리면 안건·순서·고유명을 교정에 참고합니다.";
    else hint.textContent = "모드를 고르면 올릴 자료 칸이 바뀝니다. 사진·이미지로 올리면 방송실에서 분석해 고유명·용어를 교정에 씁니다.";
  }

  function appendMaterialLog(name) {
    const list = document.getElementById("materialLog");
    if (!list) return;
    list.hidden = false;
    const item = document.createElement("li");
    item.textContent = `${name} 올림`;
    list.append(item);
  }

  async function uploadMaterialFile(file, materialName) {
    const msg = document.getElementById("bulletinMsg");
    const label = String(materialName || "기초자료").trim() || "기초자료";
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.62));
    if (!blob) throw new Error("자료 사진을 올리지 못했습니다.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    const image = btoa(binary);
    if (image.length > 160000) throw new Error("자료 사진이 너무 큽니다. 더 작은 사진을 올려 주세요.");
    if (msg) msg.textContent = `${label}을(를) 방송실로 보내는 중입니다.`;
    await command({ sheet: { name: label, image } });
    appendMaterialLog(label);
    if (msg) msg.textContent = `${label}을(를) 올렸습니다. 모드에 맞는 자료를 더 올릴 수 있습니다.`;
  }

  function bindSpeechTabs() {
    const tabs = document.querySelectorAll(".speech-tabs [data-speech-tab]");
    tabs.forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-speech-tab") || "traits";
        tabs.forEach((other) => other.classList.toggle("on", other === btn));
        document.querySelectorAll(".speech-frame[data-speech-panel]").forEach((panel) => {
          panel.hidden = panel.getAttribute("data-speech-panel") !== id;
        });
      });
    });
  }

  function choiceValue(box, attr, fallback) {
    const on = box && box.querySelector("button.on");
    if (!on) return fallback;
    return on.getAttribute(attr);
  }

  function langLabel(code) {
    const row = languages.find((lang) => lang.code === code);
    return row ? row.name : code;
  }

  function paintOps(status) {
    const row = status || {};
    const onAir = document.getElementById("onAir");
    const running = isBroadcastLive(row);
    onAir.hidden = !running;
    const focus = document.activeElement;
    if (!focus || !focus.closest || !focus.closest("#sessionKind")) {
      const kind = normalizeSessionKind(row.sessionKind);
      markChoice(document.getElementById("sessionKind"), "data-kind", kind);
      paintRoleLabel(kind);
      paintMaterialMode(kind);
    }
    const name = document.getElementById("preacherName");
    if (fieldIdle("preacherName")) name.value = row.preacherName || "";
    if (!focus || !focus.closest || !focus.closest("#sensitivity")) {
      markChoice(document.getElementById("sensitivity"), "data-sense", row.sensitivity || "normal");
    }
    if (!focus || !focus.closest || !focus.closest("#captionSourceMode")) {
      const mode = row.captionSourceMode === "pp_priority" || row.captionSourceMode === "mic_priority"
        ? row.captionSourceMode
        : "hybrid_pp_priority";
      markChoice(document.getElementById("captionSourceMode"), "data-caption-source", mode);
    }
    const strip = document.getElementById("ppStripLabels");
    if (strip && fieldIdle("ppStripLabels")) strip.checked = row.ppStripLabels !== false;
    const speech = row.speech || {};
    if (speechFocusIdle() && !speechDirty) {
      setSpeechValues(speech);
    }
    if (!focus || !focus.closest || !focus.closest("#phoneCount")) {
      paintPhoneCount(row.phoneCount || 0);
    }
    const folder = document.getElementById("folderLine");
    folder.textContent = row.folderReady
      ? `기록 폴더가 준비되었습니다.${row.folderLabel ? ` ${row.folderLabel}` : ""}`
      : "기록 폴더는 방송실 앱에서 고릅니다. 폴더가 준비되기 전에는 시작할 수 없습니다.";
    const gaps = Array.isArray(row.gaps) ? row.gaps : [];
    const nextGaps = gaps.join("|");
    if (nextGaps !== gapKey) {
      gapKey = nextGaps;
      const list = document.getElementById("setupGaps");
      list.innerHTML = "";
      gaps.forEach((gap) => {
        const item = document.createElement("li");
        item.textContent = gap === "입력 장치" ? "입력 장치 (방송실에서 고름)" : gap;
        list.append(item);
      });
      list.hidden = gaps.length === 0;
    }
    document.getElementById("bulletinMsg").textContent = row.bulletinLabel || "아직 올린 진행자료가 없습니다.";
    paintStartButton(running, gaps);
  }

  function paintBoard(status) {
    const board = status && status.board ? status.board : { live: "", heard: [], cards: [] };
    document.getElementById("live").textContent = board.live || "대기 중...";
    const heard = Array.isArray(board.heard) ? board.heard : [];
    const nextHeard = JSON.stringify(heard);
    if (nextHeard !== heardKey) {
      heardKey = nextHeard;
      const stack = document.getElementById("koStack");
      stack.innerHTML = "";
      heard.forEach((item) => {
        const block = document.createElement("article");
        block.className = "ko-line";
        const line = document.createElement("p");
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "듣는 말";
        line.append(tag, document.createTextNode(item.body || ""));
        block.append(line);
        (item.fixes || []).forEach((fix) => {
          const corrected = document.createElement("p");
          corrected.className = "corrected";
          const fixTag = document.createElement("span");
          fixTag.className = "tag";
          fixTag.textContent = "교정";
          corrected.append(fixTag, document.createTextNode(fix));
          block.append(corrected);
        });
        stack.append(block);
      });
      stack.scrollTop = stack.scrollHeight;
    }
    const cards = Array.isArray(board.cards) ? board.cards : [];
    const nextCards = JSON.stringify(cards);
    if (nextCards !== cardKey) {
      cardKey = nextCards;
      const box = document.getElementById("cards");
      box.innerHTML = "";
      cards.forEach((item) => {
        const card = document.createElement("article");
        card.className = "card";
        card.dataset.lang = item.lang || "";
        card.hidden = watched.size > 0 && !watched.has(item.lang);
        const title = document.createElement("p");
        title.textContent = langLabel(item.lang);
        const body = document.createElement("p");
        body.textContent = item.body || "";
        card.append(title, body);
        box.append(card);
      });
    } else {
      applyWatchFilter();
    }
    const logs = status && Array.isArray(status.logs) ? status.logs : [];
    const nextLogs = JSON.stringify(logs);
    if (nextLogs !== logKey) {
      logKey = nextLogs;
      const log = document.getElementById("log");
      log.innerHTML = "";
      logs.forEach((item) => {
        const line = document.createElement("p");
        const body = item.body || "";
        if (item.level === "error") {
          line.className = "error";
          line.textContent = personText({ message: body || "다시 시도해 주세요." });
        } else {
          line.textContent = body;
        }
        log.append(line);
      });
    }
  }

  function fillSpokenSelect(select, current) {
    select.innerHTML = "";
    const codes = languages.length
      ? languages
      : (LI.catalog.languages || []).map((lang) => ({ code: lang.code, name: lang.name, flag: lang.flag }));
    codes.forEach((lang) => {
      const option = document.createElement("option");
      option.value = lang.code;
      option.textContent = `${lang.flag || ""} ${lang.name}`.trim();
      select.append(option);
    });
    const known = codes.some((lang) => lang.code === current) ? current : "ko";
    select.value = known;
  }

  function paintInputs(status) {
    const rows = status && Array.isArray(status.inputs) ? status.inputs : [];
    const nextKey = rows.map((row) => `${row.key}|${row.title}|${row.connected}|${row.joining}|${row.code}|${row.live}|${row.name}|${row.spoken || "ko"}|${row.showName !== false}|${!!row.canMix}|${!!row.mix}`).join(";");
    if (nextKey === inputKey && inputs.childElementCount) {
      rows.forEach((row) => {
        const fill = inputs.querySelector(`[data-level="${row.key}"]`);
        if (fill) fill.style.width = `${Math.max(0, Math.min(100, Math.round((row.level || 0) * 280)))}%`;
      });
      return;
    }
    inputKey = nextKey;
    inputs.innerHTML = "";
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "방송실에 마이크나 휴대폰이 아직 없습니다.";
      inputs.append(empty);
      return;
    }
    rows.forEach((row) => {
      const card = document.createElement("article");
      card.className = "tile";
      const head = document.createElement("div");
      head.className = "tile-head";
      const title = document.createElement("p");
      title.className = "tile-title";
      const state = row.connected ? "연결됨" : (row.joining ? "연결중" : "미연결");
      const stateClass = row.connected ? "state-on" : (row.joining ? "state-wait" : "state-off");
      const stateEl = document.createElement("span");
      stateEl.className = stateClass;
      stateEl.textContent = state;
      title.append(
        document.createTextNode(`${row.title}${row.name ? ` · ${row.name}` : ""}${row.code ? ` · ${row.code}` : ""} · `),
        stateEl,
      );
      head.append(title);
      const controls = document.createElement("div");
      controls.className = "tile-controls";
      const spokenSelect = document.createElement("select");
      spokenSelect.className = "spoken-pick";
      spokenSelect.setAttribute("aria-label", `${row.title || "입력"} 말하는 언어`);
      fillSpokenSelect(spokenSelect, row.spoken || "ko");
      const name = document.createElement("input");
      name.value = row.name || "";
      name.maxLength = 40;
      name.placeholder = "이름";
      const live = document.createElement("button");
      live.type = "button";
      live.textContent = row.live === false ? "꺼짐" : "켜짐";
      live.className = row.live === false ? "ghost" : "";
      const show = document.createElement("label");
      show.className = "check";
      const showBox = document.createElement("input");
      showBox.type = "checkbox";
      showBox.checked = row.showName !== false;
      showBox.setAttribute("aria-label", `${row.title || "입력"} 이름을 자막에 표시`);
      show.append(showBox, document.createTextNode(" 이 이름을 자막에 표시"));
      controls.append(spokenSelect, name, live, show);
      let mixBox = null;
      if (row.kind === "mic" && row.canMix) {
        const mix = document.createElement("label");
        mix.className = "check";
        mixBox = document.createElement("input");
        mixBox.type = "checkbox";
        mixBox.checked = !!row.mix;
        mixBox.setAttribute("aria-label", "스테레오 두 채널을 합쳐 한 줄로 듣기");
        mix.title = "마이크 두 개를 스테레오 입력 한 개에 꽂았을 때 켭니다. 끄면 두 채널을 따로 인식합니다.";
        mix.append(mixBox, document.createTextNode(" 다음 채널과 합쳐 듣기(스테레오 마이크 2개)"));
        controls.append(mix);
      }
      const bar = document.createElement("div");
      bar.className = "meter";
      const fill = document.createElement("span");
      fill.dataset.level = row.key;
      fill.style.width = `${Math.max(0, Math.min(100, Math.round((row.level || 0) * 280)))}%`;
      bar.append(fill);
      const save = async (patch) => {
        const next = (latest && latest.inputs ? latest.inputs : []).map((item) => (
          item.key === row.key ? { ...item, ...patch } : item
        ));
        try {
          latest = { ...(latest || {}), inputs: next };
          await command({ inputs: next });
        } catch (err) {
          notice.textContent = personText(err);
        }
      };
      spokenSelect.addEventListener("change", () => save({ spoken: spokenSelect.value }));
      name.addEventListener("change", () => save({ name: name.value }));
      live.addEventListener("click", () => save({ live: row.live === false }));
      showBox.addEventListener("change", () => save({ showName: showBox.checked }));
      if (mixBox) mixBox.addEventListener("change", () => save({ mix: mixBox.checked }));
      card.append(head, controls, bar);
      inputs.append(card);
    });
  }

  function showStatus(status) {
    latest = status || latest;
    if (!latest) return;
    const nextShell = statusShell(latest);
    // 마이크 레벨만 바뀌면 막대만 고칩니다. 시작/시작확인 단추는 건드리지 않습니다.
    if (nextShell === statusShellKey) {
      paintInputs(latest);
      return;
    }
    statusShellKey = nextShell;
    if (Array.isArray(latest.targets)) chosen = new Set(latest.targets);
    if (latest.spoken) spoken = latest.spoken;
    paintMoney(latest);
    paintLanguages();
    paintOps(latest);
    paintBoard(latest);
    paintInputs(latest);
  }

  function openDesk(email) {
    signInCard.hidden = true;
    operator.hidden = true;
    desk.hidden = false;
    document.getElementById("costHead").hidden = false;
    document.getElementById("opsBar").hidden = false;
    document.getElementById("placeLine").textContent = placeName || "계정";
    document.getElementById("accountLine").textContent = email || "";
    languages = (LI.catalog.languages || []).map((lang) => ({
      code: lang.code,
      name: lang.name,
      flag: lang.flag,
    }));
    spoken = "ko";
    chosen = new Set(LI.catalog.defaultSelectedTargets());
    watched = new Set(chosen);
    startArmed = false;
    startPaintKey = "";
    statusShellKey = "";
    captionKey = "";
    overlayKey = "";
    fontKey = "";
    paintLanguages();
    paintStartButton(false, []);
    paintAudienceCount(null);
    watchStatus();
    watchAudience();
    ensureToken().then(async () => {
      await loadStyle();
      const value = await dbGet(`churches/${churchId}/room/status`);
      showStatus(LI.roomSync.publicStatus(value));
      const audience = await dbGet(`churches/${churchId}/live/audience`);
      paintAudienceCount(audience);
    }).catch((err) => {
      notice.textContent = personText(err);
    });
  }

  function stamp(at) {
    const when = new Date(at);
    const pad = (n) => String(n).padStart(2, "0");
    return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
  }

  function recentUse(usage, sessionIndex) {
    const rows = [];
    if (usage && typeof usage === "object") rows.push(usage);
    if (sessionIndex && typeof sessionIndex === "object") rows.push(...Object.values(sessionIndex));
    let picked = null;
    let pickedAt = 0;
    rows.forEach((row) => {
      if (!row || typeof row !== "object") return;
      const at = Math.max(
        Math.round(Number(row.endedAt) || 0),
        Math.round(Number(row.startedAt) || 0),
        Math.round(Number(row.updatedAt) || 0),
      );
      if (!at || at < pickedAt) return;
      picked = row;
      pickedAt = at;
    });
    if (!picked) return "최근 사용 없음";
    const parts = [stamp(pickedAt)];
    if (Number(picked.audioSeconds) > 0) parts.push(LI.cost.formatClock(picked.audioSeconds));
    if (Number(picked.churchKrw)) parts.push(LI.cost.formatKrw(picked.churchKrw));
    return parts.join(" · ");
  }

  async function openOperator() {
    signInCard.hidden = true;
    desk.hidden = true;
    operator.hidden = false;
    document.getElementById("costHead").hidden = true;
    document.getElementById("opsBar").hidden = true;
    const period = await dbGet("billing/testPeriod");
    document.getElementById("testPeriod").checked = period === true;
    const index = await dbGet("churchIndex");
    const entries = index && typeof index === "object" ? Object.entries(index) : [];
    operatorAccounts = [];
    for (const [id, row] of entries) {
      if (!LI.catalog.isChurchId(id) || !row || typeof row !== "object") continue;
      const [billing, usage, sessionIndex] = await Promise.all([
        dbGet(`churches/${id}/billing`),
        dbGet(`churches/${id}/live/usage`),
        dbGet(`churches/${id}/sessionIndex`),
      ]);
      const balanceKrw = Math.round(Number(billing && billing.balance) || 0);
      const prepaid = LI.cost.normalizePrepaid(billing && billing.prepaid);
      const remainingSeconds = prepaid ? prepaid.remainingSeconds : 0;
      operatorAccounts.push({
        id,
        name: row.name && String(row.name).trim() ? String(row.name).trim() : id,
        balanceLabel: LI.cost.formatKrw(balanceKrw),
        timeLabel: remainingSeconds > 0 ? LI.cost.prepaidLabel(remainingSeconds) : "남은 시간 없음",
        recentLabel: recentUse(usage, sessionIndex),
        picked: false,
      });
    }
    operatorAccounts.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    const box = document.getElementById("operatorRows");
    box.innerHTML = "";
    operatorAccounts.forEach((account) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ghost";
      button.textContent = `${account.name} · 남은 잔액 ${account.balanceLabel} · ${account.timeLabel} · ${account.recentLabel}`;
      button.addEventListener("click", () => {
        operatorAccounts.forEach((item) => { item.picked = item.id === account.id; });
        box.querySelectorAll("button").forEach((item) => { item.className = "ghost"; });
        button.className = "";
      });
      box.append(button);
    });
  }

  async function enter() {
    if (isOperatorEmail(session.email)) {
      const adminUid = await dbGet("admin/uid");
      if (session.localId !== adminUid) throw new Error("이 계정은 운영 화면을 열 수 없습니다.");
      await openOperator();
      return;
    }
    await requireChurch();
    await refreshPreachers().catch(() => {});
    await loadChurchGlossary().catch(() => {});
    openDesk(session.email);
  }

  async function signOut() {
    if (stopWatch) stopWatch();
    stopWatch = null;
    if (stopAudience) stopAudience();
    stopAudience = null;
    idToken = "";
    tokenExpiresAt = 0;
    churchId = "";
    placeName = "";
    startArmed = false;
    startPaintKey = "";
    statusShellKey = "";
    writeSession(null);
    desk.hidden = true;
    operator.hidden = true;
    signInCard.hidden = false;
    document.getElementById("costHead").hidden = true;
    document.getElementById("opsBar").hidden = true;
    document.getElementById("placeLine").textContent = "계정";
    document.getElementById("accountLine").textContent = "";
    const audienceLine = document.getElementById("audienceCountLine");
    if (audienceLine) audienceLine.textContent = "웹 청중: 집계 중…";
  }

  document.getElementById("signIn").addEventListener("click", async () => {
    say("");
    const email = document.getElementById("email").value;
    const password = document.getElementById("password").value;
    if (!LI.catalog.validAdminEmail(email) || !LI.catalog.validAdminPassword(password)) {
      say("이메일과 비밀번호를 확인해 주세요. 비밀번호는 6자 이상입니다.");
      return;
    }
    try {
      await signInPassword(String(email).trim(), password);
      await enter();
    } catch (err) {
      await signOut();
      say(personText(err));
    }
  });

  document.getElementById("signOut").addEventListener("click", () => signOut().catch(() => {}));
  document.getElementById("operatorSignOut").addEventListener("click", () => signOut().catch(() => {}));

  function speechPatch() {
    const speech = syncSpeechHidden();
    return {
      sensitivity: choiceValue(document.getElementById("sensitivity"), "data-sense", "normal"),
      speech: {
        traits: speech.traits,
        fixes: speech.fixes,
        terms: speech.terms,
      },
    };
  }

  function captionSourcePatch() {
    const mode = choiceValue(document.getElementById("captionSourceMode"), "data-caption-source", "hybrid_pp_priority")
      || "hybrid_pp_priority";
    const strip = document.getElementById("ppStripLabels");
    return {
      captionSourceMode: mode,
      ppStripLabels: !(strip && strip.checked === false),
    };
  }

  function bindSpeechEditors() {
    const ui = LI.speechStyleUi;
    if (!ui || typeof ui.mount !== "function") return;
    const onChange = () => {
      speechDirty = true;
      syncSpeechHidden();
      sendPatch(speechPatch());
    };
    speechEditors.traits = ui.mount(document.getElementById("traitsList"), {
      fromLabel: "특이점 말투",
      toLabel: "변환 말투",
      onChange,
    });
    speechEditors.fixes = ui.mount(document.getElementById("fixesList"), {
      fromLabel: "잘못 들은 말",
      toLabel: "바른 말",
      onChange,
    });
    speechEditors.terms = ui.mount(document.getElementById("termsList"), {
      fromLabel: "원 용어",
      toLabel: "통일 표기",
      onChange,
    });
  }

  async function sendPatch(patch) {
    try {
      await command(patch);
    } catch (err) {
      notice.textContent = personText(err);
    }
  }

  document.getElementById("start").addEventListener("click", async () => {
    const gaps = latest && Array.isArray(latest.gaps) ? latest.gaps : [];
    if (!startArmed) {
      startArmed = true;
      paintStartButton(false, gaps);
      return;
    }
    // confirmStart: 같은 단추를 한 번 더 누르면 3초를 센 뒤 시작합니다. 그 사이 「취소」로 멈출 수 있습니다.
    if (startCountTimer) return;
    beginStartCountdown(gaps);
  });

  function stopStartCountdown() {
    if (startCountTimer) clearInterval(startCountTimer);
    startCountTimer = null;
    startCountLeft = 0;
  }

  function beginStartCountdown(gaps) {
    startCountLeft = 3;
    notice.textContent = `${startCountLeft}초 뒤 시작합니다. 멈추려면 「취소」를 누르세요.`;
    startCountTimer = setInterval(() => {
      startCountLeft -= 1;
      if (startCountLeft > 0) {
        notice.textContent = `${startCountLeft}초 뒤 시작합니다. 멈추려면 「취소」를 누르세요.`;
        return;
      }
      stopStartCountdown();
      sendStart(gaps);
    }, 1000);
  }

  // 준비 갭이 남아 있어도 room/desired 시작 명령은 보냅니다. 갭 안내는 화면에 그대로 둡니다.
  async function sendStart(gaps) {
    try {
      await command({
        running: true,
        spoken,
        targets: [...chosen],
        sessionKind: choiceValue(document.getElementById("sessionKind"), "data-kind", ""),
        preacherName: document.getElementById("preacherName").value,
        ...speechPatch(),
        ...captionSourcePatch(),
      });
      notice.textContent = gaps.length
        ? `시작 명령을 보냈습니다. 방송실 준비: ${gaps.join(", ")}`
        : "시작 명령을 보냈습니다. 방송실이 받으면 방송 중으로 바뀝니다.";
    } catch (err) {
      notice.textContent = personText(err);
    }
  }

  document.getElementById("stop").addEventListener("click", async () => {
    if (startArmed && !isBroadcastLive(latest)) {
      stopStartCountdown();
      startArmed = false;
      paintStartButton(false, latest && Array.isArray(latest.gaps) ? latest.gaps : []);
      return;
    }
    try {
      await command({ running: false });
    } catch (err) {
      notice.textContent = personText(err);
    }
  });

  document.getElementById("showName").addEventListener("change", (event) => {
    sendPatch({ showName: event.target.checked });
  });

  document.getElementById("layout").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-layout]");
    if (!btn) return;
    markChoice(document.getElementById("layout"), "data-layout", btn.getAttribute("data-layout") || "bottom");
  });

  document.getElementById("align").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-align]");
    if (!btn) return;
    markChoice(document.getElementById("align"), "data-align", btn.getAttribute("data-align") || "center");
  });

  document.getElementById("saveStyle").addEventListener("click", async () => {
    const msg = document.getElementById("styleMsg");
    try {
      await ensureToken();
      const existing = (await dbGet(`churches/${churchId}/live/settings`)) || {};
      const next = LI.catalog.applyStyleToSettings(existing, readStyleForm());
      await dbPut(`churches/${churchId}/live/settings`, next);
      styleState = LI.catalog.styleFromSettings(next);
      fontKey = "";
      fillStyleControls();
      paintFontRows();
      if (msg) msg.textContent = "자막 위치와 나라별 글자를 저장했습니다.";
    } catch (err) {
      if (msg) msg.textContent = personText(err);
    }
  });

  document.getElementById("sessionKind").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-kind]");
    if (!btn) return;
    const kind = btn.getAttribute("data-kind") || "";
    markChoice(document.getElementById("sessionKind"), "data-kind", kind);
    paintRoleLabel(kind);
    paintMaterialMode(kind);
    sendPatch({ sessionKind: kind });
  });

  document.getElementById("captionSourceMode").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-caption-source]");
    if (!btn) return;
    const mode = btn.getAttribute("data-caption-source") || "hybrid_pp_priority";
    markChoice(document.getElementById("captionSourceMode"), "data-caption-source", mode);
    sendPatch(captionSourcePatch());
  });

  document.getElementById("ppStripLabels").addEventListener("change", () => {
    sendPatch(captionSourcePatch());
  });

  document.getElementById("preacherName").addEventListener("change", (event) => {
    sendPatch({ preacherName: event.target.value });
  });

  document.getElementById("sensitivity").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-sense]");
    if (!btn) return;
    markChoice(document.getElementById("sensitivity"), "data-sense", btn.getAttribute("data-sense") || "normal");
    sendPatch(speechPatch());
  });

  document.getElementById("loadPreacherProfile").addEventListener("click", async () => {
    try {
      await ensureToken();
      await refreshPreachers();
      const name = document.getElementById("preacherName").value.trim();
      const matched = matchPreacherByName(name);
      if (!matched) {
        activePreacherId = "";
        profileMsg(name ? `"${name}" 이름으로 저장된 사람이 없습니다.` : "먼저 이름을 입력하세요.");
        return;
      }
      activePreacherId = matched.id;
      speechDirty = true;
      setSpeechValues({
        traits: matched.traits,
        fixes: matched.corrections,
        terms: matched.terms,
      });
      markChoice(document.getElementById("sensitivity"), "data-sense", matched.sensitivity || "normal");
      await sendPatch(speechPatch());
      profileMsg(`${matched.name} 말투·감도를 불러왔습니다. 한 틀에서 고친 뒤 저장하세요.`);
    } catch (err) {
      profileMsg(personText(err));
    }
  });

  document.getElementById("savePreacherProfile").addEventListener("click", async () => {
    try {
      await ensureToken();
      const name = document.getElementById("preacherName").value.trim();
      if (!name) {
        profileMsg("저장할 이름을 입력하세요.");
        return;
      }
      await refreshPreachers();
      const speech = syncSpeechHidden();
      const sensitivity = choiceValue(document.getElementById("sensitivity"), "data-sense", "normal");
      const matched = matchPreacherByName(name);
      const id = (activePreacherId && LI.catalog.isPreacherId(activePreacherId))
        ? activePreacherId
        : (matched && matched.id) || LI.catalog.makePreacherId(name);
      const existing = preacherCache.find((row) => row.id === id) || matched || null;
      const next = {
        name,
        traits: speech.traits,
        corrections: speech.fixes,
        terms: speech.terms,
        sensitivity,
        pausePoints: existing ? existing.pausePoints : "",
        accuracy: existing ? existing.accuracy : "",
        naturalness: existing ? existing.naturalness : "",
        sermonCount: existing ? existing.sermonCount : 0,
        createdAt: existing && existing.createdAt ? existing.createdAt : Date.now(),
        updatedAt: Date.now(),
      };
      await dbPut(`churches/${churchId}/preachers/${id}`, next);
      activePreacherId = id;
      speechDirty = false;
      await refreshPreachers();
      await sendPatch(speechPatch());
      profileMsg(`${name} 말투·감도를 이 계정에 저장했습니다.`);
    } catch (err) {
      profileMsg(personText(err));
    }
  });

  bindSpeechTabs();
  bindSpeechEditors();
  paintRoleLabel("");
  paintMaterialMode("");
  paintPhoneCount(0);

  document.getElementById("saveChurchGlossary").addEventListener("click", async () => {
    try {
      await ensureToken();
      if (!churchId) throw new Error("계정을 먼저 열어 주세요.");
      const box = document.getElementById("churchGlossary");
      const text = String(box && box.value || "").trim();
      if (!text) {
        glossaryMsg("용어집이 비어 있습니다. 한 줄 이상 적어 주세요.");
        return;
      }
      if (text.length > 12000) {
        glossaryMsg("용어집이 너무 깁니다. 12,000자 이하로 줄여 주세요.");
        return;
      }
      await dbPut(`churches/${churchId}/glossary`, text);
      glossaryMsg("계정 용어집을 저장했습니다. 다음 방송 교정에 반영됩니다.");
    } catch (err) {
      glossaryMsg(personText(err));
    }
  });

  document.getElementById("resetChurchGlossary").addEventListener("click", async () => {
    try {
      await ensureToken();
      if (!churchId) throw new Error("계정을 먼저 열어 주세요.");
      const text = LI.catalog.defaultGlossary(placeName || "");
      const box = document.getElementById("churchGlossary");
      if (box) box.value = text;
      await dbPut(`churches/${churchId}/glossary`, text);
      glossaryMsg("기본 예배 용어집으로 되돌렸습니다.");
    } catch (err) {
      glossaryMsg(personText(err));
    }
  });

  document.querySelectorAll("#materialSlots input[type='file'][data-material]").forEach((input) => {
    input.addEventListener("change", async (event) => {
      const file = event.target.files && event.target.files[0];
      const materialName = event.target.getAttribute("data-material") || "기초자료";
      event.target.value = "";
      if (!file) return;
      try {
        await uploadMaterialFile(file, materialName);
      } catch (err) {
        const msg = document.getElementById("bulletinMsg");
        if (msg) msg.textContent = personText(err);
      }
    });
  });

  document.getElementById("pickBulletin").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      await uploadMaterialFile(file, "진행자료");
    } catch (err) {
      const msg = document.getElementById("bulletinMsg");
      if (msg) msg.textContent = personText(err);
    }
  });

  document.getElementById("testPeriod").addEventListener("change", async (event) => {
    const box = document.getElementById("testPeriodMsg");
    try {
      await ensureToken();
      await dbPut("billing/testPeriod", event.target.checked === true);
      box.textContent = event.target.checked ? "테스트 기간에는 충전금이 줄지 않습니다." : "테스트 기간을 껐습니다.";
    } catch (err) {
      box.textContent = personText(err);
    }
  });

  document.getElementById("operatorCredit").addEventListener("click", async () => {
    const msg = document.getElementById("operatorMsg");
    const picked = operatorAccounts.find((account) => account.picked);
    if (!picked) {
      msg.textContent = "계정을 골라 주세요.";
      return;
    }
    const amount = Math.round(Number(String(document.getElementById("operatorAmount").value).replace(/[^0-9]/g, "")) || 0);
    if (amount <= 0) {
      msg.textContent = "충전할 금액을 적으세요";
      return;
    }
    try {
      await ensureToken();
      const billing = (await dbGet(`churches/${picked.id}/billing`)) || {};
      const credit = LI.cost.applyCredit({
        balance: billing.balance,
        amount,
        churchId: picked.id,
        who: session.localId || "",
        note: "선불 잔액",
        at: Date.now(),
        type: "manual",
      });
      if (!credit.ok) throw new Error("선불 잔액을 더하지 못했습니다.");
      const row = { ...credit.entry };
      delete row.id;
      await dbPatch(`churches/${picked.id}/billing`, {
        balance: credit.balance,
        lastEntryId: credit.entry.id,
        [`ledger/${credit.entry.id}`]: row,
      });
      msg.textContent = "선불 잔액을 더했습니다.";
      await openOperator();
    } catch (err) {
      msg.textContent = personText(err);
    }
  });

  session = readSession();
  if (session && session.refreshToken) {
    ensureToken().then(() => enter()).catch(async (err) => {
      await signOut();
      say(personText(err));
    });
  }
})();
