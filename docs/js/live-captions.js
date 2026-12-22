/**
 * 모바일 자막 화면(/viewer/, /participant/)이 쓰는 자막 모음.
 * live/subtitles 한 덩어리를 받아, 고른 언어의 문장 목록과 원문(말한 언어 문장)을 만듭니다.
 *
 * - 한 문장은 채널(channelKey)과 문장 번호(id)로 구분합니다. 같은 문장이 다시 오면 그 줄을 고칩니다.
 * - 원문은 행의 src(말한 언어)가 있을 때만 찾습니다. 같은 채널·같은 번호의 그 언어 글을 씁니다.
 * - 늦게 온 듣는 중 글은 같은 문장의 확정 글을 덮지 않습니다.
 *
 * 브라우저 스크립트와 Node require 둘 다 동작합니다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.LI = root.LI || {};
  root.LI.liveCaptions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function stripName(text, name) {
    const body = String(text || "").trim();
    const who = String(name || "").trim();
    if (!who) return body;
    if (body.startsWith(`${who}:`) || body.startsWith(`${who}：`)) return body.slice(who.length + 1).trim();
    return body;
  }

  function cleanSrc(value) {
    const code = String(value || "").trim();
    return /^[A-Za-z]{2,3}(-[A-Za-z]{2,4})?$/.test(code) ? code : "";
  }

  /** 한 언어 행을 채널별 문장 목록으로 풉니다. */
  function rowEntries(row) {
    if (row == null || row === "") return [];
    const out = [];
    const push = (line, channel) => {
      const item = line && typeof line === "object" ? line : { text: line };
      const name = String(item.name || "").trim();
      const text = stripName(item.text, name);
      if (!text) return;
      out.push({
        channel: String(channel || item.channelKey || ""),
        id: item.id == null ? "" : String(item.id),
        name,
        text,
        isFinal: item.isFinal !== false,
        at: Number(item.at) || 0,
        src: cleanSrc(item.src),
      });
    };
    if (row && typeof row === "object" && row.lines && typeof row.lines === "object") {
      Object.entries(row.lines).forEach(([channel, line]) => push(line, channel));
      if (out.length) return out.sort((a, b) => (a.at || 0) - (b.at || 0));
    }
    push(row, "");
    return out;
  }

  function createCaptionStore(opts) {
    const options = opts || {};
    const maxLines = Number.isInteger(options.maxLines) && options.maxLines > 0 ? options.maxLines : 60;
    const sourceLimit = 600;
    let lang = options.lang || "en";
    let lines = [];
    let lastStamp = null;
    let latest = null;
    const sources = new Map();

    function sourceKey(code, channel, id) { return `${code}|${channel}|${id}`; }

    function rememberSources(payload) {
      Object.keys(payload).forEach((code) => {
        if (code === "_timestamp") return;
        rowEntries(payload[code]).forEach((entry) => {
          if (entry.id === "") return;
          const key = sourceKey(code, entry.channel, entry.id);
          const prev = sources.get(key);
          if (prev && prev.isFinal && !entry.isFinal) return;
          sources.delete(key);
          sources.set(key, { text: entry.text, isFinal: entry.isFinal });
        });
      });
      while (sources.size > sourceLimit) sources.delete(sources.keys().next().value);
    }

    function originalFor(entry) {
      if (!entry.src || entry.src === lang || entry.id === "") return "";
      const hit = sources.get(sourceKey(entry.src, entry.channel, entry.id));
      return hit ? hit.text : "";
    }

    function upsert(entry) {
      const key = `${entry.channel}|${entry.id}`;
      const next = { ...entry, key, original: originalFor(entry) };
      const at = lines.findIndex((line) => line.key === key);
      if (at !== -1) {
        if (lines[at].isFinal && !next.isFinal) return false;
        if (!next.at) next.at = lines[at].at;
        if (!next.original) next.original = lines[at].original;
        lines[at] = next;
        return true;
      }
      let pos = lines.length;
      if (next.at) while (pos > 0 && lines[pos - 1].at && lines[pos - 1].at > next.at) pos -= 1;
      lines.splice(pos, 0, next);
      while (lines.length > maxLines) lines.shift();
      return true;
    }

    function refreshOriginals() {
      let changed = false;
      lines.forEach((line) => {
        if (line.original) return;
        const found = originalFor(line);
        if (found) {
          line.original = found;
          changed = true;
        }
      });
      return changed;
    }

    /** 새 자막 덩어리를 받습니다. 화면을 다시 그려야 하면 true 입니다. */
    function ingest(payload) {
      if (!payload || typeof payload !== "object") return false;
      latest = payload;
      if (payload._timestamp != null && payload._timestamp === lastStamp) return false;
      lastStamp = payload._timestamp == null ? null : payload._timestamp;
      rememberSources(payload);
      let changed = false;
      rowEntries(payload[lang]).forEach((entry) => {
        if (upsert(entry)) changed = true;
      });
      return refreshOriginals() || changed;
    }

    return {
      ingest,
      /** 언어를 바꾸면 지금 받은 덩어리로 목록을 새로 만듭니다. */
      setLang(next) {
        const code = String(next || "").trim();
        if (!code || code === lang) return false;
        lang = code;
        lines = [];
        lastStamp = null;
        if (latest) ingest(latest);
        return true;
      },
      getLang: () => lang,
      lines: () => lines.slice(),
      clear() {
        lines = [];
        lastStamp = null;
        latest = null;
        sources.clear();
      },
    };
  }

  /** 이 휴대폰이 말한 문장인지. 채널 키(p+휴대폰 번호)가 맞거나, 채널이 없을 때 이름이 같으면 내 문장입니다. */
  function isOwnLine(line, me) {
    if (!line || !me) return false;
    if (me.phoneId && line.channel === `p${me.phoneId}`) return true;
    if (line.channel && /^p/.test(line.channel) && me.phoneId) return false;
    const name = String(me.name || "").trim();
    return !!name && line.name === name;
  }

  return { createCaptionStore, rowEntries, stripName, isOwnLine };
});
