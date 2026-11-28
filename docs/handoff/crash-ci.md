# Handoff: crash fixes and Pages CI (session 2026-11-28)

1. Found four crash causes on a phone viewport (SwiftShader): the old source's geometry, material and texture were never disposed on each load (PR #1); a slow load could replace a newer one (PR #3); GPU compute buffers leaked on every particle-count change (PR #2); photos went to the GPU at full size, now capped at 2048 px (PR #4). All four are merged on main (ce0d1ed).
2. Each fix has a test that failed before and passes after: `web_interface/tests/e2e/{leak-source,leak-gpu-rebuild,load-race,big-image}.test.js`, sharing `harness.js`. Run: `python3 -m http.server 8765 -d web_interface &` then `node web_interface/tests/e2e/<name>.test.js` (set CDN_DIR to a folder of cached three.js scripts to run offline).
3. Soak: `web_interface/tests/e2e/soak.js` (branch `test/soak-script`, not on main) logs JS heap, GPU object counts and errors every minute: `SITE=http://localhost:8765/ MINUTES=5 node ...`. 5 minutes of `/?gallery=1&every=5` (47 image changes): heap 12-21 MB, geometries 16, textures 9-11, programs 10, all flat; no lost context.
4. Pages: first attempts failed at `deploy-pages` ("No artifacts named github-pages") one second after upload in the same job. Split into `build` and `deploy` jobs with `needs` (PR #12, merged, 942122d). First run after the merge was on attempt 1 with build green; Q* reported Pages deployed.
5. PR #5 (private-folder gallery via a service account) was closed: superseded by the key-free public-folder sync (`scripts/sync-drive.mjs`) now on main.
6. Open end: after a lost WebGL context the page reloads with the same heavy config, so a memory-caused loss could repeat. Proposed fix: step down one quality tier on recovery (`Device.stepDown`), with a test that forces a high tier. Not built.
7. Open end: no multi-hour soak on a real GPU; SwiftShader has no VRAM, so the ~64 MB per 12 MP photo figure is arithmetic, not measured.
8. Open end: the baseline soak on unmerged main was inconclusive (the gallery did not load images there); the leaks are shown by the per-PR tests instead.
9. r128 `GPUComputationRenderer` keeps its pass-through quad and shader private, so one 2x2 quad and one program per distinct size cannot be freed (bounded by the number of distinct sizes).
10. Do not remove `images/event-artwork.jpg` until J03 says so.
