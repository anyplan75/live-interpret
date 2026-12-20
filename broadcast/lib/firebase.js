const { firebase, underRoot, isChurchId, isPreacherId, churchIsActive, isPlatformKey, normalizeModel, redactSecrets, platformKeyRel } = require("./catalog");
const { netFetch } = require("./net-fetch");
const { isSessionFolder: folderOk } = require("./paths");
const { applyStreamEvent } = require("./room-sync");

let idToken = "";
let tokenProvider = null;

function setIdToken(token) {
  idToken = typeof token === "string" ? token : "";
}

/** 로그인 토큰은 1시간이면 끝납니다. 방송 중에도 요청마다 새 토큰을 받아 쓰도록 공급 함수를 둡니다. */
function setTokenProvider(fn) {
  tokenProvider = typeof fn === "function" ? fn : null;
}

async function freshAuth(force) {
  if (!tokenProvider) return;
  try {
    const token = await tokenProvider(!!force);
    if (typeof token === "string" && token) idToken = token;
  } catch (_) {
    // 갱신에 실패하면 지금 토큰으로 계속 시도합니다.
  }
}

function withAuth(url) {
  if (!idToken) return url;
  const join = url.includes("?") ? "&" : "?";
  return `${url}${join}auth=${encodeURIComponent(idToken)}`;
}

function assertChurch(id) {
  if (!isChurchId(id)) throw new Error("계정 아이디가 올바르지 않습니다.");
}

function assertFolder(folder) {
  if (!folderOk(folder)) throw new Error("세션 폴더 이름이 올바르지 않습니다.");
}

async function request(method, rel, body, retried) {
  await freshAuth(false);
  const full = underRoot(rel);
  const url = withAuth(`${firebase.databaseURL.replace(/\/$/, "")}/${full}.json`);
  const res = await netFetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status === 401 && !retried && tokenProvider) {
    await freshAuth(true);
    return request(method, rel, body, true);
  }
  if (!res.ok) throw new Error(`Firebase ${res.status}: ${redactSecrets(text).slice(0, 180)}`);
  if (!text || text === "null") return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return text;
  }
}

function get(rel) {
  return request("GET", rel);
}

function set(rel, value) {
  return request("PUT", rel, value);
}

function update(rel, value) {
  return request("PATCH", rel, value);
}

function remove(rel) {
  return request("DELETE", rel);
}

/**
 * 같은 계정 세션의 변경을 바로 받습니다.
 * 끊기면 잠깐 쉬었다가 다시 엽니다. 반환한 함수를 부르면 멈춥니다.
 */
function listen(rel, onValue) {
  let stopped = false;
  let current = null;
  const ac = new AbortController();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const run = async () => {
    while (!stopped) {
      try {
        await freshAuth(false);
        const full = underRoot(rel);
        const url = withAuth(`${firebase.databaseURL.replace(/\/$/, "")}/${full}.json`);
        const res = await netFetch(url, {
          headers: { Accept: "text/event-stream" },
          signal: ac.signal,
        });
        if (!res.ok || !res.body || !res.body.getReader) throw new Error("stream");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let eventName = "put";
        let dataLines = [];
        const flush = () => {
          if (!dataLines.length) return;
          const raw = dataLines.join("\n");
          dataLines = [];
          current = applyStreamEvent(current, eventName, raw);
          if (typeof onValue === "function") onValue(current);
        };
        while (!stopped) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += decoder.decode(chunk.value, { stream: true });
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).replace(/\r$/, "");
            buf = buf.slice(nl + 1);
            if (!line) {
              flush();
              eventName = "put";
            } else if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
            nl = buf.indexOf("\n");
          }
        }
        flush();
      } catch (_) {
        if (stopped) return;
      }
      if (!stopped) await wait(1500);
    }
  };
  run();
  return () => {
    stopped = true;
    ac.abort();
  };
}

