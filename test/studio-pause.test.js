const test = require("node:test");
const assert = require("node:assert/strict");
const { Engine } = require("../broadcast/lib/engine");
const room = require("../broadcast/lib/room-sync");

function liveEngine() {
  const events = [];
  const engine = new Engine((payload) => events.push(payload), {});
  engine.running = true;
  engine.church = { id: "church-a" };
  engine.prepaid = { remainingSeconds: 1800, languages: ["en"], kind: "hour", amountKrw: 10000 };
  engine.prepaidBudget = 1800;
  engine.prepaidAnchor = Date.now() - 60 * 1000;
  engine.channelRows = [
    { source: "device", spoken: "ko", on: true },
    { source: "phone", phoneId: "phone-1", spoken: "ko", on: false },
  ];
  const stopped = [];
  engine.channelSessions = new Map([[0, {
    speech: { stop: async () => stopped.push("speech") },
    pipeline: { stop: async () => stopped.push("pipeline"), lessons: [], samples: [], pauses: [] },
  }]]);
  const written = [];
  engine.writePrepaid = async (_id, block) => { written.push(block.remainingSeconds); };
  const opened = [];
  engine.openChannel = async (index) => {
    opened.push(index);
    engine.channelSessions.set(index, { speech: { stop: async () => {} }, pipeline: { stop: async () => {} } });
  };
  return { engine, events, stopped, written, opened };
}

test("pause closes recognition and freezes the prepaid clock without ending the broadcast", async () => {
  const { engine, events, stopped, written } = liveEngine();
  await engine.pause();
  assert.equal(engine.running, true);
  assert.equal(engine.paused, true);
  assert.equal(engine.channelSessions.size, 0);
  assert.deepEqual(stopped, ["speech", "pipeline"]);
  assert.equal(engine.prepaidTimer, null);
  const frozen = engine.liveRemaining();
  assert.ok(frozen >= 1739 && frozen <= 1741);
  assert.deepEqual(written, [frozen]);
  engine.prepaidAnchor -= 10 * 60 * 1000;
  assert.equal(engine.liveRemaining(), frozen);
  assert.equal(engine.broadcastLive(), true);
  let charged = false;
  engine.chargeNextBlock = async () => { charged = true; };
  await engine.tickPrepaid();
  assert.equal(charged, false);
  assert.ok(events.some((row) => row.type === "pause" && row.paused === true));
  assert.ok(events.some((row) => row.type === "prepaid" && row.paused === true));
  assert.equal(engine.pausedPipelines.length, 1);
});

test("an input turned on while paused waits and is charged through the normal path on resume", async () => {
  const { engine, opened } = liveEngine();
  await engine.pause();
  let balanceReads = 0;
  engine.readBalance = async () => { balanceReads += 1; return 100000; };
  const held = await engine.setChannelOn("church-a", 1, true);
  assert.equal(held.paused, true);
  assert.equal(engine.channelRows[1].on, true);
  assert.equal(balanceReads, 0);
  assert.equal(opened.length, 0);
  const viaOn = [];
  const realOn = engine.setChannelOn.bind(engine);
  engine.setChannelOn = async (churchId, index, on) => {
    viaOn.push(index);
    engine.channelRows[index].on = true;
    return { index, on };
  };
  await engine.resume();
  engine.setChannelOn = realOn;
  engine.stopPrepaidTimer();
  assert.equal(engine.paused, false);
  assert.deepEqual(opened, [0]);
  assert.deepEqual(viaOn, [1]);
  assert.ok(Date.now() - engine.prepaidAnchor < 1000);
});

test("pause is only for a live broadcast and the public status shows it", async () => {
  const engine = new Engine(() => {}, {});
  await assert.rejects(() => engine.pause(), /방송 중일 때만/);
  const live = room.publicStatus({ updatedAt: 1, online: true, running: true, paused: true });
  assert.equal(live.paused, true);
  assert.equal(live.phaseLabel, "일시정지");
  const idle = room.publicStatus({ updatedAt: 1, online: true, running: false, paused: true });
  assert.equal(idle.paused, false);
  assert.equal(idle.phaseLabel, "대기");
});
