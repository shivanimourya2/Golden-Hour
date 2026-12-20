const crypto = require("crypto");
const mongoose = require("mongoose");
const Hospital = require("../models/Hospital");
const Emergency = require("../models/Emergency");
const DemoState = require("../models/DemoState");
const { formatHospitalReadiness } = require("../services/hospitalReadiness");
const { matchHospitals } = require("../services/hospitalMatchingService");
const { getRoute } = require("../services/routingService");
const {
  registerIncident,
  dispatchIncident,
  acknowledgePreAlert,
  rejectPreAlert,
} = require("../services/emergencyService");
const {
  emitAmbulanceLocation,
  emitDemoUpdate,
  emitEmergencyStatus,
} = require("../sockets/socketServer");

const DEMO_KEY = "active";
const DEMO_AMBULANCE_ID = "AMB-DEMO-001";
const DEMO_ORIGIN = { lat: 19.086, lng: 72.908 }; // Ghatkopar East, Mumbai
const DEMO_EMERGENCY_TYPE = "cardiac";
const STEP_LOCK_TTL_MS = 30000;
const DEMO_DISCLAIMER =
  "SIMULATED DEMO — Controlled Ghatkopar cardiac scenario for Singularity 2.0 prototype demonstration only; NOT a real emergency or live traffic/hospital feed.";

const STEP_DEFINITIONS = [
  { key: "register", label: "Emergency Registration" },
  { key: "readiness", label: "Hospital Readiness Check" },
  { key: "ranking", label: "Explainable Hospital Ranking" },
  { key: "routing", label: "Route & ETA Calculation" },
  { key: "prealert", label: "Hospital Pre-Alert" },
  { key: "acknowledge", label: "Hospital Acknowledgement" },
  { key: "movement", label: "Ambulance Movement Simulation" },
  { key: "reject_reroute", label: "Hospital Rejection & Rerouting" },
];

const createInitialSteps = () =>
  STEP_DEFINITIONS.map((def, idx) => ({
    index: idx + 1,
    key: def.key,
    label: def.label,
    status: "pending", // pending | active | done | error
    detail: "",
    timestamp: null,
  }));

const createInitialState = () => ({
  mode: "idle", // idle | socket | step
  status: "idle", // idle | running | completed | error
  simulated: true,
  disclaimer: DEMO_DISCLAIMER,
  scenario: {
    label: "Ghatkopar Cardiac Emergency (SIMULATED)",
    locationName: "Ghatkopar East, Mumbai",
    origin: DEMO_ORIGIN,
    emergencyType: DEMO_EMERGENCY_TYPE,
    ambulanceId: DEMO_AMBULANCE_ID,
  },
  runId: 0,
  incidentId: null,
  primaryHospitalCode: null,
  primaryHospitalName: null,
  reroutedHospitalCode: null,
  reroutedHospitalName: null,
  currentLocation: null,
  liveLocation: null,
  activeRoute: null,
  recommendations: null,
  startedAt: null,
  completedAt: null,
  error: null,
  steps: createInitialSteps(),
});

// In-memory state preserved ONLY for local persistent Socket.IO demo mode
let demoState = createInitialState();
let activeRunCounter = 0;

const isDbConnected = () => mongoose.connection.readyState === 1;

const createHttpError = (statusCode, message, extra = {}) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
};

const serializePersistentState = (doc) => {
  if (!doc) {
    return createInitialState();
  }
  const plain = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    mode: plain.mode || "idle",
    status: plain.status || "idle",
    simulated: true,
    disclaimer: plain.disclaimer || DEMO_DISCLAIMER,
    scenario: plain.scenario || createInitialState().scenario,
    runId: plain.runId || 0,
    incidentId: plain.incidentId || null,
    primaryHospitalCode: plain.primaryHospitalCode || null,
    primaryHospitalName: plain.primaryHospitalName || null,
    reroutedHospitalCode: plain.reroutedHospitalCode || null,
    reroutedHospitalName: plain.reroutedHospitalName || null,
    currentLocation: plain.currentLocation || null,
    liveLocation: plain.liveLocation || null,
    activeRoute: plain.activeRoute || null,
    recommendations: plain.recommendations || null,
    startedAt: plain.startedAt ? new Date(plain.startedAt).toISOString() : null,
    completedAt: plain.completedAt
      ? new Date(plain.completedAt).toISOString()
      : null,
    error: plain.error || null,
    steps: Array.isArray(plain.steps) && plain.steps.length > 0
      ? plain.steps.map((s) => ({
          index: s.index,
          key: s.key,
          label: s.label,
          status: s.status,
          detail: s.detail || "",
          timestamp: s.timestamp ? new Date(s.timestamp).toISOString() : null,
        }))
      : createInitialSteps(),
  };
};

const getLocalDemoSnapshot = () => ({
  ...demoState,
  steps: demoState.steps.map((s) => ({ ...s })),
});

