/**
 * 모바일 자막 화면 공통 도우미.
 * - 화면 꺼짐 막기(Wake Lock): 기본으로 켜고, 화면이 다시 보이면 다시 잡습니다.
 * - 연결 상태: Firebase .info/connected 와 기기 온라인 여부를 함께 봅니다.
 *   끊기면 새로고침 없이 맨 위에 「연결 복구 중...」을 띄우고, 다시 연결되면 숨깁니다.
 */
window.LI = window.LI || {};

LI.mobileShell = (() => {
  const FIRST_CONNECT_GRACE_MS = 5000;

  function holdWakeLock() {
    let sentinel = null;
    let stopped = false;
    async function lock() {
      if (stopped || !navigator.wakeLock || document.visibilityState !== "visible") return;
      if (sentinel && !sentinel.released) return;
      try {
        sentinel = await navigator.wakeLock.request("screen");
      } catch (_) { /* 배터리 절약 모드 등으로 거절되면 다음 탭·화면 복귀 때 다시 잡습니다 */ }
    }
    const onVisible = () => { if (document.visibilityState === "visible") lock(); };
    document.addEventListener("visibilitychange", onVisible);
    // 아이폰 Safari 는 사용자 탭 안에서만 잡히는 경우가 있어, 첫 탭에서도 한 번 더 잡습니다.
    document.addEventListener("pointerdown", lock, { passive: true });
    lock();
    return {
      lock,
      release() {
        stopped = true;
        document.removeEventListener("visibilitychange", onVisible);
        document.removeEventListener("pointerdown", lock);
        if (sentinel) sentinel.release().catch(() => {});
        sentinel = null;
      },
    };
  }

  /** 맨 위 띠. 이유가 하나라도 남아 있으면 보입니다. */
  function createBanner(el) {
    const reasons = new Set();
    function paint() {
      el.hidden = reasons.size === 0;
      document.body.classList.toggle("is-recovering", reasons.size > 0);
    }
    paint();
    return {
      set(reason, on) {
        if (on) reasons.add(reason);
        else reasons.delete(reason);
        paint();
      },
    };
  }

  /**
   * Firebase 연결을 지켜봅니다. onChange(connected) 를 부릅니다.
   * SDK 가 스스로 다시 연결하지만, 기기가 다시 온라인이 되거나 화면이 다시 보이면 바로 다시 붙도록 깨웁니다.
   */
  function watchFirebase(onChange) {
    if (typeof firebase === "undefined" || !firebase.apps || !firebase.apps.length) return () => {};
    const database = firebase.database();
    const node = database.ref(".info/connected");
    let everConnected = false;
    let graceTimer = setTimeout(() => {
      graceTimer = null;
      if (!everConnected) onChange(false);
    }, FIRST_CONNECT_GRACE_MS);
    const handler = (snap) => {
      const on = snap.val() === true;
      if (on) everConnected = true;
      if (!on && !everConnected) return;
      onChange(on);
    };
    node.on("value", handler);
    const wake = () => {
      try { database.goOnline(); } catch (_) { /* 다음 재연결 주기에 다시 붙습니다 */ }
    };
    const onOffline = () => onChange(false);
    const onVisible = () => { if (document.visibilityState === "visible") wake(); };
    window.addEventListener("online", wake);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (graceTimer) clearTimeout(graceTimer);
      node.off("value", handler);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }

  function readPref(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value == null ? fallback : value;
    } catch (_) { return fallback; }
  }

  function writePref(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (_) { /* 저장이 막혀도 이번 화면은 그대로 씁니다 */ }
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** 바닥 근처면 새 문장에 맞춰 내리고, 위로 올려 보고 있으면 [↓ 최신] 단추를 보입니다. */
  function followLatest(scroller, button) {
    let pinned = true;
    const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    scroller.addEventListener("scroll", () => {
      pinned = nearBottom();
      if (pinned) button.hidden = true;
    }, { passive: true });
    button.addEventListener("click", () => {
      pinned = true;
      button.hidden = true;
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    });
    return {
      afterRender() {
        if (pinned) {
          scroller.scrollTop = scroller.scrollHeight;
          button.hidden = true;
        } else {
          button.hidden = false;
        }
      },
    };
  }

  return { holdWakeLock, createBanner, watchFirebase, readPref, writePref, escapeHtml, followLatest };
})();
