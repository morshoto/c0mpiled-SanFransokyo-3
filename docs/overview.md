# ORBIT FOUNDRY — Product Overview

## 1. Product Concept

### What We Are Building
**ORBIT FOUNDRY** is an autonomous operations and verified recovery platform for a **Lunar Edge & Power Outpost**—the on-site compute, optical/RF relay, thermal, and power infrastructure that keeps Artemis-era lunar surface operations running.

Instead of trying to compete with terrestrial cloud GPUs for Earth workloads, the outpost delivers **mission-critical lunar edge compute** directly beside surface robotics, landing radar, farside science instruments, habitat life support, and deep-space optical relays. When a physical fault strikes (such as a micrometeoroid impact degrading a cooling pump), ORBIT FOUNDRY's isolated **Software Factory** compiles field evidence into a typed recovery runbook, validates it in an isolated deterministic twin sandbox across perturbation cases, enforces independent review, and authorizes an autonomous 4-rover crew to hot-swap the failed Field Replaceable Unit (FRU) without risking habitat life-support power.

### Why Moon? Why Edge? (Why Earth Cloud Cannot Substitute)
Placing generic Earth-facing GPUs on the Moon fails basic physics and economics: radiation and 3–5 year hardware refresh cycles impose steep launch/replacement costs, vacuum prevents convective cooling, and a ~2.6-second Earth–Moon round-trip latency breaks interactive terrestrial workloads.

ORBIT FOUNDRY exists for workloads bound by **lunar data gravity and physical latency** where Earth cloud is physically unusable:

- **Real-time surface autonomy (`2.6 s` Earth RTT barrier)**: Ice-mining rover fleets, shadowed-crater prospecting meshes, and terminal descent hazard radar require sub-50 ms closed-loop LiDAR/radar inference on site.
- **Downlink bandwidth bottleneck**: Farside radio telescope arrays and multi-sensor surface campaigns generate raw data volumes orders of magnitude wider than Earth–Moon RF/optical downlinks; edge correlation and compression must happen locally.
- **Life-support and ISRU continuity**: Habitat environmental control and regolith oxygen-extraction (ISRU) plants must remain autonomous through Earth-link blackouts and solar-event disruptions.

### Solving the 5-Year Hardware Lifecycle & Replacement Economics
A core objection to lunar infrastructure is maintenance CapEx: compute and thermal hardware wears out or must be refreshed every 3–5 years, and dispatching human astronauts or re-launching entire monolithic spacecraft destroys unit economics.

ORBIT FOUNDRY turns that exact constraint into its core value proposition:

1. **High-value, non-commoditized workloads**: Mission-critical lunar edge compute and relay capacity prices on mission continuity ($18 / unit-hour with $12 / unit-hour SLA outage credits), not commodity Earth cloud spot rates.
2. **Modular FRU hot-swapping by autonomous rovers**: Pre-positioned spare cartridges (`FRU Parts Depot`) are transported and swapped locally by `CARGO` and `THERMAL` rovers while `GRID` isolates the faulted loop and protects habitat power on a dedicated reserve bus.
3. **Sub-hour payback on autonomous recovery**: Replacing a $4,800 cooling-pump FRU cartridge restores 181 units of affected lunar edge capacity (~$4,715/hr of avoided revenue loss and mission SLA penalties in the reference scenario), paying back the spare module in **~61 minutes** and avoiding **~$113K in 24-hour outage loss** (~23.6× the FRU cost).

### Target Experience & Feeling
Operators experience a calm, high-trust mission control console—combining a real-time 3D lunar surface & orbital globe view with Cloud Monitoring-grade telemetry and an auditable Software Factory drawer. Every autonomous action is grounded in physical conservation laws, cryptographic plan/report hashes, and transparent financial impact.

### Core Value Proposition
- **Zero-human-EVA fault recovery**: Autonomous 4-rover execution (`GRID`, `THERMAL`, `CARGO`, `INSPECTOR`) across real travel distances, road leases, and worksite safety locks.
- **Verified Software Factory**: Untrusted AI drafts never touch hardware directly. Every runbook is schema-validated, dry-run in an isolated twin Worker across nominal + delayed-part + closed-road perturbations, and signed off by an independent `REVIEWER`.
- **Measurable business & mission protection**: Side-by-side comparison against a protection-only baseline quantifies outage seconds saved, 24-hour avoided outage loss, and FRU payback time from the exact same simulation seed.

## 2. User Experience & Screens

