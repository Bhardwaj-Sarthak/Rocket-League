# Movement v1.2 — replay library

## Task
Extend the user-validated Movement v1.1 HTML baseline. Preserve the arena, all heatmap modes, playback, goal navigation, movement statistics and existing controls. Add a folder picker for a local Rocket League replay directory, a dropdown of .replay files, and loading/analysis of the selected file. Do not hardcode the example replay.

## Implementation
- Target Windows / Epic Games, but allow any user-selected directory. Start with a local Python service (FastAPI or a simple local server) and Subtr-actor bindings, or use the documented WASM API if verified suitable. Do not use fake replay data.
- Verify installed Subtr-actor version and function signatures before implementing. Use metadata for listing where feasible; fall back to filename and modified date. Decode on selection, show loading and readable errors; cache by path/size/mtime or content hash. Restrict local file access to the selected directory. Do not expose server publicly.
- Inspect the baseline embedded data schema and the provided decoded JSON fixture; create a reusable adapter to the existing renderer. Ensure switching replays resets player selection, timeline, score, markers, heatmaps and stats; support varying player counts. Use safe text rendering for player names.
- Folder picker can use browser directory input or native local folder selection; do not assume browsers grant arbitrary filesystem access. Keep replay files local. Use a refresh/rescan option.
- Preserve baseline file untouched; create a separate v1.2 project. Provide Windows setup/run instructions, dependency versions, and a regression test. Test the provided replay, a second distinct replay when available, empty folder, corrupt file, and playback/heatmaps after switching. State any tests not performed.

## Files
- baseline/Movement_v1_1.html: user-confirmed working baseline, embedded sample data.
- fixtures/*.replay: private 3v3 test replay, not ranked.
- fixtures/decoded_replay.zip: existing Subtr-actor exports for the same replay.

Reference: https://github.com/rlrml/subtr-actor
