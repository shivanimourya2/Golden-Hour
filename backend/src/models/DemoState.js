const mongoose = require("mongoose");

const demoStepSchema = new mongoose.Schema(
  {
    index: { type: Number, required: true },
    key: { type: String, required: true },
    label: { type: String, required: true },
    status: {
      type: String,
      enum: ["pending", "active", "done", "error"],
      default: "pending",
    },
    detail: { type: String, default: "" },
    timestamp: { type: Date, default: null },
  },
  { _id: false }
);

const demoStateSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "active",
    },
    mode: {
      type: String,
      enum: ["idle", "socket", "step"],
      default: "idle",
    },
    status: {
      type: String,
      enum: ["idle", "running", "completed", "error"],
      default: "idle",
    },
    simulated: {
      type: Boolean,
      default: true,
    },
    disclaimer: {
      type: String,
      default: "",
    },
    scenario: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    runId: {
      type: Number,
      default: 0,
    },
    lockedStepKey: {
      type: String,
      default: null,
    },
    lockToken: {
      type: String,
      default: null,
    },
    lockExpiresAt: {
      type: Date,
      default: null,
    },
    incidentId: {
      type: String,
      default: null,
    },
    primaryHospitalCode: {
      type: String,
      default: null,
    },
    primaryHospitalName: {
      type: String,
      default: null,
    },
    reroutedHospitalCode: {
      type: String,
      default: null,
    },
    reroutedHospitalName: {
      type: String,
      default: null,
    },
    currentLocation: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    liveLocation: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    activeRoute: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    recommendations: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    error: {
      type: String,
      default: null,
    },
    steps: {
      type: [demoStepSchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

const DemoState = mongoose.model("DemoState", demoStateSchema);

module.exports = DemoState;