const getDemoStatus = async ({ mode } = {}) => {
  const usePersistent =
    mode === "step" ||
    Boolean(process.env.VERCEL) ||
    demoState.mode !== "socket";

  if (usePersistent && isDbConnected()) {
    const doc = await DemoState.findOne({ key: DEMO_KEY });
    if (doc) {
      return serializePersistentState(doc);
    }
    return createInitialState();
  }

  return getLocalDemoSnapshot();
};

const publishState = () => {
  const snapshot = getLocalDemoSnapshot();
  emitDemoUpdate(snapshot);
  return snapshot;
};

const setStep = (key, status, detail = "") => {
  const step = demoState.steps.find((s) => s.key === key);
  if (!step) return;
  step.status = status;
  if (detail) step.detail = detail;
  step.timestamp = new Date().toISOString();
  publishState();
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const assertActiveRun = (runId) => {
  if (activeRunCounter !== runId) {
    const err = new Error("DEMO_CANCELLED");
    err.isCancelled = true;
    throw err;
  }
};

const sampleRouteCoordinates = (route, maxPoints = 6, endFraction = 1) => {
  const coords = route?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) {
    return [];
  }
  const endIdx = Math.max(
    1,
    Math.min(coords.length - 1, Math.floor((coords.length - 1) * endFraction))
  );
  const count = Math.min(maxPoints, endIdx + 1);
  const points = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.round((i / Math.max(1, count - 1)) * endIdx);
    const [lng, lat] = coords[idx];
    points.push({ lat, lng, fraction: idx / Math.max(1, coords.length - 1) });
  }
  return points;
};

const buildLocationTelemetry = ({
  incidentId,
  route,
  pt,
  destinationCode,
  destinationName,
  phase,
}) => {
  const totalDistKm = route?.distanceKm ?? 0;
  const totalEtaMin = route?.estimatedDurationMinutes ?? 0;
  const progressPct = Math.round(pt.fraction * 100);
  const remainingRatio = Math.max(0, 1 - pt.fraction);
  return {
    incidentId,
    ambulanceId: DEMO_AMBULANCE_ID,
    lat: pt.lat,
    lng: pt.lng,
    progressPct,
    remainingDistanceKm: Number((totalDistKm * remainingRatio).toFixed(2)),
    remainingEtaMinutes: Number((totalEtaMin * remainingRatio).toFixed(1)),
    destinationCode,
    destinationName,
    phase,
    simulated: true,
    timestamp: new Date().toISOString(),
  };
};

const moveAmbulanceAlongRoute = async ({
  runId,
  incidentId,
  route,
  destinationCode,
  destinationName,
  maxPoints,
  endFraction,
  stepDelayMs,
  phase,
}) => {
  const samples = sampleRouteCoordinates(route, maxPoints, endFraction);

  for (let i = 0; i < samples.length; i += 1) {
    assertActiveRun(runId);
    const pt = samples[i];

    await Emergency.updateOne(
      { incidentId },
      {
        $set: {
          currentLocation: { type: "Point", coordinates: [pt.lng, pt.lat] },
        },
      }
    );

    demoState.currentLocation = { lat: pt.lat, lng: pt.lng };
    const locPayload = buildLocationTelemetry({
      incidentId,
      route,
      pt,
      destinationCode,
      destinationName,
      phase,
    });
    demoState.liveLocation = locPayload;
    emitAmbulanceLocation(incidentId, locPayload);
    publishState();

    if (i < samples.length - 1) {
      await sleep(stepDelayMs);
    }
  }
};

const cleanupDemoIncidents = async () => {
  const deleted = await Emergency.deleteMany({ ambulanceId: DEMO_AMBULANCE_ID });
  return deleted.deletedCount || 0;
};

