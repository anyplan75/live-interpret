/**
 * 대면 통역의 한 마디.
 * 브라우저는 OpenAI 키를 쓰지 않고, Cloud Function faceTurn 만 호출합니다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.LI = root.LI || {};
  root.LI.speechTurn = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function safeError(message) {
    return String(message || "요청에 실패했습니다.")
      .replace(/sk-[A-Za-z0-9_\-]+/g, "[key]")
      .replace(/Bearer\s+\S+/gi, "Bearer [key]");
  }

  function wavBytes(pcm, sampleRate) {
    const samples = pcm && pcm.length ? pcm : new Int16Array(0);
    const bytes = samples.length * 2;
    const rate = sampleRate || 24000;
    const out = new Uint8Array(44 + bytes);
    const view = new DataView(out.buffer);
    out.set([82, 73, 70, 70], 0);
    view.setUint32(4, 36 + bytes, true);
    out.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    out.set([100, 97, 116, 97], 36);
    view.setUint32(40, bytes, true);
    for (let i = 0; i < samples.length; i += 1) view.setInt16(44 + i * 2, samples[i], true);
    return out;
  }

  function bytesToBase64(bytes) {
    const bin = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (typeof Buffer !== "undefined") return Buffer.from(bin).toString("base64");
    let out = "";
    const chunk = 0x8000;
    for (let i = 0; i < bin.length; i += chunk) {
      out += String.fromCharCode.apply(null, bin.subarray(i, i + chunk));
    }
    return btoa(out);
  }

  async function readJson(res) {
    try {
      return await res.json();
    } catch (_) {
      return {};
    }
  }

  /**
   * 서버 프록시로 인식·번역합니다. 클라이언트 비밀 열쇠 인자는 받지 않습니다.
   */
  async function faceTurn(pcm, opts) {
    const source = opts || {};
    if (!source.idToken) throw new Error("로그인이 필요합니다.");
    if (!source.endpoint) throw new Error("통역 서버 주소가 없습니다.");
    const fetchImpl = source.fetchImpl || fetch;
    const wav = wavBytes(pcm, source.sampleRate || 24000);
    const targetLangs = Array.isArray(source.targetLangs) ? source.targetLangs : [];
    const res = await fetchImpl(String(source.endpoint), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${source.idToken}`,
      },
      body: JSON.stringify({
        wavBase64: bytesToBase64(wav),
        sampleRate: source.sampleRate || 24000,
        sourceLang: source.sourceLang || "ko",
        transcriptionLanguage: source.transcriptionLanguage || source.sourceLang || "ko",
        targetLangs,
        model: source.model || "gpt-4o-mini",
      }),
    });
    const data = await readJson(res);
    if (!res.ok || data.ok === false) {
      throw new Error(safeError((data && data.error) || `통역 요청 실패 (${res.status})`));
    }
    return {
      heard: String(data.heard || "").trim(),
      translations: data.translations && typeof data.translations === "object" ? data.translations : {},
    };
  }

  return { wavBytes, bytesToBase64, safeError, faceTurn };
});
