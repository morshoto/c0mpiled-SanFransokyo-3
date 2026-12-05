# ORBIT FOUNDRY development and verification

December 5, 2026 JST. Work branch `feature/orbit-foundry`.

## Development record

| Work | Evidence |
| --- | --- |
| Code generation | Parallel Codex implementers built the deterministic simulation, Factory and isolated validator, and WebGPU UI. The coordinating agent integrated the Managed Agents adapter, SQLite runtime and deployment in `34c28c391e77724a2bd7e54a909d8179e9a3ff86`. |
| Review and corrections | Integration surfaced a recovered-world ordering bug and Cloudflare's deferred Durable Object code updates. The release checks covered recovery before invalidation and re-ran the active deployment after the old object stopped. |
| Local verification | `npm run typecheck`, `npm run build` and `npm test` passed. The current suite has 34 tests, including six Managed Agents SDK tests with simulated HTTP responses. `npm run test:e2e` passed the paired-browser recovery/replay and one-use WebSocket tests. |
| Initial Cloudflare release | Web revision `7ef4629750d449dc97983903017f89cb`, simulation revision `60fc40a5f5984db38c8a6f03b40c2d53` and validator revision `41ab60c4679d4cafb95596fd5a290ec4`. The simulation and validator public routes are disabled. |
| Hosted browser | Chrome 158.0.8127.108 on Apple M2. The 1920 × 1080 viewport at DPR 1.5 used a 1701 × 925 draw buffer. Native Apple Metal 3 WebGPU reported 69 FPS after warmup. The app received WSS frames, switched workspaces, and opened the Factory drawer with no page errors. |
| Review access | The unlisted path returned HTTP 200 without a session. The root returned 404. The review page carried `noindex`, robots.txt disallowed all paths, and a Googlebot user agent received 403. The API returned 200 and the same-origin socket upgraded to 101. |

Web revision `e5ed4c12dd4e46f695259af2353a1758` serves the build from `08b5aff961c5b0df5b3ad2a1a30e005722abe7c8` at 100% of traffic. The anonymous HTML and JavaScript responses matched the local build. Googlebot, OAI-SearchBot, Claude-SearchBot and PerplexityBot user agents each received HTTP 403. The Worker bundle SHA-256 is `67565919949471fb9a82770bfd45a040e0543065ea3b1acb69f367bf481a0f49`.

## Recorded recovery

Cloudflare RULES run, seed `20261205`, recorded at 13:55 JST. The deliberate cyclic fixture was rejected. Version 2 passed the isolated baseline, delayed part and closed road tests before its independent rules approval. Four rovers completed eight operations with one $32 replacement. The engine restored 301 accelerator-equivalent units and verified its stable-service threshold. The archived replay matched the final physical and financial state.

- Plan SHA-256 `e7a9cb22e3c822c5c632e1635b067ce486957d6421af661e7c8a479f83c26444`
- Test report SHA-256 `e676a7957e3a60cc8288dbf9b137bb341d669e538104dc578859d99691613258`
- Isolated case recovery times 69.0 s baseline, 74.6 s delayed part, 90.8 s closed road.
- Two WebSocket viewers observed the same 256 distinct snapshots at 5 Hz each.

## Managed Agents integration

Simulation revision `563ddb5ef4aa4c14b2ff281a4727a979` adds session and turn isolation for tool receipts and preserves retry state across interrupted requests. The SDK tests cover independent role sessions, stale and duplicate events, receipt recovery, input recovery, blocked preflight and Decisions. The LIVE AI acceptance run against OpenAI is pending.
