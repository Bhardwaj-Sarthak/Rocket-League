# Changelog

## 2026-12-06 · Sample Replay Library

- Added **Sample Replays** and **My Replays** modes. Copy sample files into `data/samples/` and use **Refresh** to discover changes.
- Sample matches use the existing on-demand decoder and in-memory cache. Analysis identifies them as samples and excludes them from personal history.
- Added Git ignore rules for personal replays and caches that allow bundled samples in `data/samples/`.

## 2026-12-06 · Live Match Event Console

- Added a collapsible, scrollable console with severity, category, team, and player filters, an event counter, and optional auto-scroll.
- Unified recorded and analyzed replay actions in a timestamped model with event provenance, confidence where provided, and tactical zones. Specialized labels attach to the matching shots, touches, and goals.
- Added event inspection, arena highlights, filter-aware timeline markers, previous and next navigation, and configurable event replay windows.
- Added event regressions using the supplied private 3v3 and public ranked 1v1 and 2v2 fixtures.

## 2026-12-05 · Movement v1.2

- Added persistent player colours by team, individual visibility and opacity, and matching marker, heatmap, trail, and statistic accents.
- Added Combined Density, Individual Player, and Team Comparison views backed by cached per-player occupancy matrices. Added independent relative normalization, a shared absolute scale, and adjustable opacity and smoothing.
- Added synchronized comparison panels with expansion into the main arena, plus a per-player tactical zone occupancy table.
- Added selectable trail durations, fading solid, dashed, and dotted trails, and profile-player focus.
- Extended regression coverage for the six-player fixture, including one-, two-, three-, and six-player heatmaps and replay reset behaviour.