### World / Game View (3D Operations)
- **Lunar Globe & Surface Zoom**: Starts on an interactive Moon globe featuring five lunar edge sites (Kepler Campus, Tranquility Yard, Copernicus Works, Shackleton Outpost, Crisium Relay) and zooms smoothly into the 32 × 32 cell (8 m/cell) live outpost.
- **Live Systems & Layers**: WebGPU (with WebGL2 fallback) renders solar arrays, battery banks, Grid Control switchboard, Edge Node A/B, cooling pumps, radiators, Optical Relays, FRU Parts Depot, Kepler Habitat, and four specialized rovers with live work indicators and Surface / Power / Heat overlays.

### Executive Dashboard (Business & Telemetry)
- **Service Health & SLO Strip**: Real-time delivery, 99% SLO availability & error budget burn, peak edge node temperature, grid load headroom, and combined battery SoC.
- **Synchronized Time-Series Charts**: Correlated charts for edge compute delivery, thermal envelope, power balance, fulfillment, battery reserve, and cumulative revenue/costs with incident/throttle/approval/recovery annotations.
- **Financial Ledger & FRU Payback**: Tracks booked revenue, installed FRU spare parts, operating expenses, mission SLA credits, annual run-rate, 24-hour avoided outage loss, and FRU payback minutes.
- **Active Lunar Edge Missions**: Lists every active surface/deep-space mission workload alongside its Earth-link physical constraint (`2.6s RTT`, downlink limit, blackout autonomy) and live SLA fulfillment.

### Screen Synchronization & Controls
- Single authoritative simulation stream (`orbit.v1` WebSocket over Cloudflare Durable Object) drives World, Dashboard, Software Factory drawer, and Diagnostics drawer simultaneously.
- Supports `LIVE AI` (six independent OpenAI Managed Agents + Decisions evidence), `RULES` (deterministic local decision engine through the same command & review boundary), and `REPLAY` (hash-verified playback of recorded commands), with `Pause`, `1×`, `2×`, and `Reset` controls.

### User Journey & Key Scenarios
1. **Nominal Lunar Edge Operations**: 301 units of active mission demand served across Edge Node A & B; Kepler Habitat supplied on protected primary bus.
2. **Cooling Loop Fault**: A seeded impact degrades Pump A conductance to 4.5%; thermal envelope climbs toward throttle (343 K) and shutdown (358 K), threatening ice-mining, descent radar, and farside correlator SLAs.
3. **Field Diagnosis & Software Factory**: `INSPECTOR` drives to Pump A for local confirmation; `PLANNER` drafts a parallelized DAG runbook; the isolated validator Worker tests nominal, late-part, and closed-road clones; `REVIEWER` approves the verified hash.
4. **Autonomous FRU Hot-Swap**: `GRID` isolates Pump A and transfers habitat load to its reserve feed; `CARGO` fetches a spare FRU cartridge from the depot and delivers it; `THERMAL` installs the cartridge; `GRID` runs test power; `INSPECTOR` verifies restoration; `GRID` resumes full edge compute.
5. **Verified ROI & Replay**: Dashboard displays saved outage time, 24-hour avoided outage loss, and FRU payback time; operators can trigger `REPLAY` to verify identical final physical and financial state hashes.

## 3. Core Gameplay & Simulation Loop

### Core Causal Loop
`Solar & Storage Dispatch → Edge Node & Relay Power → Mission Compute Delivery → Heat Generation → Cooling Loop & Radiative Rejection → Thermal Protection → Mission SLA & Cash Flow`.

When cooling conductance drops, waste heat triggers throttling and thermal shutdown, cutting delivered edge units and accruing both lost revenue and mission SLA credits until autonomous FRU replacement restores heat rejection.

### Player Actions & Decisions
- Select execution mode (`RULES`, `LIVE AI`, `REPLAY`) and simulation pacing (`Pause`, `1×`, `2×`).
- Inspect facilities, rovers, active lunar missions, and correlated metric timelines.
- Audit the Software Factory drawer: inspect Decisions evidence, runbook version diffs, sandbox perturbation reports, and independent review hashes.

### Time Progression & Pacing
- Fixed deterministic `0.2 s` simulation ticks with two `0.1 s` explicit thermal substeps per tick.
- Reference demonstration completes detection, diagnosis, factory validation/review, autonomous 4-rover FRU swap, and verified stability within a ~90-second recovery window (accelerated at `2×` for live demos).

## 4. Simulation Models

### Physics Model (Orbits, Solar, Thermal, Compute)
- **Solar & Storage**: `1,361 W/m²` solar irradiance with varying elevation/azimuth and a modeled terrain shadow (720–800 s), feeding 1,300 m² of tilted panels (28% efficiency), a 50 kWh main battery, and a dedicated 25 kWh habitat reserve (94% charge / 93% discharge efficiency).
- **Two-Node Explicit Thermal Model**: Edge compute power plus pump waste heat and solar absorption warms each node; coolant conductance transfers heat to radiators that reject energy to 3 K deep space (80% view factor) and 265 K lunar regolith (20% view factor) via Stefan–Boltzmann radiation ($T^4$).
- **Thermal Protection**: Warning at 336 K, throttle to 31% at 343 K, shutdown at 358 K, with cooldown hysteresis and verified restart at ≤ 341 K.

