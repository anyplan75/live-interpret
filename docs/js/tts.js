/**
 * 확정 번역 문장을 고른 언어로 읽어 주는 음성 모듈.
 *
 * 구조
 * - 읽기 엔진(Provider)과 순서 관리(큐)를 나눕니다. 지금 엔진은 브라우저 speechSynthesis 이고,
 *   나중에 OpenAI TTS 같은 서버 엔진으로 바꿀 때는 같은 모양의 Provider 만 새로 만들어 끼웁니다.
 * - Provider 모양: { id, supported, unlock(), speak({ text, lang, locale, rate }) → Promise, cancel() }
 *   speak 는 읽기가 끝나거나 실패하면 resolve 합니다(reject 하지 않습니다).
 *
 * 큐 규칙
 * - 읽는 중에 새 문장이 오면 뒤에 줄을 세웁니다. 기다리는 문장이 maxWaiting(기본 2)을 넘으면
 *   가장 오래된 것부터 버리고 최신 문장을 남깁니다.
 * - 언어를 바꾸거나 끄면 읽던 문장을 멈추고 줄을 비웁니다.
 * - pause() 는 읽던 문장을 멈추고 줄 맨 앞에 되돌려 두었다가 resume() 때 다시 읽습니다.
 *
 * 브라우저 스크립트와 Node require 둘 다 동작합니다.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.LI = root.LI || {};
  root.LI.tts = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  const LOCALES = {
    ko: "ko-KR", en: "en-US", ja: "ja-JP", "zh-CN": "zh-CN", "zh-TW": "zh-TW", zh: "zh-CN",
    vi: "vi-VN", th: "th-TH", id: "id-ID", ne: "ne-NP", tl: "fil-PH", es: "es-ES", fr: "fr-FR",
    de: "de-DE", pt: "pt-BR", ru: "ru-RU", mn: "mn-MN", my: "my-MM", km: "km-KH", uz: "uz-UZ",
    hi: "hi-IN", ar: "ar-SA", si: "si-LK", bn: "bn-BD", ur: "ur-PK", kk: "kk-KZ",
  };
  const RATES = [0.9, 1, 1.2];

  function localeFor(code) {
    const value = String(code || "").trim();
    const catalog = root.LI && root.LI.catalog;
    if (catalog && typeof catalog.speechLocale === "function" && catalog.langByCode && catalog.langByCode[value]) {
      return catalog.speechLocale(value);
    }
    if (LOCALES[value]) return LOCALES[value];
    if (/^[a-z]{2,3}-[A-Z]{2}$/.test(value)) return value;
    return LOCALES[value.split("-")[0]] || "en-US";
  }

  function cleanRate(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 1;
    return Math.min(1.5, Math.max(0.6, n));
  }

  /** 같은 언어 목소리 중 정확히 맞는 것 → 같은 지역 접두어 → 같은 언어 순서로 고릅니다. */
  function pickVoice(voices, locale) {
    const list = Array.isArray(voices) ? voices : [];
    if (!list.length) return null;
    const want = String(locale || "").toLowerCase().replace("_", "-");
    const prefix = want.split("-")[0];
    const lang = (v) => String((v && v.lang) || "").toLowerCase().replace("_", "-");
    const exact = list.filter((v) => lang(v) === want);
    const near = list.filter((v) => lang(v).startsWith(`${prefix}-`) || lang(v) === prefix);
    const best = (group) => group.find((v) => v.localService) || group.find((v) => v.default) || group[0] || null;
    return best(exact) || best(near);
  }

  /** 브라우저 기본 음성(speechSynthesis). 앱 설치 없이 기기 목소리로 읽습니다. */
  function browserProvider(env) {
    const scope = env || root;
    const synth = scope && scope.speechSynthesis;
    const Utterance = scope && scope.SpeechSynthesisUtterance;
    const supported = !!(synth && typeof Utterance === "function");
    const ua = String((scope && scope.navigator && scope.navigator.userAgent) || "");
    // 안드로이드 Chrome 은 pause() 가 곧 취소라서, 긴 문장 끊김 방지(pause→resume)를 쓰지 않습니다.
    const keepAliveOk = !/Android/i.test(ua);
    let current = null;
    let keepAlive = null;

    function stopKeepAlive() {
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = null;
    }

    function finish(job) {
      if (!job || job.done) return;
      job.done = true;
      clearTimeout(job.guard);
      if (current === job) {
        current = null;
        stopKeepAlive();
      }
      job.resolve();
    }

    function voices() {
      try { return synth.getVoices() || []; } catch (_) { return []; }
    }

    return {
      id: "browser",
      supported,
      voices,
      /** 아이폰·안드로이드는 사용자가 누른 순간에 한 번 읽어야 다음부터 소리가 납니다. */
      unlock() {
        if (!supported) return Promise.resolve(false);
        try {
          synth.cancel();
          const warm = new Utterance(" ");
          warm.volume = 0;
          warm.rate = 1;
          synth.speak(warm);
          if (typeof synth.resume === "function") synth.resume();
        } catch (_) { return Promise.resolve(false); }
        return Promise.resolve(true);
      },
      speak(item) {
        if (!supported) return Promise.resolve();
        const text = String((item && item.text) || "").trim();
        if (!text) return Promise.resolve();
        return new Promise((resolve) => {
          const job = { done: false, resolve, guard: null };
          const utter = new Utterance(text);
          utter.lang = item.locale || localeFor(item.lang);
          utter.rate = cleanRate(item.rate);
          utter.pitch = 1;
          const voice = pickVoice(voices(), utter.lang);
          if (voice) utter.voice = voice;
          utter.onend = () => finish(job);
          utter.onerror = () => finish(job);
          current = job;
          // 끝 알림이 오지 않는 브라우저가 있어, 글 길이로 넉넉히 잡은 시간이 지나면 다음 문장으로 넘어갑니다.
          job.guard = setTimeout(() => finish(job), 6000 + Math.ceil(text.length * 180 / utter.rate));
          try {
            synth.speak(utter);
            if (typeof synth.resume === "function") synth.resume();
          } catch (_) {
            finish(job);
            return;
          }
          stopKeepAlive();
          if (keepAliveOk) {
            keepAlive = setInterval(() => {
              if (!synth.speaking) return;
              try {
                synth.pause();
                synth.resume();
              } catch (_) { /* 이어 읽기 실패는 다음 문장에서 회복합니다 */ }
            }, 12000);
          }
        });
      },
      cancel() {
        const job = current;
        try { if (supported) synth.cancel(); } catch (_) { /* 취소 실패는 무시합니다 */ }
        finish(job);
      },
    };
  }

  const providers = { browser: browserProvider };

  /** 다른 읽기 엔진을 이름으로 등록합니다. factory(options) 가 Provider 를 돌려주면 됩니다. */
  function registerProvider(id, factory) {
    if (!/^[a-z0-9_-]{2,32}$/.test(String(id || "")) || typeof factory !== "function") {
      throw new Error("읽기 엔진 이름이나 만드는 함수가 올바르지 않습니다.");
    }
    providers[id] = factory;
  }

  function createProvider(id, options) {
    const factory = providers[id] || providers.browser;
    return factory(options);
  }

  /**
   * 문장 줄 세우기. 화면은 enqueue(문장)만 부르고, 켜기·끄기·언어·속도·일시정지는 여기서 다룹니다.
   * onState({ enabled, speaking, paused, waiting }) 로 화면 파형·단추를 갱신합니다.
   */
  function createSpeechQueue(opts) {
    const options = opts || {};
    const provider = options.provider || createProvider("browser");
    const maxWaiting = Number.isInteger(options.maxWaiting) && options.maxWaiting >= 0 ? options.maxWaiting : 2;
    const onState = typeof options.onState === "function" ? options.onState : () => {};
    const seenLimit = 400;
    let enabled = false;
    let paused = false;
    let lang = options.lang || "en";
    let rate = cleanRate(options.rate || 1);
    let waiting = [];
    let speaking = null;
    let token = 0;
    const seen = new Set();
    const seenOrder = [];

    function state() {
      return { enabled, speaking: !!speaking, paused, waiting: waiting.length, provider: provider.id };
    }
    function emit() { onState(state()); }

    function remember(key) {
      if (seen.has(key)) return false;
      seen.add(key);
      seenOrder.push(key);
      while (seenOrder.length > seenLimit) seen.delete(seenOrder.shift());
      return true;
    }

    function trim() {
      while (waiting.length > maxWaiting) waiting.shift();
    }

    function pump() {
      if (!enabled || paused || speaking || !waiting.length) {
        emit();
        return;
      }
      const item = waiting.shift();
      const mine = ++token;
      speaking = item;
      emit();
      Promise.resolve(provider.speak({ text: item.text, lang: item.lang, locale: localeFor(item.lang), rate }))
        .catch(() => {})
        .then(() => {
          if (mine !== token) return;
          speaking = null;
          pump();
        });
    }

    /** 지금 읽는 것을 멈춥니다. keep 이면 그 문장을 줄 맨 앞에 되돌려 둡니다. */
    function halt(keep) {
      const was = speaking;
      token += 1;
      speaking = null;
      if (was && keep) waiting.unshift(was);
      try { provider.cancel(); } catch (_) { /* 취소 실패는 무시합니다 */ }
    }

    function clear() {
      halt(false);
      waiting = [];
      emit();
    }

    return {
      provider,
      get supported() { return !!provider.supported; },
      state,
      isEnabled: () => enabled,
      /** 사용자 탭 안에서 불러야 합니다(아이폰·안드로이드 소리 잠금 풀기). */
      async enable() {
        if (!provider.supported) return false;
        try { await provider.unlock(); } catch (_) { /* 잠금 풀기에 실패해도 다음 읽기에서 다시 시도합니다 */ }
        enabled = true;
        emit();
        pump();
        return true;
      },
      disable() {
        enabled = false;
        clear();
      },
      /** 지금 화면에 이미 있는 문장은 읽지 않도록 본 것으로 표시합니다. */
      markSeen(items) {
        (Array.isArray(items) ? items : []).forEach((item) => {
          if (item && item.key) remember(String(item.key));
        });
      },
      /** item: { key, text, lang }. 같은 key 는 한 번만 읽습니다. */
      enqueue(item) {
        const text = String((item && item.text) || "").replace(/\s+/g, " ").trim();
        if (!text) return false;
        const itemLang = (item && item.lang) || lang;
        const key = String((item && item.key) || `${itemLang}|${text}`);
        if (!remember(key)) return false;
        if (!enabled || itemLang !== lang) return false;
        waiting.push({ key, text, lang: itemLang });
        trim();
        pump();
        return true;
      },
      setLang(next) {
        const code = String(next || "").trim();
        if (!code || code === lang) return;
        lang = code;
        clear();
      },
      getLang: () => lang,
      setRate(next) {
        rate = cleanRate(next);
        emit();
      },
      getRate: () => rate,
      /** 마이크를 켠 동안처럼 잠시 멈춥니다. 읽던 문장은 resume 때 다시 읽습니다. */
      pause() {
        if (paused) return;
        paused = true;
        halt(true);
        trim();
        emit();
      },
      resume() {
        if (!paused) return;
        paused = false;
        pump();
      },
      isPaused: () => paused,
      cancel: clear,
    };
  }

  return {
    RATES,
    localeFor,
    pickVoice,
    browserProvider,
    registerProvider,
    createProvider,
    createSpeechQueue,
  };
});
