/**
 * 웹 자막 청중 출석.
 * 휴대폰 입력(말하는 쪽, 최대 8대)과 분리합니다. 웹 청중은 요금에 넣지 않습니다.
 */
window.LI = window.LI || {};

LI.audience = (() => {
  const MAX_WEB_AUDIENCE = 3000;
  const MAX_PHONE_INPUTS = 8;
  const STALE_MS = 90000;
  const HEARTBEAT_MS = 20000;
  const ID_RE = /^[A-Za-z0-9_-]{12,40}$/;

  function makeViewerId() {
    const key = "live_interpret_viewer_id";
    try {
      const saved = localStorage.getItem(key);
      if (saved && ID_RE.test(saved)) return saved;
    } catch (_) { /* 저장소가 없어도 진행 */ }
    const rand = (typeof crypto !== "undefined" && crypto.getRandomValues)
      ? Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const id = `v_${rand}`.slice(0, 40);
    try { localStorage.setItem(key, id); } catch (_) { /* 저장 실패는 무시 */ }
    return id;
  }

  function cleanLang(code) {
    const value = String(code || "").trim();
    if (LI.catalog && LI.catalog.langByCode && LI.catalog.langByCode[value]) return value;
    return value.slice(0, 12) || "en";
  }

  function isFresh(row, now) {
    const at = Number(row && row.at) || 0;
    return at > 0 && (now - at) <= STALE_MS;
  }

  function countActive(raw, nowMs) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const rows = raw && typeof raw === "object" ? raw : {};
    let n = 0;
    Object.keys(rows).forEach((id) => {
      if (!ID_RE.test(id)) return;
      if (isFresh(rows[id], now)) n += 1;
    });
    return n;
  }

  function startPresence(opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const viewerId = makeViewerId();
    let lang = cleanLang(options.lang);
    let hear = options.hear === true;
    let timer = null;
    let stopped = false;
    let blocked = false;

    async function writeBeat() {
      if (stopped || !LI.db) return;
      const snapshot = await LI.db.get("audience");
      const others = countActive(snapshot);
      const selfFresh = snapshot && snapshot[viewerId] && isFresh(snapshot[viewerId], Date.now());
      if (!selfFresh && others >= MAX_WEB_AUDIENCE) {
        blocked = true;
        if (typeof options.onBlocked === "function") options.onBlocked(others);
        return;
      }
      blocked = false;
      await LI.db.set(`audience/${viewerId}`, {
        at: Date.now(),
        lang,
        hear: hear === true,
      });
      if (typeof options.onCount === "function") {
        const next = await LI.db.get("audience");
        options.onCount(countActive(next));
      }
    }

    function setLang(code) {
      lang = cleanLang(code);
    }

    function setHear(on) {
      hear = on === true;
    }

    async function stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      try {
        if (LI.db) await LI.db.set(`audience/${viewerId}`, null);
      } catch (_) { /* 떠날 때 지우기 실패는 무시 */ }
    }

    const ready = writeBeat().catch(() => {});
    timer = setInterval(() => {
      writeBeat().catch(() => {});
    }, HEARTBEAT_MS);

    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", () => { stop(); });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") writeBeat().catch(() => {});
      });
    }

    return {
      viewerId,
      setLang,
      setHear,
      stop,
      isBlocked: () => blocked,
      ready,
      max: MAX_WEB_AUDIENCE,
    };
  }

  return {
    MAX_WEB_AUDIENCE,
    MAX_PHONE_INPUTS,
    STALE_MS,
    HEARTBEAT_MS,
    makeViewerId,
    countActive,
    startPresence,
  };
})();