### Market & Customer Model (Segments, Demand, Contracts, Churn)
- Nine seeded lunar edge contracts across six surface/deep-space mission domains (`robotics`, `navigation`, `science`, `life-support`, `relay`, `isru`), with 7 active at `t = 0` (301 units for default seed `20261205`) and staggered later arrivals/departures.
- Each contract explicitly encodes why the workload cannot be offloaded to Earth cloud.

### Economics Model (Revenue, CapEx/OpEx, Cash Flow, Scaling)
- **Unit Rate**: `$18 / unit-hour` (1 unit = 1 kW-class rad-hardened lunar edge node-equivalent; 301 units ≈ `$47.5M/yr` outpost run-rate).
- **Mission SLA Credits**: `$12 / unserved unit-hour` accrued when capacity drops below contract demand.
- **Operating Expenses**: `$120 / simulated hour` autonomous outpost overhead plus `$0.85 / delivered kWh` (excluding storage charging).
- **Modular FRU Replacement**: `$4,800` per installed pump FRU cartridge (pre-positioned at the depot), recovered in ~61 minutes of avoided outage loss against the protection-only baseline.

### Incidents & Failure Modes (Deterministic vs. Stochastic)
- Seeded deterministic PRNG streams separately govern mission demand and hazard inter-arrival times (`-log1p(-u) / λ` with a visible demo hazard multiplier).
- Perturbation testing injects deterministic `late_part` (depot delay) and `closed_road` (blocked service corridor) faults inside isolated sandbox clones prior to approval.

## 5. Technical Design

### Tech Stack
- **Frontend**: React 19, TypeScript, WebGPU / WebGL2 3D renderer, SVG Cloud Monitoring-style charts.
- **Edge Runtime**: Cloudflare Workers + SQLite Durable Objects (`apps/web`, `apps/server`, `apps/validator`) with private service bindings.
- **Core Packages**: Pure TypeScript deterministic simulation (`packages/sim`), runbook compiler/validator/approval gate (`packages/factory`), and shared Zod schemas (`packages/contracts`).
- **AI Runtime**: OpenAI Managed Agents (6 role-isolated sessions) + typed Decisions API, plus a standalone Hono/SSE server (`server/`).

### System Architecture & Module Boundaries
- `packages/contracts`: Strict Zod schemas and wire types (`Frame`, `WorldSnapshot`, `MissionContract`, `RecoveryPlan`, `TestReport`, `Approval`).
- `packages/sim`: Conservation-checked power/thermal physics, rover pathfinding & leases, FRU inventory state machine (`warehouse → reserved → cargo → field → installed`), and financial ledger.
- `packages/factory`: Runbook DAG validation, canonical SHA-256 hashing, perturbation dry-runs, and independent approval enforcement.
- `apps/validator`: Private Worker exposing `POST /test` with strict bounded `worldSchema` validation to isolate sandbox dry-runs.
- `apps/server`: Durable Object owning the authoritative world, agent orchestration, protection-only baseline comparison, and hash-verified replay recordings.

### Shared State & Data Model
- Every tick produces a canonical `WorldSnapshot` containing facilities, passable roads, active network edges, rovers, aggregate `Metrics`, active `MissionContract` statuses, incidents, resource versions, and FRU inventory.
- Checkpoints and recordings are strictly serializable JSON enabling exact bit-for-bit replay verification.

## 6. Product Scope

### MVP Core Features
- Deterministic lunar edge power/thermal/rover simulation with conservation tests.
- 6-role Software Factory (`PLANNER`, `REVIEWER`, `GRID`, `THERMAL`, `CARGO`, `INSPECTOR`) with isolated perturbation validation and independent approval gate.
- WebGPU/WebGL2 lunar globe + surface operations view synced with a full Cloud Monitoring-style operations dashboard, mission workload table, and FRU payback ROI readouts.
- `RULES`, `LIVE AI`, and hash-verified `REPLAY` modes deployed on Cloudflare Workers.

### Stretch Features
- Multi-site fleet dispatch across Shackleton Outpost, Copernicus Works, and Crisium Relay with inter-site optical load-shedding.
- Multi-fault concurrent incidents (solar shadow + cooling degradation + rover battery recharge routing) and 5-year lifecycle FRU refresh scheduling.
- Live operator constraint injection and human-in-the-loop (HITL) approval toggles integrated directly into the Cloudflare web console.
