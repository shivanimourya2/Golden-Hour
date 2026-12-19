import { io } from "socket.io-client";
import { API_BASE } from "./api";

export function isSocketEnabled() {
  const flag = import.meta.env.VITE_ENABLE_SOCKET;
  if (typeof flag === "string" && flag.trim() !== "") {
    return flag.trim().toLowerCase() === "true";
  }
  // Default: enabled in local dev on persistent Node server, disabled in serverless prod builds
  return !import.meta.env.PROD;
}

const SOCKET_URL =
  API_BASE || (typeof window !== "undefined" ? window.location.origin : "");

let socketInstance = null;

export function getSocket() {
  if (!isSocketEnabled() || !SOCKET_URL) {
    return null;
  }
  if (!socketInstance) {
    socketInstance = io(SOCKET_URL, {
      autoConnect: true,
      transports: ["websocket", "polling"],
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
    });
  }
  return socketInstance;
}
