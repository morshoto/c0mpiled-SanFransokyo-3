# ORBIT FOUNDRY

Operate a 32 × 32 lunar compute campus. Cooling failures reduce available compute and billed service. An isolated software factory turns field evidence into a tested recovery program. The recovery crew executes the approved program with real travel time, isolation, spare parts and verification.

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

- **World** shows the actual WebGPU or WebGL2 backend, operating systems, heat, four rovers and current incident. Each rover starts at its own marked bay and drives back when its assignments are complete. Click a facility or rover, drag to pan, and use the camera controls to zoom or rotate.
- **Factory** exposes the runbook version, test and approval hashes, delayed-part and closed-road checks, dependencies, and completion evidence.
- **Dashboard** derives compute delivery, contracts, cost and revenue from the same simulation history. The protection-only comparison uses the same seed and clock. Its reported revenue delta is gross service revenue. Repair costs and operating cash are tracked separately.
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
| 0–12 s | Campus and healthy compute supply |
| 12–25 s | Lost cooling, field inspection, rising heat and service throttling |
| 25–45 s | Decisions evidence, typed runbook, test cases and independent review |
| 45–70 s | Isolation, delivery, replacement, test power and field verification |
| 70–85 s | Stable supply and measured business impact on Dashboard |
| 85–90 s | Recovery artifact and repository link |

[SDK and runtime references](docs/sdk-references.md) · [GitHub repository](https://github.com/morshoto/c0mpiled-SanFransokyo-3)
