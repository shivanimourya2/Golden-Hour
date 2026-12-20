const PRODUCTION_API_BASE = "https://backend-one-kappa-56.vercel.app";

function normalizeBaseUrl(raw) {
  return String(raw || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/i, "");
}

function resolveApiBase() {
  const configured = normalizeBaseUrl(import.meta.env.VITE_API_BASE_URL);
  if (configured) {
    // Prevent accidental production builds from pointing at localhost
    if (
      import.meta.env.PROD &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configured)
    ) {
      return PRODUCTION_API_BASE;
    }
    return configured;
  }
  return import.meta.env.PROD ? PRODUCTION_API_BASE : "";
}

export const API_BASE = resolveApiBase();

function normalizePath(path) {
  const withLeadingSlash = path.startsWith("/") ? path : `/${path}`;
  return withLeadingSlash.replace(/^\/api\/api(\/|$)/i, "/api$1");
}

async function request(path, options = {}) {
  const url = `${API_BASE}${normalizePath(path)}`;
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };

  const response = await fetch(url, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json")
    ? await response.json()
    : { success: false, message: await response.text() };

  if (!response.ok || data?.success === false) {
    const err = new Error(data?.message || `Request failed (${response.status})`);
    err.status = response.status;
    err.data = data;
    throw err;
  }

  return data;
}

export const api = {
  getHealth: () => request("/api/health"),

  // Hospitals & capacity
  getHospitals: (params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== "")
    ).toString();
    return request(`/api/hospitals${qs ? `?${qs}` : ""}`);
  },
  getHospital: (idOrCode) => request(`/api/hospitals/${encodeURIComponent(idOrCode)}`),
  updateHospitalCapacity: (idOrCode, payload) =>
    request(`/api/hospitals/${encodeURIComponent(idOrCode)}/capacity`, {
      method: "PATCH",
      body: payload,
    }),

  // Routing & matching
  getRoute: (payload) =>
    request("/api/routing/route", { method: "POST", body: payload }),
  getMatchingProfiles: () => request("/api/matching/profiles"),
  recommendHospitals: (payload) =>
    request("/api/matching/recommend", { method: "POST", body: payload }),

  // Emergencies & pre-alerts
  createEmergency: (payload) =>
    request("/api/emergencies", { method: "POST", body: payload }),
  listEmergencies: (params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== "")
    ).toString();
    return request(`/api/emergencies${qs ? `?${qs}` : ""}`);
  },
  getEmergency: (incidentId) =>
    request(`/api/emergencies/${encodeURIComponent(incidentId)}`),
  getEmergencyHistory: (incidentId) =>
    request(`/api/emergencies/${encodeURIComponent(incidentId)}/history`),
  dispatchEmergency: (incidentId, payload) =>
    request(`/api/emergencies/${encodeURIComponent(incidentId)}/dispatch`, {
      method: "POST",
      body: payload,
    }),
  acknowledgePreAlert: (incidentId, payload) =>
    request(`/api/emergencies/${encodeURIComponent(incidentId)}/acknowledge`, {
      method: "POST",
      body: payload,
    }),
  rejectPreAlert: (incidentId, payload) =>
    request(`/api/emergencies/${encodeURIComponent(incidentId)}/reject`, {
      method: "POST",
      body: payload,
    }),
  rerouteEmergency: (incidentId, payload) =>
    request(`/api/emergencies/${encodeURIComponent(incidentId)}/reroute`, {
      method: "POST",
      body: payload,
    }),
  updateEmergencyStatus: (incidentId, payload) =>
    request(`/api/emergencies/${encodeURIComponent(incidentId)}/status`, {
      method: "PATCH",
      body: payload,
    }),
  getHospitalPreAlerts: (hospitalCode, status) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    return request(
      `/api/emergencies/hospital/${encodeURIComponent(hospitalCode)}/prealerts${qs}`
    );
  },

  // Controlled Demo Simulation
  getDemoStatus: (mode) => {
    const qs = mode ? `?mode=${encodeURIComponent(mode)}` : "";
    return request(`/api/demo/status${qs}`);
  },
  startDemo: (payload = {}) =>
    request("/api/demo/start", { method: "POST", body: payload }),
  executeDemoStep: (payload) =>
    request("/api/demo/step", { method: "POST", body: payload }),
  resetDemo: () => request("/api/demo/reset", { method: "POST" }),
};
