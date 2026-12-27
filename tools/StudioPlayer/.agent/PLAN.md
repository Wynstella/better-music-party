# Isolated V4 measured parity / 2026-12-26
Objective: implement MP-Solo-Design/mp-solo-ui-v4-design.html and 音趴原生播放器UI与交互设计稿-v4.md in the native GPUI player. Sole navigation rail, no duplicate global actions, preserve immersive art and room web alignment.
Local. Scope: StudioPlayer/src/*.rs, corresponding engine, local test/fixture and build sources in StudioPlayer if needed, D:/codex/MP-Solo-v4-isolated and private intermediate D:/codex/.agent/solo-v4-* only. No production changes or connections, no modifying local music or real account data. Keep user preview open during iteration.
Steps: 1. shared shell, responsive geometry, playback and real lyric state. 2. unified section routes, detail, local single/double click and workspace search. 3. Netease, rooms, queue, reports, settings. 4. shared cover, docking, return and F11. 5. compile in staging, run isolated fixtures, inspect live UI on each page, iterate and replace only isolated build.
Checks: slim/expanded dimensions, no duplicate inputs, no clipped controls, clicks and escape via front end, song/artist/album roundtrips, seek and play state, cache and restricted UI. Run cargo build, verify_solo.py, verify_room.py with isolated server. Replan on shared-state writes, playback reset, design divergence, or toolchain failure.

# Isolated StudioPlayer UI integration plan

## Objective
Remove duplicate workspace navigation, keep a single workspace rail with global top controls, and make the connected-room fullscreen state use the same immersive composition as the web player. Preserve the existing GPUI playback engine, room synchronization, lyrics, queue, and local/cloud routes.

## Scope
Allowed files
- `src/hub.rs` global shell and workspace rail
- `src/view.rs` layer composition and fullscreen rendering
- `src/party.rs` room immersive rendering
- `src/main.rs` fullscreen action routing
- `src/controls.rs` layout/rail geometry if needed
- `src/states.rs` only if a new transient room-overlay state is required
- `tools/verify_solo.py`, `tools/verify_room.py` only for isolated acceptance checks

Do not modify formal web, formal room services, launcher shortcuts, or user data.

## Bounded steps
1. Replace duplicate top-level workspace buttons with global controls only.
2. Add one workspace rail for playback center, library, Netease, room, reports, queue and settings.
3. Preserve current route state and bottom playback dock while switching workspaces.
4. Keep room mode on fullscreen entry instead of navigating to the ordinary playback page.
5. Add a web-like room immersive layout with lyric/cover composition, room status, room action pill and bottom capsule.
6. Build or report the exact toolchain blocker, then run isolated checks and open the isolated binary.

## Acceptance checks
- Only one visible primary navigation group exists.
- Top bar has brand, search, room status, settings, profile, window controls.
- Workspace rail routes to all seven primary workspaces.
- Opening/closing a workspace does not recreate the playback dock or audio state.
- With a connected room, entering fullscreen keeps room membership, current track, queue and progress.
- Room fullscreen has the same cover-right, lyrics-left, color background and bottom capsule as the ordinary web immersive player.
- Esc exits fullscreen without leaving the room.
- Formal app processes, ports, shortcuts and data remain untouched.

## Re-plan triggers
- GPUI cannot compile because the machine lacks a Windows linker.
- Existing room state requires a new backend protocol field.
- A fullscreen change would alter formal room behavior or persisted user data.

