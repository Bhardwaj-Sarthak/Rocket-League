# Movement v1.2

Browse Rocket League replays saved on your Windows PC. The service decodes the selected file with Subtr-actor and displays it in the Movement arena viewer, with playback, goal jumps, heatmaps, and movement stats.

## Deploy the sample demo on Vercel

Import this GitHub repository into Vercel and leave the project root at the repository root. The checked-in configuration selects the static files in `web/`, uses Python 3.12 for the functions in `api/`, and bundles the sample directory. Deploy from `main`, then open the deployment URL and select the replay under **Sample Replays**. [Vercel Git deployments](https://vercel.com/docs/git)

The hosted demo analyzes the bundled replay on demand. **My Replays**, folder browsing, and personal uploads are available in the Windows-local app. The hosted demo serves regular JSON responses, so the decoded analysis of any sample added for deployment must fit Vercel's 4.5 MB response limit. The bundled sample currently fits. [Vercel Function limits](https://vercel.com/docs/functions/limitations#request-body-size)

## Run on Windows

Open PowerShell in this project folder. The tested setup uses 64-bit Python 3.11.5, `subtr-actor-py==2.0.0`, and `numpy==2.4.6`. If `.venv` already works, reuse it and skip the first line.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe server.py
```

Open [Movement on localhost](http://127.0.0.1:8765/). The library opens in **Sample Replays**. Choose **My Replays** to upload an individual `.replay` file up to 64 MiB or browse a directory with **Choose replay folder**. On a typical Epic Games installation, replays are in `Documents\My Games\Rocket League\TAGame\Demos`. Movement analyzes replays on localhost and keeps the results in memory.

To preselect a folder in **My Replays**, run this command from the project folder.

```powershell
.\.venv\Scripts\python.exe server.py --directory 'C:\Path\To\Replays'
```

The server listens on loopback and scans the selected folder's direct children. The dropdown uses replay titles and dates when available, and falls back to filenames and file modification dates. Decoded results are cached in memory by path, size, and modification time. Stop the service with Ctrl+C.

## Add sample replays

1. Copy the `.replay` files you want to share directly into `data/samples/`.
2. Open **Sample Replays** and click **Refresh** after adding, renaming, or removing a file.
3. Choose a replay from the dropdown to analyze it.

The sample library reads replay metadata for the dropdown. Full analysis runs on selection through the same Subtr-actor pipeline used by **My Replays**. Samples are read-only in the app, with an in-memory analysis cache and a source flag that excludes them from personal history. An empty sample library shows instructions for adding files.

Git tracks the shareable `.replay` files under `data/samples/`. In a Git checkout, use `git add -- data/samples/` to stage samples you want to bundle. Personal replays, the private baseline and fixtures, virtual environments, and generated caches are excluded by `.gitignore`.

## Compare movement

Choose **Combined Density**, **Individual Player**, or **Team Comparison** under **Visualization** to switch the plot in **Arena explorer**. All views follow the same playhead and filters. Click **Expand** on a comparison plot to fill the arena plot area, then choose **Back to comparison** to return. **Absolute shared** uses a fixed scale of one player-second per cell. **Independent relative** scales each view to its own peak.

Use each player's **Visible** and **Opacity** controls to style their arena overlays. Choose a trail duration and enable **Focus profile player** to dim the other players. The player zone table compares each selected player's share of classified active-play time across all 12 zones.

## Live Match Event Console

Use the console beside the arena to follow events up to the current playhead. Major and minor events are visible by default. Enable **Telemetry** for frequent actions such as camera changes, dodges, and small boost pickups. The counter shows reached events and the total matching the current filters. Filtered timeline markers let you jump directly to an event. A clustered marker opens the highest-severity event in its group.

Select an event row to pause, seek, and see its player, location, and frame telemetry. **Previous event** and **Next event** follow the current filters. **Replay event** plays the configured seconds before and after the selection and includes inactive frames in that window. **Event source coverage** shows unobserved event types and data unavailable from the replay sources.

## Tactical zones

Turn on **Tactical grid** in the arena. Check one or more zones in **Heatmap zone**, or click their rows in the Tactical zones table. The heatmap combines the selected zones and outlines each one. Choose **All zones** to clear the filter. The grid, filter, and table use the team of the player chosen in **Player movement profile**. Each checked player's live zone badge uses that player's own team.

The grid covers X ±4096 UU and Y ±5120 UU when the replay metadata confirms standard arena geometry. Orange coordinates rotate 180 degrees so both teams attack toward positive normalized Y. Shared edges belong to the cell farther toward Right or Attack. Positions between the goal line and back net project to the adjacent centre lane when they fit inside the goal mouth. Other out-of-bounds positions have no zone. [Standard field and goal dimensions](https://rlgym.org/Cheatsheets/game_values/)

The table combines the selected players' full-match active play. Occupancy divides a zone's player-seconds by the total classified player-seconds. Time and average speed use replay timestamps, capped at 0.25 seconds per sample as in the heatmaps. Touches are credited to the player's location at contact. Boost consumption comes from Subtr-actor's cumulative usage track and uses 100 units per full tank. The heatmap keeps its own time scope and active-play control. [Subtr-actor stats definitions](https://github.com/rlrml/subtr-actor/blob/master/docs/event-definitions.md)

The cached analysis includes frame zones for both team perspectives and individual touch and shot observations with separate player and ball zones. A shot outcome is recorded when the replay links a save or when the scorer and frame match a goal event exactly. Other outcomes are left unlabeled. The application computes neither conversion probabilities nor expected goals.

## Run the regression tests

```powershell
.\.venv\Scripts\python.exe -B -m unittest discover -s tests -v
```

The tests use bundled samples in a fresh checkout. They cover replay discovery, corrupt files, folder access boundaries, upload caching, and tactical zone calculations. If the original private replay and v1.1 baseline are present locally, their exact regression checks also run. To test alternate game state IDs, set `MOVEMENT_SECOND_REPLAY` to the path of Subtr-actor's public 1v1 fixture. [Public 1v1 fixture](https://github.com/rlrml/subtr-actor/blob/master/assets/post-eac-ranked-duel-2026-04-28-a.replay)

With Node.js 22 or later and Chrome installed, run the browser smoke test from the same folder. It checks both replay libraries, heatmaps, event navigation, and uploads using the bundled replays. The private 3v3 fixture enables the detailed browser regression. Set `MOVEMENT_BROWSER` if Chrome is installed outside `C:\Program Files\Google\Chrome\Application\chrome.exe`, or `MOVEMENT_PYTHON` to use a Python executable from another environment with the pinned dependencies.

```powershell
node --test tests/heatmap.test.mjs tests/match-events.test.mjs
node tests/movement_browser.mjs
```

Set `MOVEMENT_THIRD_REPLAY` to the path of the public ranked 2v2 fixture to include it in the Python and Chrome runs. [Public 2v2 fixture](https://github.com/rlrml/subtr-actor/blob/master/assets/recent-ranked-doubles-2026-03-10.replay)

Special modes such as Hoops and Dropshot keep v1.1's arena renderer. Tactical controls are available only when the replay metadata confirms the standard geometry.
