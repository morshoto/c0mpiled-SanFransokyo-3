# ORBIT FOUNDRY development and verification

December 5, 2026 JST. Work branch `feature/orbit-foundry`.

## Development record

| Work | Evidence |
| --- | --- |
| Code generation | Parallel Codex implementers built the deterministic simulation, Factory and isolated validator, and WebGPU UI. The coordinating agent integrated the Managed Agents adapter, SQLite runtime and deployment in `34c28c391e77724a2bd7e54a909d8179e9a3ff86`. |
| Review and corrections | Integration surfaced a recovered-world ordering bug and Cloudflare's deferred Durable Object code updates. The release checks covered recovery before invalidation and re-ran the active deployment after the old object stopped. |
| Local verification | `npm run typecheck`, `npm run build` and `npm test` passed. The current suite has 41 tests, including nine Managed Agents SDK tests with simulated HTTP responses. `npm run test:e2e` passed the paired-browser recovery/replay and one-use WebSocket tests. |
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

## Recorded LIVE AI recovery

The replacement project key connected six distinct Managed Agents sessions. Decisions classified the fault as mechanical. The first production trial exposed ambiguous approval argument errors and interrupted provider turns. Commit `d67a4a9a65f77b96161673126c6e4403a9d5b874` ties the review version to the exact plan and report digests and reconciles quiet or interrupted streams against provider state. The corrected Cloudflare simulation revision `e5b576c73966475fad31886784dad642` completed the run at 14:18 JST using seed `20261205`.

- The Planner's first draft passed baseline, delayed-part and closed-road tests in 69.0 s, 74.6 s and 90.8 s of simulated time. The Reviewer issued the matching approval from its own session.
- Four rovers completed eight operations. They used one $32 replacement and restored service from a minimum of 120 to 301 accelerator-equivalent units. The engine confirmed sustained recovery and archived at tick 945. A CARGO turn timed out after receiving its execution receipt. The physical command completed.
- Plan SHA-256 `da06ab1563b3c6594c9fac00739afb867b361fd1b25a0771b0223f40f0a00c3b`. Test report SHA-256 `39883a9565a079d78e3e46aa33904b49d19353153757f0874dcfefe690063ef6`.
- The hosted replay issued zero OpenAI calls and matched the final physical and financial state at tick 945 with SHA-256 `2ec7c15a2d172b77cce3d61bf7576c7b410a37a22472f1aab06026488f7a224b`. A separate Node replay differed only by `2.98 × 10⁻⁸ J` in the battery total.

## Rover station release

The four marked bays are GRID `(10,16)`, THERMAL `(19,10)`, CARGO `(23,22)` and INSPECTOR `(13,10)`. Rovers reserve road cells and drive back once their work is complete. The archive stores the layout flag so older recordings retain their original road graph and rover starting positions.

- Cloudflare revisions `88308c43cc6946aa9482b40f6d6e0a60` for web, `b52c5e5c76a64c59aad70c4a59c9b391` for simulation and `7a770f2b183d43f2af1894990b80349a` for the private validator.
- The 14:23 JST LIVE AI run used six sessions and a Decisions classification. Its first plan passed the three isolated tests and independent review. Four rovers finished all eight steps and returned to their bays. Service recovered from 120 to 337 units and used one $32 replacement. The application reported zero OpenAI errors.
- Plan SHA-256 `45c9391eb48d390b55ea775b0059b4e94ec133d2420ca412fc8a15f151be83b1`. Test report SHA-256 `f53c216220b317751b674f314e8ffb7ea58cf750f2dc26df87f323e30fba254e`. The offline replay of the recorded commands matched the final state at tick 1325 within `2.98 × 10⁻⁸ J` in the battery total.
- Chrome at 1920 × 1080 and DPR 1.5 displayed all four rover markers without overlap. The non-fallback Apple Metal 3 WebGPU adapter reported 67 FPS with no page errors. Anonymous review access remained HTTP 200 and the four tested search crawlers returned HTTP 403.

The integration retained the existing `server/` Hono tree, including its OpenAPI documentation update. Its typecheck, build and all 32 tests passed using the existing lockfile with pnpm 10.12.4. The integrated Workers application passed its typecheck, build, 41 unit tests and both browser integration tests.