// =========================================================================
// EXISTING LOCAL SOCKET.IO EXECUTION PATH (UNCHANGED BEHAVIOR)
// =========================================================================
const runDemoSequence = async (runId, options = {}) => {
  const stepDelayMs = Number.isFinite(options.stepDelayMs) ? options.stepDelayMs : 1500;
  const moveDelayMs = Number.isFinite(options.moveDelayMs) ? options.moveDelayMs : 800;

  try {
    await cleanupDemoIncidents();
    assertActiveRun(runId);

    setStep("register", "active", "Registering SIMULATED cardiac emergency at Ghatkopar East...");
    const reg = await registerIncident({
      ambulanceId: DEMO_AMBULANCE_ID,
      emergencyType: DEMO_EMERGENCY_TYPE,
      severity: "critical",
      location: DEMO_ORIGIN,
      trafficLevel: "heavy",
      patient: {
        ageGroup: "adult",
        sex: "male",
        bloodGroup: "O+",
        chiefComplaint: "SIMULATED DEMO: Acute chest pain at Ghatkopar East",
        vitals: {
          heartRate: 122,
          spo2: 91,
          bloodPressure: "152/96",
          gcsScore: 15,
          conscious: true,
        },
      },
    });
    assertActiveRun(runId);

    const { incident, recommendations } = reg;
    demoState.incidentId = incident.incidentId;
    demoState.currentLocation = DEMO_ORIGIN;
    setStep(
      "register",
      "done",
      `Registered ${incident.incidentId} (${DEMO_AMBULANCE_ID}) — minimal clinical data only (SIMULATED).`
    );
    await sleep(stepDelayMs);
    assertActiveRun(runId);

    setStep("readiness", "active", "Checking Mumbai hospital readiness, beds, specialists & freshness...");
    const hospitalDocs = await Hospital.find({});
    const formatted = hospitalDocs.map((doc) => formatHospitalReadiness(doc));
    const acceptingCount = formatted.filter((h) => h.status === "accepting").length;
    const freshCount = formatted.filter((h) => !h.isStale).length;
    const staleCount = formatted.length - freshCount;
    setStep(
      "readiness",
      "done",
      `Checked ${formatted.length} hospitals (${acceptingCount} accepting, ${freshCount} fresh, ${staleCount} stale — SIMULATED capacity).`
    );
    await sleep(stepDelayMs);
    assertActiveRun(runId);

    setStep("ranking", "active", "Scoring eligible cardiac hospitals and excluding ineligible ones...");
    if (!recommendations?.matches || recommendations.matches.length < 2) {
      throw new Error("Need at least 2 eligible cardiac hospitals in DB to run rejection/reroute demo.");
    }
    const top1 = recommendations.matches[0];
    const top2 = recommendations.matches[1];
    demoState.recommendations = recommendations;
    demoState.primaryHospitalCode = top1.hospital.code;
    demoState.primaryHospitalName = top1.hospital.shortName || top1.hospital.name;
    setStep(
      "ranking",
      "done",
      `Ranked top 3 of ${recommendations.eligibleCount} eligible (${recommendations.excludedCount} excluded). #1 ${demoState.primaryHospitalName} (score ${top1.totalScore}).`
    );
    await sleep(stepDelayMs);
    assertActiveRun(runId);

    setStep("routing", "active", `Calculating route & SIMULATED traffic ETA to ${demoState.primaryHospitalName}...`);
    demoState.activeRoute = top1.route;
    setStep(
      "routing",
      "done",
      `${top1.route.provider}: ${top1.route.distanceKm} km, ETA ${top1.route.estimatedDurationMinutes} min (SIMULATED ${top1.route.trafficAdjustment?.level || "heavy"} traffic; OSRM has no live traffic).`
    );
    await sleep(stepDelayMs);
    assertActiveRun(runId);

    setStep("prealert", "active", `Dispatching ambulance and sending pre-alert to ${demoState.primaryHospitalName}...`);
    const disp = await dispatchIncident(incident.incidentId, {
      hospitalIdOrCode: top1.hospital.code,
      trafficLevel: "heavy",
      notes: "SIMULATED DEMO: Prepare cath lab team and ICU bed.",
      actor: "SIMULATED_DEMO",
    });
    assertActiveRun(runId);
    demoState.activeRoute = disp.route || top1.route;
    setStep(
      "prealert",
      "done",
      `Pre-alert ${disp.preAlert.preAlertId} sent to ${demoState.primaryHospitalCode} (ETA ${disp.preAlert.etaMinutes ?? "?"} min) via Socket.IO.`
    );
    await sleep(stepDelayMs);
    assertActiveRun(runId);

    setStep("acknowledge", "active", `Waiting for ${demoState.primaryHospitalName} ER acknowledgement...`);
    const ack = await acknowledgePreAlert(incident.incidentId, {
      hospitalIdOrCode: top1.hospital.code,
      respondedByRole: "SIMULATED_ER_DESK",
      assignedBay: "Cath Lab Bay 1 (SIMULATED)",
      notes: "SIMULATED DEMO: Team standing by for arrival.",
    });
    assertActiveRun(runId);
    setStep(
      "acknowledge",
      "done",
      `${demoState.primaryHospitalName} acknowledged ${ack.preAlert.preAlertId} (Bay: ${ack.preAlert.assignedBay}).`
    );
    await sleep(stepDelayMs);
    assertActiveRun(runId);

    setStep(
      "movement",
      "active",
      `Simulating ambulance movement from Ghatkopar toward ${demoState.primaryHospitalName}...`
    );
    await moveAmbulanceAlongRoute({
      runId,
      incidentId: incident.incidentId,
      route: demoState.activeRoute,
      destinationCode: demoState.primaryHospitalCode,
      destinationName: demoState.primaryHospitalName,
      maxPoints: 6,
      endFraction: 0.55,
      stepDelayMs: moveDelayMs,
      phase: "en_route_primary",
    });
    assertActiveRun(runId);
    setStep(
      "movement",
      "done",
      `Simulated ambulance progressed 55% along OSRM route toward ${demoState.primaryHospitalName} (SIMULATED GPS).`
    );
    await sleep(stepDelayMs);
    assertActiveRun(runId);

    setStep(
      "reject_reroute",
      "active",
      `Simulating sudden rejection from ${demoState.primaryHospitalName} & auto-rerouting...`
    );
    const rej = await rejectPreAlert(incident.incidentId, {
      hospitalIdOrCode: top1.hospital.code,
      reason: "SIMULATED DEMO: Cath lab occupied — emergency diversion required",
      respondedByRole: "SIMULATED_ER_DESK",
      autoReroute: true,
      trafficLevel: "heavy",
    });
    assertActiveRun(runId);

    const newHospCode = rej.incident.assignedHospital?.code || top2.hospital.code;
    const newHospName = rej.incident.assignedHospital?.shortName || top2.hospital.shortName;
    demoState.reroutedHospitalCode = newHospCode;
    demoState.reroutedHospitalName = newHospName;
    demoState.activeRoute = rej.reroute?.route || null;

    if (demoState.activeRoute) {
      await moveAmbulanceAlongRoute({
        runId,
        incidentId: incident.incidentId,
        route: demoState.activeRoute,
        destinationCode: newHospCode,
        destinationName: newHospName,
        maxPoints: 4,
        endFraction: 0.4,
        stepDelayMs: moveDelayMs,
        phase: "en_route_rerouted",
      });
    }
    assertActiveRun(runId);

    setStep(
      "reject_reroute",
      "done",
      `${demoState.primaryHospitalName} rejected (excluded); auto-rerouted to ${newHospName} (${newHospCode}), new pre-alert sent (ETA ${rej.reroute?.preAlert?.etaMinutes ?? "?"} min — SIMULATED).`
    );

    demoState.status = "completed";
    demoState.completedAt = new Date().toISOString();
    publishState();
  } catch (err) {
    if (err?.isCancelled) {
      return;
    }
    console.error("[Demo] Simulation error:", err.message);
    demoState.status = "error";
    demoState.error = err.message;
    const activeStep = demoState.steps.find((s) => s.status === "active");
    if (activeStep) {
      activeStep.status = "error";
      activeStep.detail = err.message;
      activeStep.timestamp = new Date().toISOString();
    }
    publishState();
  }
};

