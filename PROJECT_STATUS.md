# Movement project status

## Current capabilities

- The Windows replay library scans the selected folder, decodes local replays with Subtr-actor, and caches processed matches. Playback, goal jumps, telemetry, and movement statistics remain available.
- **Sample Replays** discovers files copied directly into `data/samples/`. **My Replays** provides the folder picker and single-file upload. Refresh rescans the active library. Sample analysis uses the same in-memory cache and carries a personal-history exclusion flag.
- The Movement page uses persistent player colours and solid, dashed, or dotted trails. Each player has visibility and opacity controls. Trail duration, age fade, and profile-player focus are available in the arena.
- The visualization dropdown switches the plot inside **Arena explorer**. **Combined Density** shows one view, **Individual Player** shows one plot per selected player, and **Team Comparison** shows one per represented team. The views share the playhead and filters. **Expand** displays a single comparison plot at full size.
- Relative normalization uses each rendered view's peak. Absolute normalization uses one player-second per cell across players, teams, filters, and playback positions. Heatmap opacity and smoothing are adjustable.
- Tactical zone filters apply across views. The zone comparison table displays each selected player's share of classified active-play time in all 12 zones. Visibility, focus, and opacity are display controls, so they do not change the underlying statistics.
- The collapsible **Live Match Event Console** shows events through the playhead. Severity, category, team, and player filters also control the timeline markers. Clicking an event pauses and seeks to it, highlights its location and involved players, and shows frame telemetry. Event replay uses an adjustable window around the selected action.

## Implementation

`web/heatmap.mjs` keeps timestamp-weighted occupancy and speed integrals in separate typed matrices per player and filter. The bounded cache keeps raw and smoothed results apart from colour mapping. Individual views pass one player matrix to the renderer. Combined and team views compose their own inputs while leaving the original matrices available for future territory, contour, overlap, and rotation analysis.

`match_events.py` combines events from Subtr-actor's frame export, compact stats timeline, and goal annotations. It keeps recorded actions distinct from detector classifications and uses specialized shot, touch, and goal labels as tags when linked to a canonical event. `web/match-events.mjs` provides reusable filters, binary-search timeline bounds, marker clustering, and replay window calculations. The Movement console consumes these components through the cached replay response. [Subtr-actor event definitions](https://github.com/rlrml/subtr-actor/blob/master/docs/event-definitions.md)

Event source coverage lists features that the replay does not expose, including complete off-target shot attempts, chat, and complete controller inputs. If the optional event timeline is unavailable, the replay and recorded frame events still load.

## Verification

- The supplied private 3v3 replay covers one, two, three, and six selected players in Chrome. The browser checks combined, individual, and team views, synchronized seeking, expansion, normalization, opacity, visibility, smoothing, trails, and zone filtering.
- The supplied 3v3 event regression checks canonical counts, backward and forward seeking, event and player filters, marker clustering, telemetry visibility, event replay, and the existing comparison plots.
- The ranked 1v1 and 2v2 fixtures exercise event and heatmap resets across match switches. The Python suite also checks timestamp alignment, event provenance, tag retention, and fallback when the compact event timeline is unavailable.
- The sample library regressions cover an empty folder, add/rename/remove discovery, on-demand analysis, and both directions of switching between sample and personal matches.
