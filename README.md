<div align="center">
 
# 🚑 Golden Hour
 
### Ambulance Routing & Hospital Pre-Alert System for Mumbai
 
**The first 60 minutes decide whether a patient lives. Golden Hour makes sure the ambulance drives to the *right* hospital the first time, and that the hospital is ready before it arrives.**
 
[![Live Demo](https://img.shields.io/badge/Live%20Demo-Open-red?style=for-the-badge)](https://frontend-alpha-indol-z3j1ot2tmu.vercel.app/)
[![Hackathon](https://img.shields.io/badge/Singularity%202.0-PS--01-blue?style=for-the-badge)](#)
[![Stack](https://img.shields.io/badge/Stack-MERN%20%2B%20Socket.IO-green?style=for-the-badge)](#technology-stack)
 
[Live Demo](https://frontend-alpha-indol-z3j1ot2tmu.vercel.app/) · [Source Code](https://github.com/shivanimourya2/Golden-Hour) · [How It Works](#how-it-works) · [Run Locally](#quick-start)
 
</div>
<!--
  TIP: add screenshots here before submitting, for example:
  ![Dispatcher dashboard](docs/screenshots/dispatcher.png)
  ![Controlled demo](docs/screenshots/demo.png)
-->
 
---
 
## The Problem
 
In a cardiac, stroke, or trauma emergency, every minute of delay costs outcomes. In Mumbai, an ambulance crew often has to guess which hospital to go to:
 
- The nearest hospital may have **no ICU bed, no ventilator, or no on-duty specialist**.
- A patient turned away at the door means **a second trip through traffic** and lost minutes.
- Hospitals usually receive **no warning**, so staff and bays aren't prepared when the patient arrives.
 
## The Solution
 
Golden Hour is an emergency coordination prototype that:
 
1. **Registers** an emergency using only the minimal clinical information needed for triage.
2. **Checks hospital readiness**: beds, ventilators, specialists, blood stock, and how fresh that data is.
3. **Ranks the top 3 hospitals** with a transparent, explainable score instead of a black-box answer.
4. **Calculates route and ETA**, with traffic adjustment clearly labelled as simulated.
5. **Sends a real-time pre-alert** to the chosen hospital.
6. **Handles rejection**: if a hospital declines, the ambulance is rerouted to the next best eligible hospital, and the old alert is marked superseded.
 
---
 
## Key Features
 
| Feature | What it does |
|---|---|
| **Explainable hospital ranking** | Each recommendation comes with a score, the reasons it ranked well, warnings, and the hospitals that were *excluded* and why. |
| **Clinical requirement profiles** | Configurable requirements and scoring weights for six emergency types: cardiac, stroke, trauma, burn, pediatric, respiratory. |
| **Data freshness awareness** | Hospital data older than a configurable threshold is flagged **stale** so it isn't trusted blindly. |
| **Real-time pre-alerts** | Socket.IO rooms push alerts to the target hospital and updates to the dispatcher. |
| **Reject and reroute workflow** | Hospitals acknowledge or reject (with a required reason). Auto-reroute picks the next eligible hospital. |
| **Full audit timeline** | Every incident keeps a chronological history of registration, dispatch, acknowledgement, rejection, and reroute. |
| **Three role views** | Dispatcher, Ambulance Crew, and Hospital dashboards in one app. |
| **Offline-aware crew view** | The ambulance view shows the last-known destination when the network drops. |
| **Controlled demo simulation** | An 8-step scripted scenario (below) that walks judges through the whole workflow. |
| **Privacy by design** | The schema accepts no names, phone numbers, addresses, or ID numbers. |
 
---
 
## How It Works
 
```text
   ┌────────────┐    1. register emergency     ┌──────────────────────┐
   │ Dispatcher │ ───────────────────────────▶ │   Express REST API   │
   └────────────┘                              │                      │
          ▲                                    │  Matching engine     │
          │ live status                        │  (eligibility +      │
          │ (Socket.IO)                        │   weighted scoring)  │
   ┌────────────┐    2. top 3 + reasons        │                      │
   │  Ambulance │ ◀─────────────────────────── │  Routing service     │──▶ OSRM
   │    crew    │                              │  (+ Haversine        │    (fallback if
   └────────────┘                              │   fallback)          │     unreachable)
                                               └──────────┬───────────┘
   ┌────────────┐    3. prealert:new                      │
   │  Hospital  │ ◀───────────────────────────────────────┤  Mongoose
   │  dashboard │ ── 4. acknowledge / reject ────────────▶│
   └────────────┘      (reject → auto reroute)            ▼
                                                  ┌──────────────────┐
                                                  │  MongoDB Atlas   │
                                                  │  (golden-hour)   │
                                                  └──────────────────┘
```
 
### Matching logic
 
1. **Filter** hospitals that cannot treat the emergency (missing capability, no required beds, ER not accepting, and so on).
2. **Score** the remaining hospitals on clinical fit, resource availability, specialists, travel time, and data freshness, using weights defined in `backend/src/config/clinicalRequirements.js`.
3. **Return the top 3** along with reasons, warnings, and the excluded hospitals with exclusion reasons.
 
### Controlled demo scenario
 
A simulated cardiac emergency in **Ghatkopar East** runs through eight steps:
 
| # | Step |
|---|---|
| 1 | Emergency Registration |
| 2 | Hospital Readiness Check |
| 3 | Explainable Hospital Ranking |
| 4 | Route & ETA Calculation |
| 5 | Hospital Pre-Alert |
| 6 | Hospital Acknowledgement |
| 7 | Ambulance Movement Simulation |
| 8 | Hospital Rejection & Rerouting |
 
The scenario needs at least **2 eligible cardiac hospitals** in the database to demonstrate rejection and rerouting, so seed the database first.
 
---
 
## Real vs. Simulated Data
 
Golden Hour never presents mock data as live hospital or traffic feeds. The UI shows a prototype notice, and simulated values are tagged in the data (`isSimulatedData: true`).
 
| Data | Classification | Details |
|---|---|---|
| Hospital names and coordinates (25 Mumbai hospitals) | **Real reference data** | Public locations across South, Central, Western, and Eastern Mumbai. |
| Road geometry, distance, base travel time | **Real (OSRM)** | From OSRM `route/v1/driving`. Falls back to Haversine × 1.35 if OSRM is unreachable. |
| ICU beds, emergency beds, ventilators | **Simulated** | Seeded, then adjusted periodically by a `node-cron` job. |
| Specialists, blood availability, ER acceptance | **Simulated** | Placeholder prototype values, not live hospital capacity. |
| Traffic congestion | **Simulated** | OSRM provides no live traffic. A time-of-day (IST) profile is applied and labelled `isSimulated: true`, `liveTrafficAvailable: false`. |
| Patient information | **Synthetic / minimal** | Only triage fields; no personal identifiers are accepted. |
 
---
 
## Technology Stack
 
| Layer | Technologies |
|---|---|
| **Frontend** | React 19, Vite, Leaflet (map), Socket.IO client, lucide-react |
| **Backend** | Node.js, Express 5, Mongoose, `node-cron`, `cors`, `dotenv` |
| **Real-time** | Socket.IO with hospital and emergency rooms |
| **Database** | MongoDB Atlas, with `2dsphere` geospatial indexes |
| **Routing** | OSRM public API with Haversine fallback |
| **Testing** | Node.js built-in test runner (`node:test`) |
| **Hosting** | Vercel (frontend) |
 
---
 
## Project Structure
 
```text
Golden-Hour/
├── backend/
│   ├── .env.example
│   └── src/
│       ├── config/          # db.js, clinicalRequirements.js (profiles & weights)
│       ├── controllers/     # health, hospitals, routing, matching, emergencies, demo
│       ├── middleware/      # 404 + centralized error handler
│       ├── models/          # Hospital.js, Emergency.js
│       ├── routes/          # Express route definitions
│       ├── services/        # matching, routing, readiness, emergency workflow
│       ├── simulator/       # readinessSimulator.js (cron), demoScenario.js
│       ├── sockets/         # Socket.IO server and room-scoped emitters
│       ├── tests/           # matching engine unit tests
│       ├── seed.js          # idempotent seed for 25 Mumbai hospitals
│       └── server.js        # HTTP + Socket.IO + simulator entry point
├── Frontend/
│   ├── .env.example
│   └── src/
│       ├── components/      # DemoControlPanel, MumbaiMap, Header, ToastStack, ...
│       ├── context/         # shared app state and live updates
│       ├── pages/           # Dispatcher, Ambulance, Hospital dashboards
│       └── services/        # api.js, socket.js
└── README.md
```
 
---
 
## Quick Start
 
### Prerequisites
 
- Node.js 18 or newer
- A MongoDB database: local MongoDB, or a MongoDB Atlas connection string
 
### 1. Clone and install
 
```bash
git clone https://github.com/shivanimourya2/Golden-Hour.git
cd Golden-Hour
 
cd backend && npm install
cd ../Frontend && npm install
```
 
*(On Windows PowerShell, if `npm.ps1` is blocked by execution policy, use `npm.cmd`.)*
 
### 2. Configure the backend
 
```bash
cd backend
cp .env.example .env
```
 
Edit `backend/.env`. Put your real connection string here and **never commit this file**.
 
### 3. Seed the 25 hospitals
 
```bash
node src/seed.js
```
 
The seed is idempotent: it upserts by hospital `code`, so running it again updates records and never creates duplicates. The first run should report 25 inserted; a rerun reports 25 updated.
 
### 4. Start the backend
 
```bash
npm run dev      # development, auto-reload
# or
npm start        # production
```
 
The API runs at `http://localhost:5000`. Socket.IO and the readiness simulator start with the server.
 
### 5. Start the frontend
 
```bash
cd ../Frontend
cp .env.example .env
npm run dev
```
 
Open `http://localhost:5173`, then click **Run Demo** in the *Controlled Demo Simulation* panel.
 
### 6. Run the tests
 
```bash
cd backend
node --test src/tests/hospitalMatching.test.js
```
 
---
 
## Environment Variables
 
### Backend (`backend/.env`)
 
| Variable | Example | Description |
|---|---|---|
| `MONGO_URI` | *(your Atlas or local URI)* | MongoDB connection string. Keep it secret. |
| `MONGO_DB_NAME` | `golden-hour` | Database used by both the API and the seed script. Overrides any name in the URI, so projects sharing a cluster stay separate. |
| `PORT` | `5000` | HTTP and Socket.IO port |
| `NODE_ENV` | `development` | Hides error stack traces when `production` |
| `CLIENT_URL` | `http://localhost:5173` | Comma-separated allowed CORS origins |
| `ENABLE_SIMULATOR` | `true` | Enables the `node-cron` readiness simulator |
| `SIMULATOR_CRON` | `*/30 * * * * *` | 6-field cron expression for simulated updates |
| `STALE_THRESHOLD_MINUTES` | `5` | Age after which hospital data is flagged stale |
| `OSRM_BASE_URL` | `https://router.project-osrm.org` | Routing server |
| `OSRM_TIMEOUT_MS` | `5000` | Timeout before Haversine fallback |
 
### Frontend (`Frontend/.env`)
 
| Variable | Example | Description |
|---|---|---|
| `VITE_API_BASE_URL` | `http://localhost:5000` | Backend base URL |
| `VITE_ENABLE_SOCKET` | `true` | Enables the live Socket.IO connection |
 
---
 
## API Reference
 
### Health
 
| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/` | Liveness message |
| `GET` | `/api/health` | Service status, uptime, MongoDB connection state |
 
### Hospitals & readiness
 
| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/hospitals` | List hospitals with freshness indicators (`?zone=&status=&stale=`) |
| `GET` | `/api/hospitals/:idOrCode` | One hospital by `_id` or code (e.g. `MUM-KEM-012`) |
| `PATCH` | `/api/hospitals/:idOrCode/capacity` | Update capacity and broadcast `capacity:update` |
 
### Routing & matching
 
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/routing/route` | Route geometry, distance, and ETA (simulated traffic adjustment labelled) |
| `GET` | `/api/matching/profiles` | Clinical requirements and scoring weights |
| `POST` | `/api/matching/recommend` | Top 3 eligible hospitals with scores, reasons, warnings, exclusions |
 
### Emergencies & pre-alerts
 
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/emergencies` | Register an incident and match hospitals (optional `autoDispatch`) |
| `GET` | `/api/emergencies` | List incidents (`?status=&emergencyType=&ambulanceId=`) |
| `GET` | `/api/emergencies/:incidentId` | Incident details |
| `GET` | `/api/emergencies/:incidentId/history` | Audit timeline and pre-alert history |
| `POST` | `/api/emergencies/:incidentId/dispatch` | Dispatch to a hospital and emit `prealert:new` |
| `POST` | `/api/emergencies/:incidentId/acknowledge` | Hospital acknowledges (optional `assignedBay`) |
| `POST` | `/api/emergencies/:incidentId/reject` | Hospital rejects with required `reason` (`autoReroute: true` supported) |
| `POST` | `/api/emergencies/:incidentId/reroute` | Reroute to an alternate hospital; previous alert becomes `superseded` |
| `PATCH` | `/api/emergencies/:incidentId/status` | Move to `arrived`, `handover_complete`, or `cancelled` |
| `GET` | `/api/emergencies/hospital/:hospitalIdOrCode/prealerts` | A hospital's pre-alerts (`?status=`) |
 
### Demo
 
| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/demo/status` | Current demo progress |
| `POST` | `/api/demo/start` | Start the controlled demo |
| `POST` | `/api/demo/reset` | Reset the demo |
 
### Socket.IO events
 
| Direction | Event | Purpose |
|---|---|---|
| Client → Server | `join:hospital` (`code`) | Subscribe to a hospital room |
| Client → Server | `join:emergency` (`incidentId`) | Subscribe to an incident room |
| Server → All | `capacity:update` | Simulated or manual capacity change |
| Server → Rooms | `prealert:new` | New pre-alert dispatched |
| Server → Rooms | `prealert:updated` | Acknowledged, rejected, superseded, completed, or cancelled |
| Server → All / Room | `emergency:status` / `emergency:update` | Non-patient incident status for dispatch monitoring |
 
---
### Author
**Shivani Mourya**