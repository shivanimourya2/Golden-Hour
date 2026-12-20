const express = require("express");
const {
  fetchDemoStatus,
  triggerStartDemo,
  triggerDemoStep,
  triggerResetDemo,
} = require("../controllers/demoController");

const router = express.Router();

router.get("/status", fetchDemoStatus);
router.post("/start", triggerStartDemo);
router.post("/step", triggerDemoStep);
router.post("/reset", triggerResetDemo);

module.exports = router;
