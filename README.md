# ORBIT FOUNDRY

Operate a 32 × 32 **Lunar Edge & Power Outpost** supporting Artemis-era surface robotics, landing hazard radar, farside radio astronomy, habitat life support, and deep-space optical relays. Because a 2.6-second Earth–Moon round-trip latency and narrow downlinks make Earth cloud physically unusable for these workloads, local edge uptime is mission-critical.

When a cooling fault threatens edge compute and mission SLAs, an isolated **Software Factory** turns field evidence into a tested recovery program. An autonomous 4-rover crew executes the approved program with real travel time, power isolation, modular Field Replaceable Unit (FRU) hot-swapping, and verification—making 5-year lunar hardware maintenance economically viable without human EVAs.

## Why Moon & why autonomous FRU recovery

- **Why lunar edge instead of Earth cloud**: Surface ice-mining fleets, terminal descent radar, ISRU oxygen plants, and farside radio correlators cannot tolerate 2.6 s Earth RTT or transmit raw sensor streams over Earth–Moon downlinks.
- **Why autonomous modular maintenance**: Replacing entire spacecraft on a 3–5 year hardware cycle does not pencil out. Hot-swapping a pre-positioned **$4,800 cooling-pump FRU cartridge** via autonomous rovers avoids **~$4,715/hr** in lost mission revenue and SLA outage credits—paying back the spare module in **~61 minutes** and protecting **~$113K per 24 hours**.

## Run locally

Use Node.js 24.22 or later and Google Chrome for the browser checks.

```sh
npm ci
npm run dev
```

Open [the local console](http://127.0.0.1:5173/). Start a `RULES` run to exercise the deterministic engine, isolated test Worker and command authorization. Use 2× to shorten the demonstration. The first rules draft is a labeled self-cycle fixture. The next version runs the actual validation and review gates. A completed run enables `REPLAY`.

To enable `LIVE AI`, provide a dedicated OpenAI project key with Managed Agents read/write and inference permissions in the ignored `.dev.vars` or through the process environment. See `.env.example` for the supported configuration. Run `npm run check:api` to test one Managed Agents session and Decisions. The local runtime persists the city under the ignored `.cloudflare/state` directory.

| Command | Use |
| --- | --- |
| `npm run dev` | Start the console and both Workers locally |
| `npm run build` | Build the Cloudflare web Worker |
| `npm run typecheck` | Check contracts and TypeScript |
| `npm test` | Run deterministic simulation and Factory regression tests |
| `npm run test:e2e` | Run the Chrome/Miniflare integration suite |
| `npm run demo:rules` | Start a deterministic run with the preview |
| `npm run demo:live` | Start a run using the configured OpenAI project |
| `npm run demo:replay` | Replay the last completed recovery |
| `npm run check:api` | Opt in to a billable Agents and Decisions smoke check |

## How the demo works

- **World** shows the Moon globe with five lunar edge sites, the actual WebGPU or WebGL2 backend, operating systems, heat, four rovers and current incident. Each rover starts at its own marked bay and drives back when its assignments are complete. Click a facility or rover, drag to pan, and use the camera controls to zoom or rotate.
- **Factory** exposes the runbook version, test and approval hashes, delayed-part and closed-road checks, dependencies, and completion evidence.
- **Dashboard** derives edge compute delivery, active lunar edge missions (with each mission's Earth-link constraint), SLA credits, FRU spare cost, and revenue from the same simulation history. The protection-only comparison uses the same seed and clock to report outage seconds saved, window loss avoided, 24-hour avoided outage loss, and FRU payback time.
- **LIVE AI** uses six independent OpenAI Managed Agents sessions and typed Decisions evidence. **RULES** uses local decisions against the same command and approval boundary. **REPLAY** reapplies recorded commands and verifies the final world hash. Provider and graphics failures are visible in the console.

## Deployment shape

The [Cloudflare Workers Free handoff guide](docs/cloudflare-free-handoff.md) covers account setup, deployment, secrets, and verification.
The [review deployment workflow](docs/cloudflare-review-ci.md) publishes an isolated review URL for each pushed commit after its build passes.

The app runs directly on Cloudflare Workers. The intended demo URL contains an unlisted path. Anyone with that link can operate the demo without signing in. The Worker rejects recognized search crawler user agents and sets robots.txt and noindex directives. The web Worker binds to the simulation Worker, whose SQLite Durable Object owns the city and issues one-use read-only stream tickets. The simulation Worker calls the isolated validator through a separate private binding.

Deploy the validator, simulation Worker, then the web Worker. Configure the simulation Worker’s `APP_ORIGIN` to match the web hostname. The two application Workers share the `GATEWAY_SECRET`. Configure a random 32-character hex `DEMO_LINK_TOKEN` on the web Worker and `OPENAI_API_KEY` on the simulation Worker. The review path is `/demo/<token>/`. Build the web module at `dist/cloudflare/web.js`. Keep the validator and simulation Worker behind the service bindings.

## Standalone Hono server

The `server/` package provides a standalone Hono and SSE backend with its own pnpm lockfile. Install it with `npx --yes pnpm@10.12.4 --dir server install --frozen-lockfile`. The package provides `dev`, `typecheck`, `test` and `build` scripts.

## Record the 90-second English demo

Capture a completed LIVE run at 1080p with its renderer indicator visible. Show the LIVE badge during live captures and the REPLAY badge during replay captures. Label edits that compress waiting time.

| Time | Capture |
| --- | --- |
| 0–12 s | Moon globe zoom into Kepler outpost and healthy lunar edge missions (ice mining, descent radar, farside array) |
| 12–25 s | Lost cooling at Pump A, field inspection, rising heat and mission edge throttling |
| 25–45 s | Decisions evidence, typed runbook, isolated perturbation tests and independent review |
| 45–70 s | Power isolation, habitat reserve transfer, FRU delivery, cartridge hot-swap, test power and verification |
| 70–85 s | Restored mission SLAs, 24-hour avoided outage loss and ~61-minute FRU payback on Dashboard |
| 85–90 s | Recovery artifact and repository link |

[Product overview](docs/overview.md) · [Lunar sector scenario](scenarios/lunar-sector.md) · [SDK and runtime references](docs/sdk-references.md) · [GitHub repository](https://github.com/morshoto/c0mpiled-SanFransokyo-3)
