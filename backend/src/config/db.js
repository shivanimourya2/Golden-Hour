const mongoose = require("mongoose");

const CONNECTION_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

const DEFAULT_DB_NAME = "golden-hour";

const getDbName = () => {
  const configured = (process.env.MONGO_DB_NAME || "").trim();
  return configured || DEFAULT_DB_NAME;
};

let listenersRegistered = false;
let connectionPromise = null;

const getDbStatus = () => {
  const code = mongoose.connection.readyState;
  return {
    code,
    state: CONNECTION_STATES[code] || "unknown",
  };
};

const connectDB = async () => {
  const mongoUri = process.env.MONGO_URI;

  if (!mongoUri) {
    console.warn("MONGO_URI is not set. Skipping MongoDB connection.");
    return null;
  }

  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (connectionPromise) {
    return connectionPromise;
  }

  if (!listenersRegistered) {
    mongoose.connection.on("error", (err) => {
      console.error(`MongoDB connection error: ${err.message}`);
    });

    mongoose.connection.on("disconnected", () => {
      console.warn("MongoDB disconnected.");
      connectionPromise = null;
    });

    listenersRegistered = true;
  }

  const dbName = getDbName();

  connectionPromise = mongoose
    .connect(mongoUri, {
      dbName,
      serverSelectionTimeoutMS: 5000,
    })
    .then((conn) => {
      console.log(
        `MongoDB connected — host: ${conn.connection.host}, database: ${conn.connection.name}`
      );
      return conn;
    })
    .catch((err) => {
      connectionPromise = null;
      console.error(`Failed to connect to MongoDB: ${err.message}`);
      throw err;
    });

  return connectionPromise;
};

const disconnectDB = async () => {
  connectionPromise = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
};

module.exports = { connectDB, disconnectDB, getDbStatus, getDbName };
