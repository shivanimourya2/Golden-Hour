const {
  startDemo,
  executeNextDemoStep,
  resetDemo,
  getDemoStatus,
} = require("../simulator/demoScenario");

const fetchDemoStatus = async (req, res) => {
  const state = await getDemoStatus({ mode: req.query.mode });
  res.status(200).json({
    success: true,
    data: state,
  });
};

const triggerStartDemo = async (req, res) => {
  const { stepDelayMs, moveDelayMs, mode } = req.body || {};
  const state = await startDemo({
    mode,
    stepDelayMs: Number.isFinite(stepDelayMs)
      ? Math.max(200, Math.min(5000, stepDelayMs))
      : 1500,
    moveDelayMs: Number.isFinite(moveDelayMs)
      ? Math.max(150, Math.min(3000, moveDelayMs))
      : 800,
  });
  res.status(202).json({
    success: true,
    message:
      state.mode === "step"
        ? "SIMULATED Ghatkopar cardiac demo initialized (step-driven REST mode)."
        : "SIMULATED Ghatkopar cardiac demo started.",
    data: state,
  });
};

const triggerDemoStep = async (req, res) => {
  const { runId, stepKey } = req.body || {};
  const result = await executeNextDemoStep({ runId, stepKey });

  if (result.failed) {
    return res.status(500).json({
      success: false,
      message: result.error,
      executedStep: result.executedStep,
      data: result.state,
    });
  }

  return res.status(200).json({
    success: true,
    skipped: Boolean(result.skipped),
    reason: result.reason || null,
    executedStep: result.executedStep || null,
    data: result.state,
  });
};

const triggerResetDemo = async (req, res) => {
  const result = await resetDemo();
  res.status(200).json({
    success: true,
    message: `Demo reset cleanly (${result.removedIncidents} simulated incident(s) removed).`,
    data: result.state,
  });
};

module.exports = {
  fetchDemoStatus,
  triggerStartDemo,
  triggerDemoStep,
  triggerResetDemo,
};