// =========================================================================
// VERCEL-COMPATIBLE STEP-DRIVEN REST EXECUTION PATH (MONGODB PERSISTED)
// =========================================================================
const upsertSingleton = async (updateDoc) => {
  try {
    return await DemoState.findOneAndUpdate(
      { key: DEMO_KEY },
      updateDoc,
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );
  } catch (err) {
    // Handle MongoDB E11000 race when two simultaneous first-time starts upsert
    if (err && err.code === 11000) {
      return DemoState.findOneAndUpdate(
        { key: DEMO_KEY },
        updateDoc,
        { upsert: false, returnDocument: "after" }
      );
    }
    throw err;
  }
};

const startStepDrivenDemo = async () => {
  const now = new Date();
  const initial = createInitialState();

  // Atomically advance runId so any in-flight step from a previous run is invalidated
  const doc = await upsertSingleton({
    $inc: { runId: 1 },
    $set: {
      mode: "step",
      status: "running",
      simulated: true,
      disclaimer: DEMO_DISCLAIMER,
      scenario: initial.scenario,
      lockedStepKey: null,
      lockToken: null,
      lockExpiresAt: null,
      incidentId: null,
      primaryHospitalCode: null,
      primaryHospitalName: null,
      reroutedHospitalCode: null,
      reroutedHospitalName: null,
      currentLocation: null,
      liveLocation: null,
      activeRoute: null,
      recommendations: null,
      startedAt: now,
      completedAt: null,
      error: null,
      steps: createInitialSteps(),
    },
  });

  // Clean up previous demo incidents only if this run is still active
  const latestBeforeCleanup = await DemoState.findOne({ key: DEMO_KEY }).select("runId");
  if (latestBeforeCleanup && latestBeforeCleanup.runId === doc.runId) {
    await cleanupDemoIncidents();
  }

  // Also clear local in-memory mode so status reads persistent MongoDB state
  activeRunCounter += 1;
  demoState = createInitialState();

  return serializePersistentState(doc);
};

