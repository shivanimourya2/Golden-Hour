const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const path = require("path");
const mongoose = require("mongoose");

// STRICTLY isolated local test database (never Atlas, dailymate, or golden-hour)
const TEST_URI = "mongodb://127.0.0.1:27017";
const TEST_DB_NAME = "golden-hour-demo-test";

const Hospital = require("../models/Hospital");
const Emergency = require("../models/Emergency");
const DemoState = require("../models/DemoState");
const {
  DEMO_AMBULANCE_ID,
  startDemo,
  executeNextDemoStep,
  resetDemo,
  getDemoStatus,
} = require("../simulator/demoScenario");

const makeTestHospitals = () => [
  {
    code: "TEST-GH-001",
    name: "Test Ghatkopar Cardiac Center A",
    shortName: "Test Cardiac A",
    type: "private",
    zone: "Eastern Suburbs",
    area: "Ghatkopar",
    location: { type: "Point", coordinates: [72.909, 19.086] },
    isSimulatedData: true,
    status: "accepting",
    capacity: {
      icuBeds: { total: 40, available: 12 },
      emergencyBeds: { total: 30, available: 10 },
      ventilators: { total: 20, available: 8 },
    },
    specialists: {
      emergencyMedicine: 5, traumaSurgery: 4, cardiology: 5, neurology: 3,
      orthopedics: 3, pediatrics: 3, burnCare: 1, anesthesiology: 4, criticalCare: 5,
    },
    bloodAvailability: {
      A_POS: 20, A_NEG: 5, B_POS: 20, B_NEG: 5, AB_POS: 10, AB_NEG: 3, O_POS: 30, O_NEG: 8,
    },
    capabilities: {
      traumaLevel: "Level 1", emergencyRoom24x7: true, cathLab: true, strokeUnit: true,
      burnUnit: false, nicu: true, ctScan24x7: true, mri24x7: true,
      bloodBank24x7: true, dialysis: true, ambulanceBay: true, helipad: false,
    },
    lastUpdated: new Date(),
  },
  {
    code: "TEST-GH-002",
    name: "Test Powai Cardiac Center B",
    shortName: "Test Cardiac B",
    type: "trust",
    zone: "Eastern Suburbs",
    area: "Powai",
    location: { type: "Point", coordinates: [72.917, 19.121] },
    isSimulatedData: true,
    status: "accepting",
    capacity: {
      icuBeds: { total: 36, available: 10 },
      emergencyBeds: { total: 24, available: 9 },
      ventilators: { total: 18, available: 7 },
    },
    specialists: {
      emergencyMedicine: 4, traumaSurgery: 3, cardiology: 4, neurology: 3,
      orthopedics: 3, pediatrics: 2, burnCare: 0, anesthesiology: 4, criticalCare: 4,
    },
    bloodAvailability: {
      A_POS: 16, A_NEG: 4, B_POS: 18, B_NEG: 4, AB_POS: 8, AB_NEG: 2, O_POS: 24, O_NEG: 6,
    },
    capabilities: {
      traumaLevel: "Level 1", emergencyRoom24x7: true, cathLab: true, strokeUnit: true,
      burnUnit: false, nicu: true, ctScan24x7: true, mri24x7: true,
      bloodBank24x7: true, dialysis: true, ambulanceBay: true, helipad: false,
    },
    lastUpdated: new Date(),
  },
];

const waitFor = async (url) => {
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
};

