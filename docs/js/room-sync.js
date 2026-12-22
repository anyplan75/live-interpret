/**
 * 방송실과 웹 통역 설정이 같은 계정 기록을 주고받습니다.
 * 브라우저와 Node 둘 다 이 파일을 부릅니다.
 * 비밀번호와 자막 글은 넣지 않습니다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.LI = root.LI || {};
  root.LI.roomSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const PHONE_KEY = /^p:[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
  // 마이크 칸은 선택한 장치의 실제 채널 수까지 씁니다. 64채널 오디오 인터페이스까지 허용합니다.
  const MAX_MIC_CHANNELS = 64;
  // 휴대폰 입력(말하는 쪽) 최대 8대. 웹 자막 청중 한도(MAX_WEB_AUDIENCE)와 다릅니다.
  const MAX_PHONE_INPUTS = 8;
  const MAX_INPUTS = MAX_MIC_CHANNELS + MAX_PHONE_INPUTS;
  const MIC_KEY = /^c:(\d+)$/;
  const LANG = /^[a-z]{2,3}(?:-[A-Za-z]{2})?$/;

  function cleanName(value) {
    return String(value || "").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  }

  function cleanLang(value, fallback) {
    const code = String(value || "");
    return LANG.test(code) ? code : fallback;
  }

  // 공개 모드와 desired 모드는 강연·예배·회의를 쓰고, 옛 값도 받아들입니다.
  const PUBLIC_KINDS = ["강연", "예배", "회의", "강의", "연설", "행사"];
  const DESIRED_KINDS = ["강연", "예배", "회의", "설교", "강의", "연설", "행사"];
  const GAPS = ["저장 폴더", "강연자", "모드", "번역할 언어", "입력 장치"];

  function cleanSensitivity(value) {
    return value === "high" || value === "low" ? value : "normal";
  }

  function cleanKind(value) {
    const kind = String(value || "");
    return PUBLIC_KINDS.includes(kind) ? kind : "";
  }

  function cleanDesiredKind(value) {
    const kind = String(value || "");
    return DESIRED_KINDS.includes(kind) ? kind : "";
  }

  function cleanCount(value) {
    const count = Math.round(Number(value));
    if (!Number.isFinite(count) || count < 0) return 0;
    return Math.min(MAX_PHONE_INPUTS, count);
  }

  function cleanNote(value, max) {
    return String(value || "").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  }

  function cleanSpeech(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      traits: cleanNote(src.traits, 400),
      fixes: cleanNote(src.fixes, 800),
      terms: cleanNote(src.terms, 800),
    };
  }

  // 자막 입력 우선: 슬라이드(PP)와 마이크(STT). hybrid_auto 는 hybrid_pp_priority 와 같습니다.
  const CAPTION_SOURCE_MODES = ["hybrid_pp_priority", "pp_priority", "mic_priority"];

  function cleanCaptionSourceMode(value) {
    const raw = String(value || "").trim();
    if (raw === "hybrid_auto") return "hybrid_pp_priority";
    return CAPTION_SOURCE_MODES.includes(raw) ? raw : "hybrid_pp_priority";
  }

  function cleanSec(value, fallback, min, max) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function cleanSheet(raw) {
    if (!raw || typeof raw !== "object") return null;
    const image = String(raw.image || "");
    if (!/^[A-Za-z0-9+/]+=*$/.test(image) || image.length < 80 || image.length > 160000) return null;
    return { name: cleanName(raw.name) || "진행자료", image };
  }

  function cleanBoard(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const heard = [];
    (Array.isArray(src.heard) ? src.heard : []).slice(-8).forEach((item) => {
      const body = cleanNote(item && item.body, 280);
      if (!body) return;
      const fixes = [];
      (Array.isArray(item && item.fixes) ? item.fixes : []).slice(-3).forEach((fix) => {
        const row = cleanNote(fix, 280);
        if (row) fixes.push(row);
      });
      heard.push({
        id: cleanNote(item && item.id, 24) || String(heard.length + 1),
        body,
        fixes,
      });
    });
    const cards = [];
    (Array.isArray(src.cards) ? src.cards : []).slice(-8).forEach((item) => {
      const lang = cleanLang(item && item.lang, "");
      const body = cleanNote(item && item.body, 280);
      if (!lang || !body) return;
      cards.push({ lang, body });
    });
    return { live: cleanNote(src.live, 280), heard, cards };
  }

  function cleanLogs(raw) {
    const logs = [];
    (Array.isArray(raw) ? raw : []).slice(-12).forEach((item) => {
      const body = cleanNote(item && item.body, 180);
      if (!body) return;
      logs.push({ level: item && item.level === "error" ? "error" : "info", body });
    });
    return logs;
  }

  function cleanGaps(raw) {
    const gaps = [];
    (Array.isArray(raw) ? raw : []).forEach((item) => {
      const gap = String(item || "");
      if (GAPS.includes(gap) && !gaps.includes(gap)) gaps.push(gap);
    });
    return gaps;
  }

  function isMicKey(key) {
    const match = MIC_KEY.exec(String(key || ""));
    if (!match) return false;
    const index = Number(match[1]);
    return Number.isInteger(index) && index >= 0 && index < MAX_MIC_CHANNELS;
  }

  function cleanInput(item) {
    const key = String(item && item.key || "");
    if (!PHONE_KEY.test(key) && !isMicKey(key)) return null;
    const row = {
      key,
      live: !(item && item.live === false),
      name: cleanName(item && item.name),
      showName: !(item && item.showName === false),
    };
    // 말하는 언어는 보낸 칸에만 넣습니다. 없으면 방송실에 있는 값을 덮지 않습니다.
    if (item && Object.prototype.hasOwnProperty.call(item, "spoken")) {
      row.spoken = cleanLang(item.spoken, "ko");
    }
    // 스테레오 두 채널 합치기도 보낸 마이크 칸에만 넣습니다.
    if (isMicKey(key) && item && Object.prototype.hasOwnProperty.call(item, "mix")) row.mix = item.mix === true;
    return row;
  }

  function cleanDesired(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const spoken = cleanLang(src.spoken, "ko");
    const targets = [];
    (Array.isArray(src.targets) ? src.targets : []).forEach((code) => {
      const lang = cleanLang(code, "");
      if (!lang || lang === spoken || targets.includes(lang) || targets.length >= 12) return;
      targets.push(lang);
    });
    const inputs = [];
    (Array.isArray(src.inputs) ? src.inputs : []).slice(0, MAX_INPUTS).forEach((item) => {
      const row = cleanInput(item);
      if (row && !inputs.some((kept) => kept.key === row.key)) inputs.push(row);
    });
    const next = {
      rev: Math.max(0, Math.round(Number(src.rev) || 0)),
      running: src.running === true,
      spoken,
      targets,
      showName: src.showName !== false,
      inputs,
    };
    if (Object.prototype.hasOwnProperty.call(src, "sensitivity")) next.sensitivity = cleanSensitivity(src.sensitivity);
    if (Object.prototype.hasOwnProperty.call(src, "sessionKind")) next.sessionKind = cleanDesiredKind(src.sessionKind);
    if (Object.prototype.hasOwnProperty.call(src, "phoneCount")) next.phoneCount = cleanCount(src.phoneCount);
    if (Object.prototype.hasOwnProperty.call(src, "preacherName")) next.preacherName = cleanName(src.preacherName);
    if (Object.prototype.hasOwnProperty.call(src, "speech")) next.speech = cleanSpeech(src.speech);
    if (Object.prototype.hasOwnProperty.call(src, "captionSourceMode")) {
      next.captionSourceMode = cleanCaptionSourceMode(src.captionSourceMode);
    }
    if (Object.prototype.hasOwnProperty.call(src, "ppHoldSec")) {
      next.ppHoldSec = cleanSec(src.ppHoldSec, 4, 1, 30);
    }
    if (Object.prototype.hasOwnProperty.call(src, "ppHybridGraceSec")) {
      next.ppHybridGraceSec = cleanSec(src.ppHybridGraceSec, 5, 1, 60);
    }
    if (Object.prototype.hasOwnProperty.call(src, "ppStripLabels")) {
      next.ppStripLabels = src.ppStripLabels !== false;
    }
    const sheet = cleanSheet(src.sheet);
    if (sheet) next.sheet = sheet;
    return next;
  }

  function actionsFor(appliedRev, desired) {
    const next = cleanDesired(desired);
    const previous = Math.max(0, Math.round(Number(appliedRev) || 0));
    if (!next.rev || next.rev === previous) return { rev: previous, actions: [] };
    // 시작 전에 꼭 맞는 설정만 먼저 두고, running 다음에 휴대폰/진행자료/입력을 둡니다.
    // 휴대폰 QR 실패 등이 방송 시작을 가로채지 않게 하려는 순서입니다.
    const actions = [
      { type: "showName", on: next.showName },
      { type: "languages", spoken: next.spoken, targets: next.targets.slice() },
    ];
    if (Object.prototype.hasOwnProperty.call(next, "sessionKind")) {
      actions.push({ type: "kind", sessionKind: next.sessionKind });
    }
    if (Object.prototype.hasOwnProperty.call(next, "sensitivity") && !next.speech) {
      actions.push({ type: "sensitivity", sensitivity: next.sensitivity });
    }
    if (Object.prototype.hasOwnProperty.call(next, "preacherName")) {
      actions.push({ type: "preacher", name: next.preacherName });
    }
    if (next.speech) {
      actions.push({
        type: "speech",
        traits: next.speech.traits,
        fixes: next.speech.fixes,
        terms: next.speech.terms,
        sensitivity: next.sensitivity || next.speech.sensitivity || "normal",
      });
    }
    if (
      Object.prototype.hasOwnProperty.call(next, "captionSourceMode")
      || Object.prototype.hasOwnProperty.call(next, "ppHoldSec")
      || Object.prototype.hasOwnProperty.call(next, "ppHybridGraceSec")
      || Object.prototype.hasOwnProperty.call(next, "ppStripLabels")
    ) {
      const caption = { type: "captionSource" };
      if (Object.prototype.hasOwnProperty.call(next, "captionSourceMode")) {
        caption.captionSourceMode = next.captionSourceMode;
      }
      if (Object.prototype.hasOwnProperty.call(next, "ppHoldSec")) caption.ppHoldSec = next.ppHoldSec;
      if (Object.prototype.hasOwnProperty.call(next, "ppHybridGraceSec")) {
        caption.ppHybridGraceSec = next.ppHybridGraceSec;
      }
      if (Object.prototype.hasOwnProperty.call(next, "ppStripLabels")) {
        caption.ppStripLabels = next.ppStripLabels;
      }
      actions.push(caption);
    }
    const running = {
      type: "running",
      on: next.running,
      spoken: next.spoken,
      targets: next.targets.slice(),
    };
    if (Object.prototype.hasOwnProperty.call(next, "sessionKind")) running.sessionKind = next.sessionKind;
    if (Object.prototype.hasOwnProperty.call(next, "sensitivity")) running.sensitivity = next.sensitivity;
    if (Object.prototype.hasOwnProperty.call(next, "preacherName")) running.preacherName = next.preacherName;
    actions.push(running);
    if (Object.prototype.hasOwnProperty.call(next, "phoneCount")) {
      actions.push({ type: "phones", phoneCount: next.phoneCount });
    }
    if (next.sheet) actions.push({ type: "sheet", name: next.sheet.name, image: next.sheet.image });
    next.inputs.forEach((input) => actions.push({ type: "input", ...input }));
    return { rev: next.rev, actions };
  }

  function withRev(current, patch) {
    const base = cleanDesired(current);
    const extra = patch && typeof patch === "object" ? patch : {};
    const merged = {
      ...base,
      ...extra,
      inputs: Object.prototype.hasOwnProperty.call(extra, "inputs") ? extra.inputs : base.inputs,
      rev: base.rev + 1,
    };
    if (Object.prototype.hasOwnProperty.call(extra, "speech")) merged.speech = extra.speech;
    else if (!Object.prototype.hasOwnProperty.call(base, "speech")) delete merged.speech;
    if (!Object.prototype.hasOwnProperty.call(extra, "sheet")) delete merged.sheet;
    return cleanDesired(merged);
  }

  function roundLevel(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return 0;
    return Math.round(Math.min(1, number) * 100) / 100;
  }

  function cleanStatusInput(item) {
    const row = cleanInput(item);
    if (!row) return null;
    const kind = item && item.kind === "phone" ? "phone" : "mic";
    const code = kind === "phone" ? row.key.slice(2) : "";
    const joinUrl = typeof (item && item.joinUrl) === "string" && /^https:\/\/[^\s]+$/.test(item.joinUrl)
      ? item.joinUrl.slice(0, 300)
      : "";
    return {
      ...row,
      kind,
      title: cleanName(item && item.title) || (kind === "phone" ? "휴대폰" : "마이크"),
      level: roundLevel(item && item.level),
      connected: !!(item && item.connected),
      joining: !!(item && item.joining) && !(item && item.connected),
      code,
      joinUrl,
      canMix: kind === "mic" && !!(item && item.canMix),
    };
  }

  function publicStatus(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const spoken = cleanLang(src.spoken, "ko");
    const targets = [];
    (Array.isArray(src.targets) ? src.targets : []).forEach((code) => {
      const lang = cleanLang(code, "");
      if (lang && lang !== spoken && !targets.includes(lang) && targets.length < 12) targets.push(lang);
    });
    const inputs = [];
    (Array.isArray(src.inputs) ? src.inputs : []).slice(0, MAX_INPUTS).forEach((item) => {
      const row = cleanStatusInput(item);
      if (row) inputs.push(row);
    });
    return {
      updatedAt: Math.max(0, Math.round(Number(src.updatedAt) || 0)),
      online: src.online !== false,
      running: src.running === true,
      paused: src.running === true && src.paused === true,
      balanceLabel: cleanName(src.balanceLabel) || "0원",
      remainingLabel: cleanName(src.remainingLabel) || "남은 시간 없음",
      sessionLabel: cleanName(src.sessionLabel) || "이번 0원",
      notice: cleanName(src.notice),
      showName: src.showName !== false,
      spoken,
      targets,
      inputs,
      phaseLabel: src.running === true ? (src.paused === true ? "일시정지" : "방송 중") : "대기",
      folderReady: src.folderReady === true,
      folderLabel: cleanName(src.folderLabel),
      deviceReady: src.deviceReady === true,
      gaps: cleanGaps(src.gaps),
      sensitivity: cleanSensitivity(src.sensitivity),
      sessionKind: cleanKind(src.sessionKind),
      phoneCount: cleanCount(src.phoneCount),
      preacherName: cleanName(src.preacherName),
      speech: cleanSpeech(src.speech),
      captionSourceMode: Object.prototype.hasOwnProperty.call(src, "captionSourceMode")
        ? cleanCaptionSourceMode(src.captionSourceMode)
        : "",
      ppHoldSec: Object.prototype.hasOwnProperty.call(src, "ppHoldSec")
        ? cleanSec(src.ppHoldSec, 4, 1, 30)
        : 0,
      ppHybridGraceSec: Object.prototype.hasOwnProperty.call(src, "ppHybridGraceSec")
        ? cleanSec(src.ppHybridGraceSec, 5, 1, 60)
        : 0,
      ppStripLabels: src.ppStripLabels !== false,
      ppBridge: src.ppBridge === true,
      bulletinLabel: cleanNote(src.bulletinLabel, 120),
      // 대기(종료)일 때는 이전 방송의 듣는 말·교정·번역을 모니터에 남기지 않습니다.
      board: src.running === true ? cleanBoard(src.board) : { live: "", heard: [], cards: [] },
      logs: cleanLogs(src.logs),
    };
  }

  function setAt(root, path, data, merge) {
    const parts = String(path || "/").split("/").filter(Boolean);
    if (!parts.length) {
      if (merge && root && data && typeof root === "object" && typeof data === "object" && !Array.isArray(root) && !Array.isArray(data)) {
        return { ...root, ...data };
      }
      return data;
    }
    const clone = Array.isArray(root) ? root.slice() : { ...(root && typeof root === "object" ? root : {}) };
    let cursor = clone;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const key = parts[i];
      const prev = cursor[key];
      const next = prev && typeof prev === "object" ? (Array.isArray(prev) ? prev.slice() : { ...prev }) : {};
      cursor[key] = next;
      cursor = next;
    }
    const last = parts[parts.length - 1];
    const prev = cursor[last];
    if (merge && prev && data && typeof prev === "object" && typeof data === "object" && !Array.isArray(prev) && !Array.isArray(data)) {
      cursor[last] = { ...prev, ...data };
    } else cursor[last] = data;
    return clone;
  }

  function applyStreamEvent(current, eventName, payload) {
    const body = typeof payload === "string" ? JSON.parse(payload) : payload;
    if (!body || typeof body !== "object") return current;
    const merge = eventName === "patch";
    return setAt(current, body.path || "/", body.data, merge);
  }

  return {
    cleanDesired,
    actionsFor,
    withRev,
    publicStatus,
    applyStreamEvent,
  };
});