const runSinglePersistentStep = async (stepKey, state) => {
  const now = new Date();

  switch (stepKey) {
    case "register": {
      // Idempotent: reuse existing incident for this run or leftover demo incident
      let incident = state.incidentId
        ? await Emergency.findOne({ incidentId: state.incidentId })
        : null;
      let recommendations = state.recommendations || null;

      if (!incident) {
        incident = await Emergency.findOne({ ambulanceId: DEMO_AMBULANCE_ID });
      }

      if (!incident) {
        const reg = await registerIncident({
          ambulanceId: DEMO_AMBULANCE_ID,
          emergencyType: DEMO_EMERGENCY_TYPE,
          severity: "critical",
          location: DEMO_ORIGIN,
          trafficLevel: "heavy",
          patient: {
            ageGroup: "adult",
            sex: "male",
            bloodGroup: "O+",
            chiefComplaint: "SIMULATED DEMO: Acute chest pain at Ghatkopar East",
            vitals: {
              heartRate: 122,
              spo2: 91,
              bloodPressure: "152/96",
              gcsScore: 15,
              conscious: true,
            },
          },
        });
        incident = reg.incident;
        recommendations = reg.recommendations;
      }

      return {
        detail: `Registered ${incident.incidentId} (${DEMO_AMBULANCE_ID}) — minimal clinical data only (SIMULATED).`,
        patch: {
          incidentId: incident.incidentId,
          currentLocation: DEMO_ORIGIN,
          ...(recommendations ? { recommendations } : {}),
        },
      };
    }

    case "readiness": {
      const hospitalDocs = await Hospital.find({});
      const formatted = hospitalDocs.map((doc) => formatHospitalReadiness(doc));
      const acceptingCount = formatted.filter((h) => h.status === "accepting").length;
      const freshCount = formatted.filter((h) => !h.isStale).length;
      const staleCount = formatted.length - freshCount;

      return {
        detail: `Checked ${formatted.length} hospitals (${acceptingCount} accepting, ${freshCount} fresh, ${staleCount} stale — SIMULATED capacity).`,
        patch: {},
      };
    }

    case "ranking": {
      let recommendations = state.recommendations;
      if (!recommendations?.matches?.length) {
        const hospitals = await Hospital.find({});
        recommendations = await matchHospitals({
          ambulanceCoords: DEMO_ORIGIN,
          emergencyType: DEMO_EMERGENCY_TYPE,
          hospitals,
          bloodGroup: "O_POS",
          trafficLevel: "heavy",
          limit: 3,
        });
      }

      if (!recommendations?.matches || recommendations.matches.length < 2) {
        throw new Error(
          "Need at least 2 eligible cardiac hospitals in DB to run rejection/reroute demo."
        );
      }

      const top1 = recommendations.matches[0];
      const primaryName = top1.hospital.shortName || top1.hospital.name;

      return {
        detail: `Ranked top 3 of ${recommendations.eligibleCount} eligible (${recommendations.excludedCount} excluded). #1 ${primaryName} (score ${top1.totalScore}).`,
        patch: {
          recommendations,
          primaryHospitalCode: top1.hospital.code,
          primaryHospitalName: primaryName,
        },
      };
    }

    case "routing": {
      const top1 = state.recommendations?.matches?.[0];
      let route = top1?.route || null;

      if (!route && state.primaryHospitalCode) {
        const hosp = await Hospital.findOne({ code: state.primaryHospitalCode });
        if (!hosp) throw new Error(`Primary hospital not found: ${state.primaryHospitalCode}`);
        route = await getRoute(DEMO_ORIGIN, hosp.location, {
          trafficLevel: "heavy",
          isEmergency: true,
        });
      }

      if (!route) {
        throw new Error("Missing route data; run ranking step first.");
      }

      return {
        detail: `${route.provider}: ${route.distanceKm} km, ETA ${route.estimatedDurationMinutes} min (SIMULATED ${route.trafficAdjustment?.level || "heavy"} traffic; OSRM has no live traffic).`,
        patch: {
          activeRoute: route,
        },
      };
    }

    case "prealert": {
      if (!state.incidentId || !state.primaryHospitalCode) {
        throw new Error("Missing incidentId or primaryHospitalCode before pre-alert step.");
      }
      const incident = await Emergency.findOne({ incidentId: state.incidentId });
      if (!incident) throw new Error(`Demo incident not found: ${state.incidentId}`);

      const existingActive = incident.preAlerts.find(
        (p) =>
          p.hospitalCode === state.primaryHospitalCode &&
          ["sent", "acknowledged"].includes(p.status)
      );

      if (existingActive) {
        return {
          detail: `Pre-alert ${existingActive.preAlertId} already sent to ${state.primaryHospitalCode} (ETA ${existingActive.etaMinutes ?? "?"} min — idempotent).`,
          patch: {},
        };
      }

      const disp = await dispatchIncident(state.incidentId, {
        hospitalIdOrCode: state.primaryHospitalCode,
        trafficLevel: "heavy",
        notes: "SIMULATED DEMO: Prepare cath lab team and ICU bed.",
        actor: "SIMULATED_DEMO",
      });

      return {
        detail: `Pre-alert ${disp.preAlert.preAlertId} sent to ${state.primaryHospitalCode} (ETA ${disp.preAlert.etaMinutes ?? "?"} min, REST mode).`,
        patch: {
          activeRoute: disp.route || state.activeRoute,
        },
      };
    }

    case "acknowledge": {
      if (!state.incidentId || !state.primaryHospitalCode) {
        throw new Error("Missing incidentId or primaryHospitalCode before acknowledgement step.");
      }
      const incident = await Emergency.findOne({ incidentId: state.incidentId });
      if (!incident) throw new Error(`Demo incident not found: ${state.incidentId}`);

      const activeAlert = incident.preAlerts.find(
        (p) => p.preAlertId === incident.activePreAlertId
      );

      if (
        activeAlert &&
        activeAlert.hospitalCode === state.primaryHospitalCode &&
        activeAlert.status === "acknowledged"
      ) {
        return {
          detail: `${state.primaryHospitalName} already acknowledged ${activeAlert.preAlertId} (Bay: ${activeAlert.assignedBay}).`,
          patch: {},
        };
      }

      const ack = await acknowledgePreAlert(state.incidentId, {
        hospitalIdOrCode: state.primaryHospitalCode,
        respondedByRole: "SIMULATED_ER_DESK",
        assignedBay: "Cath Lab Bay 1 (SIMULATED)",
        notes: "SIMULATED DEMO: Team standing by for arrival.",
      });

      return {
        detail: `${state.primaryHospitalName} acknowledged ${ack.preAlert.preAlertId} (Bay: ${ack.preAlert.assignedBay}).`,
        patch: {},
      };
    }

    case "movement": {
      if (!state.incidentId || !state.activeRoute) {
        throw new Error("Missing incidentId or activeRoute before movement step.");
      }
      const samples = sampleRouteCoordinates(state.activeRoute, 6, 0.55);
      const targetPt =
        samples[samples.length - 1] || {
          lat: DEMO_ORIGIN.lat,
          lng: DEMO_ORIGIN.lng,
          fraction: 0.55,
        };

      await Emergency.updateOne(
        { incidentId: state.incidentId },
        {
          $set: {
            currentLocation: { type: "Point", coordinates: [targetPt.lng, targetPt.lat] },
          },
        }
      );

      const liveLocation = buildLocationTelemetry({
        incidentId: state.incidentId,
        route: state.activeRoute,
        pt: targetPt,
        destinationCode: state.primaryHospitalCode,
        destinationName: state.primaryHospitalName,
        phase: "en_route_primary",
      });

      return {
        detail: `Simulated ambulance progressed ${liveLocation.progressPct}% along OSRM route toward ${state.primaryHospitalName} (SIMULATED GPS).`,
        patch: {
          currentLocation: { lat: targetPt.lat, lng: targetPt.lng },
          liveLocation,
        },
      };
    }

    case "reject_reroute": {
      if (!state.incidentId || !state.primaryHospitalCode) {
        throw new Error("Missing incidentId or primaryHospitalCode before rejection/reroute step.");
      }
      const incident = await Emergency.findOne({ incidentId: state.incidentId });
      if (!incident) throw new Error(`Demo incident not found: ${state.incidentId}`);

      // Idempotent: if already rerouted away from primaryHospitalCode, reuse result
      if (
        incident.rerouteCount >= 1 &&
        incident.assignedHospital?.code &&
        incident.assignedHospital.code !== state.primaryHospitalCode
      ) {
        const newCode = incident.assignedHospital.code;
        const newName = incident.assignedHospital.shortName || newCode;
        return {
          detail: `${state.primaryHospitalName} rejected (excluded); auto-rerouted to ${newName} (${newCode}) (idempotent).`,
          patch: {
            reroutedHospitalCode: newCode,
            reroutedHospitalName: newName,
            status: "completed",
            completedAt: now,
          },
        };
      }

      const rej = await rejectPreAlert(state.incidentId, {
        hospitalIdOrCode: state.primaryHospitalCode,
        reason: "SIMULATED DEMO: Cath lab occupied — emergency diversion required",
        respondedByRole: "SIMULATED_ER_DESK",
        autoReroute: true,
        trafficLevel: "heavy",
      });

      const newHospCode = rej.incident.assignedHospital?.code;
      const newHospName = rej.incident.assignedHospital?.shortName || newHospCode;
      const newRoute = rej.reroute?.route || null;

      let nextCurrentLocation = state.currentLocation;
      let nextLiveLocation = state.liveLocation;

      if (newRoute) {
        const samples = sampleRouteCoordinates(newRoute, 4, 0.4);
        const targetPt = samples[samples.length - 1];
        if (targetPt) {
          await Emergency.updateOne(
            { incidentId: state.incidentId },
            {
              $set: {
                currentLocation: {
                  type: "Point",
                  coordinates: [targetPt.lng, targetPt.lat],
                },
              },
            }
          );
          nextCurrentLocation = { lat: targetPt.lat, lng: targetPt.lng };
          nextLiveLocation = buildLocationTelemetry({
            incidentId: state.incidentId,
            route: newRoute,
            pt: targetPt,
            destinationCode: newHospCode,
            destinationName: newHospName,
            phase: "en_route_rerouted",
          });
        }
      }

      return {
        detail: `${state.primaryHospitalName} rejected (excluded); auto-rerouted to ${newHospName} (${newHospCode}), new pre-alert sent (ETA ${rej.reroute?.preAlert?.etaMinutes ?? "?"} min — SIMULATED).`,
        patch: {
          reroutedHospitalCode: newHospCode,
          reroutedHospitalName: newHospName,
          activeRoute: newRoute,
          currentLocation: nextCurrentLocation,
          liveLocation: nextLiveLocation,
          status: "completed",
          completedAt: now,
        },
      };
    }

    default:
      throw createHttpError(400, `Unknown demo step key: ${stepKey}`);
  }
};