const postJson = (url, body = {}) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("Demo Concurrency & Reliability (isolated local test DB)", () => {
  before(async () => {
    process.env.OSRM_BASE_URL = "http://127.0.0.1:1"; // Force instant offline Haversine fallback
    process.env.OSRM_TIMEOUT_MS = "500";
    await mongoose.connect(TEST_URI, { dbName: TEST_DB_NAME });
    await DemoState.init();
    await Hospital.init();
    await Emergency.init();
  });

  beforeEach(async () => {
    await Hospital.deleteMany({});
    await Emergency.deleteMany({});
    await DemoState.deleteMany({});
    await Hospital.insertMany(makeTestHospitals());
  });

  after(async () => {
    // Only drop our isolated test database created by this suite
    if (mongoose.connection.name === TEST_DB_NAME) {
      await mongoose.connection.dropDatabase();
    }
    await mongoose.connection.close();
  });

  it("1. Normal demo execution completes all 8 steps in order", async () => {
    const start = await startDemo({ mode: "step" });
    assert.equal(start.status, "running");
    assert.equal(start.steps.length, 8);

    const executed = [];
    for (let i = 0; i < 8; i += 1) {
      const res = await executeNextDemoStep({ runId: start.runId });
      assert.equal(res.skipped, false);
      assert.equal(res.failed, undefined);
      executed.push(res.executedStep);
    }

    assert.deepEqual(executed, [
      "register",
      "readiness",
      "ranking",
      "routing",
      "prealert",
      "acknowledge",
      "movement",
      "reject_reroute",
    ]);

    const finalState = await getDemoStatus({ mode: "step" });
    assert.equal(finalState.status, "completed");
    assert.equal(finalState.steps.filter((s) => s.status === "done").length, 8);
    assert.notEqual(finalState.primaryHospitalCode, finalState.reroutedHospitalCode);
  });

  it("2. Two concurrent requests targeting the same pending step allow only one execution", async () => {
    const start = await startDemo({ mode: "step" });
    const [r1, r2] = await Promise.allSettled([
      executeNextDemoStep({ runId: start.runId }),
      executeNextDemoStep({ runId: start.runId }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");

    assert.ok(fulfilled.length >= 1, "At least one request must succeed");
    if (rejected.length === 1) {
      assert.equal(rejected[0].reason.statusCode, 409);
    } else {
      assert.ok(
        fulfilled.some((f) => f.value.skipped === true),
        "Second request must be skipped if first already finished"
      );
    }

    const emergencyCount = await Emergency.countDocuments({
      ambulanceId: DEMO_AMBULANCE_ID,
    });
    assert.equal(emergencyCount, 1);
  });

  it("3. A completed step cannot execute again", async () => {
    const start = await startDemo({ mode: "step" });
    const first = await executeNextDemoStep({ runId: start.runId, stepKey: "register" });
    assert.equal(first.skipped, false);
    const incidentId = first.state.incidentId;

    const repeat = await executeNextDemoStep({ runId: start.runId, stepKey: "register" });
    assert.equal(repeat.skipped, true);
    assert.equal(repeat.reason, "step_already_done");
    assert.equal(repeat.state.incidentId, incidentId);
    assert.equal(await Emergency.countDocuments({ ambulanceId: DEMO_AMBULANCE_ID }), 1);
  });

  it("4. A worker whose lock expires cannot commit or overwrite a newer owner", async () => {
    const start = await startDemo({ mode: "step" });
    const origFindOne = Emergency.findOne.bind(Emergency);

    let pauseResolve;
    let enteredHookResolve;
    const paused = new Promise((r) => { pauseResolve = r; });
    const entered = new Promise((r) => { enteredHookResolve = r; });
    let hookedOnce = false;

    Emergency.findOne = (...args) => {
      if (!hookedOnce && args[0]?.ambulanceId === DEMO_AMBULANCE_ID) {
        hookedOnce = true;
        enteredHookResolve();
        return paused.then(() => origFindOne(...args));
      }
      return origFindOne(...args);
    };

    try {
      const workerA = executeNextDemoStep({ runId: start.runId });
      await entered;

      // Expire Worker A's lock and let Worker B reclaim & finish "register"
      await DemoState.updateOne(
        { key: "active" },
        { $set: { lockExpiresAt: new Date(Date.now() - 5000) } }
      );
      const workerB = await executeNextDemoStep({ runId: start.runId });
      assert.equal(workerB.skipped, false);
      assert.equal(workerB.executedStep, "register");
      const winnerIncidentId = workerB.state.incidentId;

      // Release Worker A — its stale lockToken must be rejected
      pauseResolve();
      await assert.rejects(
        () => workerA,
        (err) => err.statusCode === 409 && err.code === "LOCK_LOST_OR_STALE_RUN"
      );

      const finalDoc = await DemoState.findOne({ key: "active" });
      assert.equal(finalDoc.incidentId, winnerIncidentId);
      assert.equal(finalDoc.lockedStepKey, null);
      assert.equal(finalDoc.lockToken, null);
    } finally {
      Emergency.findOne = origFindOne;
    }
  });

  it("5. Reset during an active step invalidates that worker and clears locks", async () => {
    const start = await startDemo({ mode: "step" });
    const origFindOne = Emergency.findOne.bind(Emergency);

    let pauseResolve;
    let enteredResolve;
    const paused = new Promise((r) => { pauseResolve = r; });
    const entered = new Promise((r) => { enteredResolve = r; });
    let hookedOnce = false;

    Emergency.findOne = (...args) => {
      if (!hookedOnce && args[0]?.ambulanceId === DEMO_AMBULANCE_ID) {
        hookedOnce = true;
        enteredResolve();
        return paused.then(() => origFindOne(...args));
      }
      return origFindOne(...args);
    };

    try {
      const workerA = executeNextDemoStep({ runId: start.runId });
      await entered;

      const resetRes = await resetDemo();
      assert.equal(resetRes.state.status, "idle");
      assert.ok(resetRes.state.runId > start.runId);

      pauseResolve();
      await assert.rejects(
        () => workerA,
        (err) => err.statusCode === 409
      );

      const doc = await DemoState.findOne({ key: "active" });
      assert.equal(doc.status, "idle");
      assert.equal(doc.lockedStepKey, null);
      assert.equal(doc.lockToken, null);
      assert.equal(doc.lockExpiresAt, null);
      assert.ok(doc.steps.every((s) => s.status === "pending"));
    } finally {
      Emergency.findOne = origFindOne;
    }
  });

  it("6. Starting a new run invalidates the previous run", async () => {
    const run1 = await startDemo({ mode: "step" });
    const run2 = await startDemo({ mode: "step" });
    assert.ok(run2.runId > run1.runId);

    await assert.rejects(
      () => executeNextDemoStep({ runId: run1.runId }),
      (err) => err.statusCode === 409 && err.code === "STALE_RUN_ID"
    );
  });

  it("7. Two simultaneous first-time starts do not create duplicate DemoState documents", async () => {
    await DemoState.deleteMany({});
    const [s1, s2] = await Promise.all([
      startDemo({ mode: "step" }),
      startDemo({ mode: "step" }),
    ]);

    assert.equal(await DemoState.countDocuments(), 1);
    assert.notEqual(s1.runId, s2.runId);
    const indexes = await DemoState.collection.indexes();
    const keyIdx = indexes.find((i) => i.key?.key === 1);
    assert.ok(keyIdx?.unique, "Unique index on key must be preserved");
  });

  it("8. Failed steps persist error status and can be retried successfully", async () => {
    const start = await startDemo({ mode: "step" });
    for (let i = 0; i < 4; i += 1) {
      const ok = await executeNextDemoStep({ runId: start.runId });
      assert.equal(ok.failed, undefined);
    }

    const beforeFail = await getDemoStatus({ mode: "step" });
    const backup = await Emergency.findOne({ incidentId: beforeFail.incidentId }).lean();
    await Emergency.deleteOne({ incidentId: beforeFail.incidentId });

    const fail = await executeNextDemoStep({ runId: start.runId });
    assert.equal(fail.failed, true);
    assert.equal(fail.state.status, "error");
    assert.notEqual(fail.state.status, "completed");
    assert.equal(fail.state.steps.find((s) => s.key === "prealert").status, "error");

    const lockedCheck = await DemoState.findOne({ key: "active" });
    assert.equal(lockedCheck.lockToken, null);
    assert.equal(lockedCheck.lockedStepKey, null);

    await Emergency.collection.insertOne(backup);
    const retry = await executeNextDemoStep({ runId: start.runId });
    assert.equal(retry.failed, undefined);
    assert.equal(retry.executedStep, "prealert");
    assert.equal(retry.state.steps.find((s) => s.key === "prealert").status, "done");
  });

  it("9. Local Socket.IO demo still completes all 8 steps", async () => {
    const beDir = path.resolve(__dirname, "../..");
    const localBe = spawn("node", ["src/server.js"], {
      cwd: beDir,
      env: {
        ...process.env,
        PORT: "5171",
        ENABLE_SIMULATOR: "false",
        MONGO_URI: TEST_URI,
        MONGO_DB_NAME: TEST_DB_NAME,
        OSRM_BASE_URL: "http://127.0.0.1:1",
        OSRM_TIMEOUT_MS: "500",
      },
      stdio: "ignore",
    });

    try {
      const base = "http://127.0.0.1:5171";
      await waitFor(`${base}/api/health`);

      const hs = await (await fetch(`${base}/socket.io/?EIO=4&transport=polling`)).text();
      const { sid } = JSON.parse(hs.slice(hs.indexOf("{")));
      await fetch(`${base}/socket.io/?EIO=4&transport=polling&sid=${sid}`, {
        method: "POST",
        body: "40",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
      });
      await fetch(`${base}/socket.io/?EIO=4&transport=polling&sid=${sid}`);

      const startRes = await postJson(`${base}/api/demo/start`, {
        stepDelayMs: 120,
        moveDelayMs: 80,
      });
      assert.equal(startRes.status, 202);
      assert.equal((await startRes.json()).data.mode, "socket");

      let finalLocal = null;
      for (let i = 0; i < 60; i += 1) {
        await new Promise((r) => setTimeout(r, 200));
        const st = (await (await fetch(`${base}/api/demo/status`)).json()).data;
        if (st.status === "completed" || st.status === "error") {
          finalLocal = st;
          break;
        }
      }
      assert.equal(finalLocal?.status, "completed");
      assert.equal(finalLocal.steps.filter((s) => s.status === "done").length, 8);

      const sockText = await (
        await fetch(`${base}/socket.io/?EIO=4&transport=polling&sid=${sid}`)
      ).text();
      const events = sockText
        .split("\x1e")
        .filter((p) => p.startsWith("42"))
        .map((p) => JSON.parse(p.slice(2))[0]);
      assert.ok(events.includes("demo:update"));
      assert.ok(events.includes("ambulance:location"));
    } finally {
      localBe.kill();
    }
  });

  it("10. Persistent REST demo state survives across separate serverless instances", async () => {
    const beDir = path.resolve(__dirname, "../..");
    const spawnInst = (port) =>
      spawn(
        "node",
        [
          "-e",
          `const http = require("http"); const app = require("./src/server"); http.createServer(app).listen(${port}, "127.0.0.1");`,
        ],
        {
          cwd: beDir,
          env: {
            ...process.env,
            VERCEL: "1",
            MONGO_URI: TEST_URI,
            MONGO_DB_NAME: TEST_DB_NAME,
            OSRM_BASE_URL: "http://127.0.0.1:1",
            OSRM_TIMEOUT_MS: "500",
          },
          stdio: "ignore",
        }
      );

    const instA = spawnInst(5172);
    const instB = spawnInst(5174);
    const A = "http://127.0.0.1:5172";
    const B = "http://127.0.0.1:5174";
    try {
      await Promise.all([waitFor(`${A}/api/health`), waitFor(`${B}/api/health`)]);
      const started = (await (await postJson(`${A}/api/demo/start`, { mode: "step" })).json()).data;

      for (let i = 0; i < 4; i += 1) {
        assert.equal((await postJson(`${A}/api/demo/step`, { runId: started.runId })).status, 200);
      }

      const midFromB = (await (await fetch(`${B}/api/demo/status?mode=step`)).json()).data;
      assert.equal(midFromB.steps.filter((s) => s.status === "done").length, 4);

      for (let i = 4; i < 8; i += 1) {
        assert.equal((await postJson(`${B}/api/demo/step`, { runId: started.runId })).status, 200);
      }

      const finalFromA = (await (await fetch(`${A}/api/demo/status?mode=step`)).json()).data;
      assert.equal(finalFromA.status, "completed");
      assert.equal(finalFromA.steps.filter((s) => s.status === "done").length, 8);
    } finally {
      instA.kill();
      instB.kill();
    }
  });
});
