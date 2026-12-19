
const http = require("http");
const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");

dotenv.config();

const { connectDB, disconnectDB } = require("./config/db");
const healthRoutes = require("./routes/healthRoutes");
const hospitalRoutes = require("./routes/hospitalRoutes");
const routingRoutes = require("./routes/routingRoutes");
const matchingRoutes = require("./routes/matchingRoutes");
const emergencyRoutes = require("./routes/emergencyRoutes");
const demoRoutes = require("./routes/demoRoutes");
const { notFoundHandler, errorHandler } = require("./middleware/errorHandler");
const { initSocket, closeSocket } = require("./sockets/socketServer");
const {
  startReadinessSimulator,
  stopReadinessSimulator,
} = require("./simulator/readinessSimulator");

const app = express();
let httpServer = null;

const PRODUCTION_CLIENT_ORIGINS = [
  "https://frontend-alpha-indol-z3j1ot2tmu.vercel.app",
];
const DEV_CLIENT_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

const normalizeOrigin = (value) =>
  String(value || "")
    .trim()
    .replace(/\/+$/, "");

const configuredOrigins = (process.env.CLIENT_URL || "")
  .split(",")
  .map(normalizeOrigin)
  .filter(Boolean);

const allowedOrigins = Array.from(
  new Set([
    ...configuredOrigins,
    ...PRODUCTION_CLIENT_ORIGINS,
    ...(process.env.NODE_ENV !== "production" ? DEV_CLIENT_ORIGINS : []),
  ])
);

app.disable("x-powered-by");

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      const err = new Error(`CORS blocked for origin: ${origin}`);
      err.statusCode = 403;
      return callback(err);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "Golden Hour backend is running!",
  });
});

app.use("/api/health", healthRoutes);

const ensureDatabaseConnection = async (req, res, next) => {
  try {
    await connectDB();
    return next();
  } catch (err) {
    return next(err);
  }
};

app.use("/api/hospitals", ensureDatabaseConnection, hospitalRoutes);
app.use("/api/routing", ensureDatabaseConnection, routingRoutes);
app.use(
  "/api/matching",
  (req, res, next) =>
    req.method === "GET" && req.path === "/profiles"
      ? next()
      : ensureDatabaseConnection(req, res, next),
  matchingRoutes
);
app.use("/api/emergencies", ensureDatabaseConnection, emergencyRoutes);
app.use("/api/demo", ensureDatabaseConnection, demoRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

const PORT = Number(process.env.PORT) || 5000;

let isListening = false;

const shutdown = async (signal, exitCode = 0) => {
  console.log(`\n${signal} received. Shutting down gracefully...`);
  try {
    stopReadinessSimulator();
    await closeSocket();
    if (httpServer && isListening) {
      await new Promise((resolve) => httpServer.close(resolve));
      isListening = false;
      console.log("HTTP server closed.");
    }
    await disconnectDB();
    process.exit(exitCode);
  } catch (err) {
    console.error("Error during shutdown:", err.message);
    process.exit(1);
  }
};

const startServer = async () => {
  try {
    await connectDB();
    httpServer = http.createServer(app);
    initSocket(httpServer, allowedOrigins);
    await new Promise((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(PORT, () => {
        httpServer.removeListener("error", reject);
        isListening = true;
        console.log(`Golden Hour server running on port ${PORT}`);
        resolve();
      });
    });
    startReadinessSimulator();
  } catch (err) {
    console.error(`Server failed to start: ${err.message}`);
    process.exit(1);
  }
};

if (require.main === module) {
  process.on("SIGINT", () => shutdown("SIGINT", 0));
  process.on("SIGTERM", () => shutdown("SIGTERM", 0));
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled Rejection:", err);
    shutdown("unhandledRejection", 1);
  });
  process.on("uncaughtException", (err) => {
    console.error("Uncaught Exception:", err);
    shutdown("uncaughtException", 1);
  });
  startServer();
}

module.exports = app;