const executeNextDemoStep = async ({ runId, stepKey = null } = {}) => {
  const numericRunId = Number(runId);
  if (!Number.isInteger(numericRunId) || numericRunId <= 0) {
    throw createHttpError(400, "A valid positive integer runId is required.");
  }

  const currentDoc = await DemoState.findOne({ key: DEMO_KEY });
  if (!currentDoc || currentDoc.mode !== "step") {
    throw createHttpError(
      409,
      "No active step-driven demo run found. Start the demo first.",
      { code: "STALE_RUN_ID" }
    );
  }

  if (currentDoc.runId !== numericRunId) {
    throw createHttpError(
      409,
      `Demo run ${numericRunId} is no longer active (current runId is ${currentDoc.runId}).`,
      { code: "STALE_RUN_ID" }
    );
  }

  if (currentDoc.status === "completed") {
    return {
      skipped: true,
      reason: "already_completed",
      state: serializePersistentState(currentDoc),
    };
  }

  // If caller specified a stepKey that is already done, return idempotently
  if (stepKey) {
    const requested = currentDoc.steps.find((s) => s.key === stepKey);
    if (!requested) {
      throw createHttpError(400, `Unknown stepKey: ${stepKey}`);
    }
    if (requested.status === "done") {
      return {
        skipped: true,
        reason: "step_already_done",
        state: serializePersistentState(currentDoc),
      };
    }
  }

  const now = new Date();
  const lockExpired =
    !currentDoc.lockExpiresAt || currentDoc.lockExpiresAt.getTime() <= now.getTime();

  // Select the first unfinished step (pending, error for retry, or stale active)
  const targetStep = currentDoc.steps.find(
    (s) =>
      s.status === "pending" ||
      s.status === "error" ||
      (s.status === "active" && lockExpired)
  );

  if (!targetStep) {
    if (currentDoc.lockedStepKey && !lockExpired) {
      throw createHttpError(
        409,
        `Step "${currentDoc.lockedStepKey}" is already executing.`,
        { code: "STEP_IN_PROGRESS" }
      );
    }
    return {
      skipped: true,
      reason: "no_pending_steps",
      state: serializePersistentState(currentDoc),
    };
  }

  if (stepKey && stepKey !== targetStep.key) {
    throw createHttpError(
      409,
      `Expected next step "${targetStep.key}", received "${stepKey}".`,
      { code: "OUT_OF_ORDER_STEP" }
    );
  }

  // Atomic lock acquisition:
  // 1. Verifies active runId, step mode, and running/error status
  // 2. Verifies lock is unheld or expired
  // 3. Verifies target step is still eligible (pending/error, or active with expired lock — NEVER done)
  // 4. Writes a unique lockToken so expired workers cannot overwrite a newer owner
  const lockToken = crypto.randomBytes(16).toString("hex");
  const lockedDoc = await DemoState.findOneAndUpdate(
    {
      key: DEMO_KEY,
      runId: numericRunId,
      mode: "step",
      status: { $in: ["running", "error"] },
      $and: [
        {
          $or: [
            { lockedStepKey: null },
            { lockExpiresAt: null },
            { lockExpiresAt: { $lte: now } },
          ],
        },
        {
          $or: [
            {
              steps: {
                $elemMatch: {
                  key: targetStep.key,
                  status: { $in: ["pending", "error"] },
                },
              },
            },
            {
              lockExpiresAt: { $lte: now },
              steps: {
                $elemMatch: {
                  key: targetStep.key,
                  status: "active",
                },
              },
            },
            {
              lockExpiresAt: null,
              steps: {
                $elemMatch: {
                  key: targetStep.key,
                  status: "active",
                },
              },
            },
          ],
        },
      ],
    },
    {
      $set: {
        status: "running",
        error: null,
        lockedStepKey: targetStep.key,
        lockToken,
        lockExpiresAt: new Date(now.getTime() + STEP_LOCK_TTL_MS),
        "steps.$[s].status": "active",
        "steps.$[s].timestamp": now,
      },
    },
    {
      arrayFilters: [{ "s.key": targetStep.key }],
      returnDocument: "after",
    }
  );

  if (!lockedDoc) {
    const fresh = await DemoState.findOne({ key: DEMO_KEY });
    if (!fresh || fresh.runId !== numericRunId || fresh.status === "idle") {
      throw createHttpError(
        409,
        "Demo run was reset or superseded before step could start.",
        { code: "STALE_RUN_ID" }
      );
    }
    const freshTarget = fresh.steps.find((s) => s.key === targetStep.key);
    if (freshTarget && freshTarget.status === "done") {
      return {
        skipped: true,
        reason: "step_already_done",
        state: serializePersistentState(fresh),
      };
    }
    throw createHttpError(
      409,
      `Step "${fresh.lockedStepKey || targetStep.key}" is already in progress.`,
      { code: "STEP_IN_PROGRESS" }
    );
  }

  try {
    const { detail, patch } = await runSinglePersistentStep(
      targetStep.key,
      serializePersistentState(lockedDoc)
    );

    const finishedAt = new Date();
    const isFinalStep = targetStep.key === "reject_reroute";

    // Commit ONLY if runId, step key, lockToken, AND unexpired lock are still owned by this worker
    const savedDoc = await DemoState.findOneAndUpdate(
      {
        key: DEMO_KEY,
        runId: numericRunId,
        lockedStepKey: targetStep.key,
        lockToken,
        lockExpiresAt: { $gt: finishedAt },
      },
      {
        $set: {
          ...patch,
          status: isFinalStep ? "completed" : "running",
          ...(isFinalStep ? { completedAt: finishedAt } : {}),
          error: null,
          lockedStepKey: null,
          lockToken: null,
          lockExpiresAt: null,
          "steps.$[s].status": "done",
          "steps.$[s].detail": detail,
          "steps.$[s].timestamp": finishedAt,
        },
      },
      {
        arrayFilters: [{ "s.key": targetStep.key }],
        returnDocument: "after",
      }
    );

    if (!savedDoc) {
      throw createHttpError(
        409,
        "Demo lock expired, ownership changed, or run was reset while step was executing; result discarded.",
        { code: "LOCK_LOST_OR_STALE_RUN" }
      );
    }

    return {
      skipped: false,
      executedStep: targetStep.key,
      state: serializePersistentState(savedDoc),
    };
  } catch (err) {
    if (
      err.code === "STALE_RUN_ID" ||
      err.code === "LOCK_LOST_OR_STALE_RUN"
    ) {
      throw err;
    }

    const failedAt = new Date();
    // Never mark demo completed on error; persist failure and release lock only if still owned
    const errDoc = await DemoState.findOneAndUpdate(
      {
        key: DEMO_KEY,
        runId: numericRunId,
        lockedStepKey: targetStep.key,
        lockToken,
      },
      {
        $set: {
          status: "error",
          error: err.message,
          lockedStepKey: null,
          lockToken: null,
          lockExpiresAt: null,
          "steps.$[s].status": "error",
          "steps.$[s].detail": err.message,
          "steps.$[s].timestamp": failedAt,
        },
      },
      {
        arrayFilters: [{ "s.key": targetStep.key }],
        returnDocument: "after",
      }
    );

    if (!errDoc) {
      throw createHttpError(
        409,
        "Demo run was reset, superseded, or lock ownership changed while handling step failure.",
        { code: "LOCK_LOST_OR_STALE_RUN" }
      );
    }

    return {
      skipped: false,
      executedStep: targetStep.key,
      failed: true,
      error: err.message,
      state: serializePersistentState(errDoc),
    };
  }
};