function rowsFromIndex(index) {
  if (!index || typeof index !== "object") return [];
  return Object.entries(index)
    .filter(([id, row]) => isChurchId(id) && row && typeof row === "object")
    .map(([id, row]) => ({
      id,
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim() : id,
      createdAt: typeof row.createdAt === "number" ? row.createdAt : 0,
      active: churchIsActive(row),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

function activeChurchesFromIndex(index) {
  return rowsFromIndex(index).filter((row) => row.active);
}

async function listChurches() {
  const index = await get("churchIndex");
  const known = rowsFromIndex(index);
  if (known.length) return known.filter((row) => row.active);
  await freshAuth(false);
  const shallowUrl = withAuth(`${firebase.databaseURL.replace(/\/$/, "")}/${underRoot("churches")}.json?shallow=true`);
  const res = await netFetch(shallowUrl);
  const text = await res.text();
  if (!res.ok) throw new Error(`Firebase ${res.status}: ${redactSecrets(text).slice(0, 180)}`);
  const keys = text && text !== "null" ? JSON.parse(text) : null;
  if (!keys || typeof keys !== "object") return [];
  const churches = [];
  for (const id of Object.keys(keys)) {
    if (!isChurchId(id)) continue;
    const name = await get(`churches/${id}/name`);
    const createdAt = await get(`churches/${id}/createdAt`);
    const active = await get(`churches/${id}/active`);
    if (!churchIsActive(active)) continue;
    churches.push({
      id,
      name: typeof name === "string" && name.trim() ? name.trim() : id,
      createdAt: typeof createdAt === "number" ? createdAt : 0,
      active: true,
    });
  }
  churches.sort((a, b) => a.name.localeCompare(b.name, "ko"));
  return churches;
}

async function getPlatformKey() {
  const value = await get(platformKeyRel);
  if (!isPlatformKey(value)) return "";
  return value.trim();
}

async function getAccountLink(uid) {
  if (typeof uid !== "string" || !/^[A-Za-z0-9]{6,128}$/.test(uid)) return null;
  const row = await get(`accounts/${uid}`);
  if (!row || typeof row !== "object" || !isChurchId(row.churchId)) return null;
  return { churchId: row.churchId };
}

/** 관리자 전용 칸을 교회 계정이 못 읽어도 로그인·방송은 이어지게 한다. */
async function getReadable(rel, fallback) {
  try {
    return await get(rel);
  } catch (err) {
    const text = err && err.message ? String(err.message) : "";
    if (/firebase\s+401|permission denied/i.test(text)) return fallback;
    throw err;
  }
}

async function getChurch(id) {
  assertChurch(id);
  // name·active는 공개 읽기. 나머지 소유자 칸은 401이어도 로그인·연결 확인은 이어가게 한다.
  const [name, glossary, createdAt, active, model, account] = await Promise.all([
    get(`churches/${id}/name`),
    getReadable(`churches/${id}/glossary`, ""),
    getReadable(`churches/${id}/createdAt`, 0),
    get(`churches/${id}/active`),
    getReadable(`churches/${id}/model`, ""),
    getReadable(`churches/${id}/account`, null),
  ]);
  if (typeof name !== "string" || !name.trim()) return null;
  const accountUid = account && typeof account.uid === "string" ? account.uid : "";
  const accountEmail = account && typeof account.email === "string" ? account.email : "";
  return {
    id,
    name: name.trim(),
    createdAt: typeof createdAt === "number" ? createdAt : 0,
    glossary: typeof glossary === "string" ? glossary : "",
    model: normalizeModel(model),
    accountUid,
    accountEmail,
    active: churchIsActive(active),
  };
}

function preacherRows(raw) {
  if (!raw || typeof raw !== "object") return [];
  return Object.entries(raw)
    .filter(([id, row]) => isPreacherId(id) && row && typeof row === "object")
    .map(([id, row]) => ({
      id,
      name: typeof row.name === "string" ? row.name.trim() : id,
      traits: typeof row.traits === "string" ? row.traits : "",
      corrections: typeof row.corrections === "string" ? row.corrections : "",
      terms: typeof row.terms === "string" ? row.terms : "",
      sensitivity: row.sensitivity === "high" || row.sensitivity === "low" ? row.sensitivity : "normal",
      pausePoints: typeof row.pausePoints === "string" ? row.pausePoints : "",
      accuracy: typeof row.accuracy === "string" ? row.accuracy : "",
      naturalness: typeof row.naturalness === "string" ? row.naturalness : "",
      sermonCount: typeof row.sermonCount === "number" ? row.sermonCount : 0,
      createdAt: typeof row.createdAt === "number" ? row.createdAt : 0,
      updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

async function listPreachers(churchId) {
  assertChurch(churchId);
  return preacherRows(await get(`churches/${churchId}/preachers`));
}

async function savePreacher(churchId, preacherId, profile) {
  assertChurch(churchId);
  if (!isPreacherId(preacherId)) throw new Error("설교자 아이디가 올바르지 않습니다.");
  const name = profile && typeof profile.name === "string" ? profile.name.trim() : "";
  if (!name) throw new Error("설교자 이름이 없습니다.");
  const next = {
    name,
    traits: profile.traits || "",
    corrections: profile.corrections || "",
    terms: profile.terms || "",
    sensitivity: profile.sensitivity === "high" || profile.sensitivity === "low" ? profile.sensitivity : "normal",
    pausePoints: profile.pausePoints || "",
    accuracy: profile.accuracy || "",
    naturalness: profile.naturalness || "",
    sermonCount: Number(profile.sermonCount) || 0,
    createdAt: Number(profile.createdAt) || Date.now(),
    updatedAt: Date.now(),
  };
  await set(`churches/${churchId}/preachers/${preacherId}`, next);
  return { id: preacherId, ...next };
}

async function saveBulletin(churchId, folder, record) {
  assertChurch(churchId);
  assertFolder(folder);
  await set(`churches/${churchId}/sessions/${folder}/bulletin`, record);
}

async function setSessionText(churchId, folder, lang, text) {
  assertChurch(churchId);
  assertFolder(folder);
  if (!/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(lang)) throw new Error("언어 코드가 올바르지 않습니다.");
  await set(`churches/${churchId}/sessions/${folder}/texts/${lang}`, text);
}

async function appendSessionSentence(churchId, folder, lang, id, text) {
  assertChurch(churchId);
  assertFolder(folder);
  if (!/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(lang)) throw new Error("언어 코드가 올바르지 않습니다.");
  await set(`churches/${churchId}/sessions/${folder}/sentences/${lang}/${id}`, text);
}

async function setSessionMeta(churchId, folder, meta) {
  assertChurch(churchId);
  assertFolder(folder);
  await set(`churches/${churchId}/sessionIndex/${folder}`, meta);
}

module.exports = {
  setIdToken,
  setTokenProvider,
  withAuth,
  get,
  set,
  update,
  remove,
  listen,
  listChurches,
  activeChurchesFromIndex,
  getPlatformKey,
  getAccountLink,
  getChurch,
  listPreachers,
  savePreacher,
  saveBulletin,
  setSessionText,
  appendSessionSentence,
  setSessionMeta,
};