const startDemo = async (options = {}) => {
  const mode =
    options.mode === "step" || options.mode === "socket"
      ? options.mode
      : process.env.VERCEL
        ? "step"
        : "socket";

  if (mode === "step") {
    return startStepDrivenDemo();
  }

  // Existing local Socket.IO execution path (unchanged)
  activeRunCounter += 1;
  const runId = activeRunCounter;
  demoState = createInitialState();
  demoState.mode = "socket";
  demoState.status = "running";
  demoState.runId = runId;
  demoState.startedAt = new Date().toISOString();

  const snapshot = publishState();
  runDemoSequence(runId, options);
  return snapshot;
};

const resetDemo = async () => {
  // Invalidate any local Socket.IO run immediately
  activeRunCounter += 1;
  demoState = createInitialState();

  // Atomically invalidate any active persistent step-driven run in MongoDB
  let persistedSnapshot = null;
  let removedIncidents = 0;
  if (isDbConnected()) {
    const resetDoc = await upsertSingleton({
      $inc: { runId: 1 },
      $set: {
        mode: "idle",
        status: "idle",
        simulated: true,
        disclaimer: DEMO_DISCLAIMER,
        scenario: createInitialState().scenario,
        lockedStepKey: null,
        lockToken: null,
        lockExpiresAt: null,
        incidentId: null,
        primaryHospitalCode: null,
        primaryHospitalName: null,
        reroutedHospitalCode: null,
        reroutedHospitalName: null,
        currentLocation: null,
        liveLocation: null,
        activeRoute: null,
        recommendations: null,
        startedAt: null,
        completedAt: null,
        error: null,
        steps: createInitialSteps(),
      },
    });
    persistedSnapshot = serializePersistentState(resetDoc);

    // Guard incident cleanup so a newer concurrent Start never loses its incident
    const latest = await DemoState.findOne({ key: DEMO_KEY }).select("runId");
    if (latest && latest.runId === resetDoc.runId) {
      removedIncidents = await cleanupDemoIncidents();
    }
  } else {
    removedIncidents = await cleanupDemoIncidents();
  }

  const snapshot = persistedSnapshot || publishState();
  emitDemoUpdate(snapshot);
  emitEmergencyStatus(null, {
    event: "demo:reset",
    removedIncidents,
    simulated: true,
    updatedAt: new Date().toISOString(),
  });
  return { removedIncidents, state: snapshot };
};

module.exports = {
  DEMO_AMBULANCE_ID,
  DEMO_ORIGIN,
  STEP_DEFINITIONS,
  startDemo,
  executeNextDemoStep,
  resetDemo,
  getDemoStatus,
};
