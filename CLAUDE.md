# synthor

Modular web-based tracker synth on Elementary Audio. React + TypeScript + Vite + zustand.

## Commands

- `npm run dev` — dev server, **HTTPS-only** on 5173 (akiar.nl certs; a plain-http probe looks like a dead process)
- `npm test` — vitest (engine/store logic), `npm run test:watch` while iterating
- `npm run typecheck` — `tsc --noEmit`
- `npm run build` — typecheck + vite build; `npm run deploy` publishes (don't run unasked)
- `node scripts/run-ts.mjs <script.ts> [args]` — runs a TS script through Vite's SSR loader (no extra TS runner): `scripts/render-song.ts` renders a song's sections offline (WAV/MP3, loudness, CPU; `--stems` for per-track levels), `scripts/in-sides.ts` builds the In Sides game set

Product intent and planned work live in `docs/` (`VISION`, `FEATURES`, `ROADMAP`) — this file is rules only.

## Layers (bottom → top)

| Layer | Path | Responsibility |
|---|---|---|
| Domain | `src/domain/` | Pure, serializable data model (`Doc`, entities), factories, module defs |
| State | `src/state/` | zustand stores: docStore (undoable doc), appStore (persisted UI prefs), transport/midi/preview/project (transient) |
| Engine | `src/engine/` | Pure `compileGraph(doc, ctx) → Elementary nodes` — no React/AudioContext imports |
| Audio | `src/audio/` | `AudioHost` (AudioContext + WebRenderer), `paramRefs`, `KeyboardPlayer` |
| Player | `src/player/` | `playbackData` (track→slot mapping), `txSeqData` (packing for the native node), `cues` (hand-overs), `game/` (pure game-music logic: plans, energy, DJ) |
| Native | `src/native/` | `TxSeq` sequencer, `WtOsc` wavetable oscillator + node registration, compiled into the Elementary wasm |
| UI | `src/ui/` | Views, tracker grid, keymap, `useEngine` (store→host wiring) |
| Persist | `src/persist/` | OPFS autosave/serialize, sample storage, export |
| MIDI | `src/midi/` | `useMidi` Web MIDI |
| Headless | `src/headless/` | `SongPlayer` — songs + game cues without React, stores or storage; `GameConductor` — conducts a song for a game from its game settings; built as `packages/synthor-player` |

## Where to change what

Chains are ordered; each hop is verified. Skipping the tail is how features half-land.

| Feature request sounds like… | Touch, in order |
|---|---|
| New module type (osc / filter / fx node in the modular editor) | `domain/types.ts` `ModuleType` → `domain/moduleDefs.ts` `MODULE_DEFS` entry (`group` is what puts it in the Add palette) → `engine/modular.ts` `render` case → `persist/serialize.ts` version bump. `ModularEditor` renders from `MODULE_DEFS` — only touch it for a control that isn't a slider |
| New oscillator waveform | a shape in `src/native/WtOsc.h` (`WtShape` + `shapeAt`, appended) → the same name appended to `engine/wavetableShapes.ts` `WAVETABLE_SHAPES` and `domain/moduleDefs.ts` `WAVEFORMS` (both append-only: songs store the index) → rebuild the wasm. `osc.test.ts` checks the names line up |
| New param on an existing module | `domain/moduleDefs.ts` `params` (the slider is automatic) → read it in that module's `engine/modular.ts` case via `kconst` (live ref). A param the graph is compiled from (a `Math.round(p.x)` branch, a node count) must be `structural: true`, or changing it does nothing until the next unrelated recompile |
| New effect lane (tracker column) | `domain/effects.ts` (`BUILTIN_LANE_TYPES` + `LANE_DEFS`) → `engine/voiceSlotLayout.ts` channel counts → `player/playbackData.ts` (fill the channel + its neutral default) → `src/native/TxSeq.h`, only if it needs sub-row behaviour → `engine/compile.ts` (txSeq outlet read + apply) → `ui/tracker/TrackerGrid.tsx` column |
| New persisted UI preference | `state/appStore.ts`: state + action + **`partialize`** — a key missing from `partialize` silently doesn't persist |
| Transport / note timing | `state/transportStore.ts` + `player/` — must not cause a recompile |
| Tempo | `doc.tempo` (saved with the song) via `state/tempoOps.ts`; `useEngine`'s doc subscription pushes it to the `transport:rowHz` ref and the txSeq `rowsPerSec` — never a recompile |
| New keyboard shortcut | `ui/useAppKeys.ts` (global + mixer), `ui/tracker/useTrackerKeys.ts` (tracker editing; cursor math in `tracker/trackerNav.ts`), or the view's own handler (`InstrumentsView`, `SampleLibraryView`, `ModularEditor`, `SampleEditor`). `ui/keymap.ts` is only the note layout |
| Save / load / project format | `persist/serialize.ts`: bump `CURRENT_SCHEMA_VERSION` **and** add the `migrate` case. A new entity field also gets its default in `persist/completeDoc.ts`, which completes every loaded document (songs, library items, instrument files) and drops references that can't resolve |
| Instrument files / instrument library | `domain/instrumentBundle.ts` (collect + insert with fresh ids) → `persist/instrumentFile.ts` (`.synthinst`, migrated like songs) → `persist/instrumentLibrary.ts` (`instruments/<id>/`) → `ui/instrumentActions.ts` → `ui/library/` dialogs. Song instruments keep `library` (category, tags, the library id they came from); bundles strip it and files/library items carry it as metadata, so set it again when inserting |
| Sample library | `persist/sampleLibrary.ts` (`samples/<id>/sample.json` + the original audio file) → `ui/sampleActions.ts` → `ui/SampleToolbar.tsx`. Song samples keep `library` like instruments do (shared `LibraryInfo`, `patchLibraryInfo`); instrument bundles strip it from their samples. Both libraries share `domain/library.ts` and the `ui/library/` dialogs through a `LibrarySource` |
| Song written in code (game song sets) | `domain/presets/inSides/` (`notation.ts` writes parts, `set.ts` the 13-track contract and game settings, a `SongSpec` per song in `songs/`) → `inSides.test.ts` (contract, key, chain, simulated game, loudness) → rebuild `songs/in-sides.synthor` with `scripts/in-sides.ts`. See `docs/IN_SIDES.md` |
| Factory (built-in) instrument | a `patch(...)` entry in `domain/presets/factoryInstruments.ts` (written with `presets/patchBuilder`) → its loudness target in `engine/factoryPresets.test.ts` if it isn't −10 dB, then set its `level` until that test passes. `persist/factoryLibrary.ts` seeds new ids into the library on the next start (the `instruments/.factory.json` manifest keeps deleted ones deleted) |
| Sample editor process (slider, heard while tuning) | pure DSP in `audio/sampleEdit.ts` / `audio/sampleProcess.ts` → a `LIVE_PROCESSES` entry in `ui/sampleEditor/liveProcesses.ts` → its `PROCESS_CHOICES` option in `EditorToolbar`. The panel, preview swap and audition come for free |
| Sample import / edit / storage | `audio/sampleLoader.ts`, `audio/sampleEdit.ts` (pure edits + resampling), `audio/cycle.ts` (pitch detection, single cycles), `persist/sampleStorage.ts` (OPFS) |
| Something should change audibly without a recompile | a `paramRefs` ref, not `compileGraph` |
| Headless player API (games, embeds) | pure cue logic in `player/cues.ts` (+ its test, incl. the offline txSeq hand-over) → `headless/SongPlayer.ts` → export from `headless/index.ts`. The player must stay free of `state/`, `ui/` and storage-backed `persist/` modules — `npm run build:player` bundles whatever it imports |
| Game music (how a game conducts a song) | settings type in `domain/gameMusic.ts` (stored as `doc.game`; a new field gets its default in `persist/completeGame.ts`, a schema bump if older apps would drop it; a new cue or instrument field also goes in `mapGameCues` / `mapGameInstruments`, which renames run) → pure logic in `player/game/` (`plans`, `energy`, `dj`, each with a test) → `headless/GameConductor.ts` (tested against a fake player) → export from `headless/index.ts`. The editor's Game screen (`ui/game/`: `GameSimulator` runs it, `gameReadout` is the pure readout, `GameSettings` edits `doc.game` through `state/gameOps` and the pure `domain/gameEdit`) picks a new event, readout or field up there. Plan and status: `docs/GAME_AUDIO.md` |

## Why things exist

- **Engine is a pure function** — unit-testable and reusable for offline bounce/headless playback.
- **Playback runs in the audio thread.** The `txSeq` native node (C++, compiled into the Elementary wasm) holds the per-slot sequences, runs the row clock, and the graph reads its outputs directly — the renderer has **zero Web Audio inputs**. The main thread uploads data (shared resource) and sends cmd/rowsPerSec props on a keyed ref. Note edits, transport, and BPM changes never recompile; the graph recompiles only on structural edits, detected by a `structuralKey` hash in `useEngine`. `txseq` events feed the UI row counter.
- **`paramRefs`** — `createRef`-backed nodes so sliders/mutes/CC updates hit Elementary live without recompile. `setValue` on an unmounted ref is queued and flushed after the next render.
- **Voice slots are pre-allocated** per instrument (max concurrent tracks in any pattern); tracks in non-overlapping pattern windows share slots. Mute refs are per slot: `tracker:{instId}:ts:{si}:mute`.
- **docStore** — Immer `mutate` recipes with undo; `mutateSilent` persists without triggering recompiles (slider drags). Only the `Doc` autosaves (OPFS `song.json`).
- **appStore** — persisted UI/performance state (localStorage): playMode, view, cursor, selected instrument/sample, **octave** (the single global keyboard range), and **mutedTrackNumbers/soloedTrackNumbers keyed by 1-based Track #**, not track id — so a mute applies to that position in every pattern.
- **Sample audition** (`state/sampleAudition`) — while a live process is tuned, the tuned audio stands in for the sample everywhere: `ui/auditionSync` uploads each version under its own VFS key and `useEngine` compiles `withAudition(doc)`; the sample view's note keys play it via `host.playPcmNote`. Ending it forces a full VFS resync (the stored audio may have been pruned meanwhile).
- **`KeyboardPlayer`** (`audio/keyboardPlayer.ts`) — the one PC-keyboard note player: kit resolution + held-key tracking. `useAppKeys` owns the global keydown/keyup listeners; views play through it.

## Rules that prevent recurring mistakes

- **The sequencer and the wavetable oscillator are C++ — `src/native/TxSeq.h` / `WtOsc.h`, registered in `src/native/Main.cpp`.** Changing them changes nothing until `scripts/build-elementary-wasm.sh` rebuilds the wasm and refreshes the renderer dists in **`vendor/elementary-js/`** (the source of truth; `package.json` depends on them via `file:`, so CI and fresh installs get the custom wasm without emsdk). The upstream fork lives in `vendor/elementary` (pinned at the web/offline v4.0.3 commit). After a rebuild: restart the dev server and clear `node_modules/.vite` if the browser still runs stale code.
- **txSeq channel contract moves in lockstep:** `engine/voiceSlotLayout.ts` (`MAX_SLOT_SIGNALS`, signal indexes, layout order), `player/txSeqData.ts` (packing), `src/native/TxSeq.h` (header layout, staccato indexes 10 / 2N+8), and `engine/compile.ts` (slot outlet = `slotGlobalIndex * MAX_SLOT_SIGNALS + signal` via `unpack`). Adding a lane means updating every one of them.
- **The txSeq ref is created once per host** (`useEngine` onReady, keyed `txseq`) — its identity and row clock survive recompiles. Live updates go through the ref setter (diffed props, no root activation); never `core.render` the txseq node alone (that would replace the roots).
- **Staccato is block-quantized and handled inside the node** — the graph never consumes the staccato channel.
- **Recompiles wipe param refs** (`paramRefs.clear()` resets them audible). After any structural recompile, mutes must be re-applied — `useEngine.applyMuteRefs` does this; keep calling it after `host.render`.
- **Never hand-roll track→slot mapping.** Use `mapPatternTracksToSlots` from `playbackData` — the per-pattern per-instrument counter increments even when a slot exceeds `slotCount`. Mute application and playback data must not drift.
- **Octave is one global** (`appStore.octave`). No local `useState` copies in views; `-`/`=` is handled once in `useAppKeys` — a second window listener double-fires.
- **Note keys are physical codes** (`CODE_TO_SEMITONE`: Z-row + Q-row). `KeyA` is not a piano key.
- **Keyboard routing per view:** `useAppKeys` handles the mixer (held notes via KeyboardPlayer) and forwards tracker keys to `useTrackerKeys.handleKeyDown` (writes cells + short pip) — the tracker hook has no listener of its own; InstrumentsView/SampleLibraryView have their own keydown handlers. Don't add global handling for those views without removing the view's handler.
- **TrackerGrid `muted`/`soloed` props are keyed 1-based** (`muted[ti + 1]`), not by track id.
- **Shared slots are a known limitation, not a bug:** two patterns can map different track numbers to the same (instrument, slot); mute refs are static, so current-pattern-last wins.
- **A crashing view must not blank the app:** `App` wraps the views in `ui/components/ErrorBoundary` (reset on view change). Repair bad data in `completeDoc`, not with guards in the view.
- **The host is inert until a user gesture** (autoplay policy) — synthetic/synthesized key events won't start the AudioContext.
- **Samples are referenced by id** (`Module.sampleId`, `ChannelEffect.sampleId`, `DrumKitSlot.sampleId`), never by position in a sorted list — adding or renaming a sample must not repoint anything. Modules with a `samplePicker` in `MODULE_DEFS` get one.
- **Section playback follows `appStore.currentStep`** (section + step index, resolved with `resolveStep`), never "the section containing `doc.patternId`" — playback rewrites `patternId`, and a pattern can sit in several sections or twice in one. Play-start rows are arrangement-global: use `playStartRow`.
- **Live notes read their song through `LiveNoteContext`** (`AudioHost` options): the app passes its stores, `SongPlayer` its loaded doc. `audio/` must not import `state/`, or the headless build drags the stores in.
- **The music clock is fitted, not polled:** `player/songClock.ts` estimates row boundaries from the times rows *change* in txseq events (they arrive late and whole), and `SongPlayer.position()` reads it at `AudioHost.outputTime` (what is heard). Don't interpolate from the last event alone — that is up to a row off.
- **Cue hand-overs never restart the node:** `planTransition` stages bridge → settle → target `update`s, driven by row events through `stepTransition` (the node keeps its row across updates and reads data modulo its length). A restart (`play`) resets the row clock and is only for `'now'` cues.
- **Elementary VFS keys are content hashes**; changing a conv/wave/sample module's `sampleId` is a structural change (forces recompile + VFS path change).
- **Wave modules play band-limited tables once they exist:** the compile reports the tables it builds (`WavetableTables.used` — a wave module that nothing reads builds none, and `outR` is built only when read); `audio/wavetableVfs` builds those from audio it decodes on demand, uploads them and bumps a revision that `useEngine`'s structural key includes. Until then — and for auditioned audio — the module reads the raw cycle. Never prune the VFS while tables wait for their graph (`useEngine` checks `busy()` and the rendered revision): a prune drops every table no node holds. The table layout is a contract with `WtOsc.h` `viewOf`.

## Electron build (feature/electron-build)

- `npm run electron:build` builds with `vite.electron.config.ts` (base `./`); `electron:dist` packages via electron-builder.
- The renderer needs COOP/COEP headers — `electron/main.ts` injects them for `file://` responses inside `app.whenReady().then(…)` (touching `session.defaultSession` earlier hangs the main process).
- `index.html` guards the service-worker registration with `location.protocol !== 'file:'`.
- The Electron bundle should hash-match the web build of the same commit (`index-*.js`) — a mismatch means a stale vite dep cache (`node_modules/.vite`): clear it and rebuild.
- Storage goes through `persist/storage.ts` (`StorageBackend`): OPFS on the web, the library folder (`~/Documents/Synthor`, main-process `electron/libraryFs.ts`) in Electron, or on the web a folder the user connected (`persist/webFolder.ts`, Chromium only; the handle lives in IndexedDB and is picked up in `loadStartupSong` before anything loads). Never call OPFS or `fs` directly from persist modules.
- Slow libraries never block silently: `trackReads` (`persist/storage.ts`) reports reads to `state/storageStatus`, and `ui/StorageStatus` shows a banner once one takes over a second ("unavailable" after 20 s). In Electron, `libraryFs` spots iCloud-evicted files (size > 0, 0 blocks), flags those reads as iCloud downloads, and prefetches every evicted file at startup. Test with `brctl evict <file>` on a library inside `~/Documents`.
- Library backup/restore (`persist/libraryBackup.ts`) covers `songs/`, `instruments/`, `samples/`; restoring merges and never overwrites.
- Electron app settings (incl. the appStore key-value store) live in `userData/settings.json` (`electron/appSettings.ts`), loaded synchronously by the preload so the store hydrates before first render.
- The preload is CommonJS (`electron/preload.cts` → `preload.cjs`) — Electron ignores `"type": "module"` for preloads. Its surface is typed in `src/persist/electronBridge.ts`; change both together.
- On first launch per renderer origin, browser-stored (OPFS) songs are copied into the library (`persist/importBrowserStorage.ts`); dev (`localhost:5193`) and packaged (`file://`) are separate origins.
- The File menu (`electron/appMenu.ts`) only sends a command (`menu:command`); `ui/appCommands.ts` runs it, and on the web ⌘S / ⇧⌘S / ⌘O reach the same function through `useAppKeys`. The `AppCommand` list lives in both `appMenu.ts` and `persist/electronBridge.ts`; change both together.
- Songs opened from the OS (double-click, "Open With", command line, a second launch) are queued in main (`electron/openFiles.ts`) until `SongCommandHost` takes them after the startup song loads; a single-instance lock routes second launches to the running app.
- `SYNTHOR_USER_DATA=<dir>` runs Electron on an isolated profile (put a `settings.json` there with `libraryPath` to redirect the library too).
- File › Change Library Folder… (and the Store tab's Change…) is main-process only (`electron/libraryFolder.ts`): it saves, optionally copies the library (merging, never overwriting), writes `libraryPath` and relaunches — the renderer never switches libraries live.
- Deploys: push a `deploy-vx.y.z` tag → web deploy (FTP) + Electron release (GitHub Releases) workflows. Both first run `scripts/stamp-version.mjs`, which writes the version into the logo's last row (`C-<major> <minor> <patch>`, the `v-*` digit slots in `public/favicon.svg`) and re-renders every PNG/ICNS icon from it. The logo's text is outlines (Menlo), so rendering needs no fonts — don't put `<text>` back.
- The library location is resolved in main before the window opens (`electron/libraryLocation.ts`): a folder the user chose (`libraryPath`) wins; otherwise the app's iCloud Drive folder when available (the first time, `~/Documents/Synthor` is copied in, merging and never overwriting, and `icloudLibrary` is recorded); otherwise `~/Documents/Synthor`, with a warning if the library had moved to iCloud. The renderer gets `libraryKind` and a one-time `libraryNotice`.
- iCloud Drive folder: the bundle ID is `nl.akiar.synthor`, container `iCloud.nl.akiar.synthor` (team `A42SG7SSPP`). `native/icloud` is an N-API Objective-C addon (`npm run electron:native`, shipped as `Resources/icloud.node`) that `electron/icloud.ts` uses to find the container. Only the main app gets `build/entitlements.mac.icloud.plist`, and only with the embedded Developer ID provisioning profile (CI secret `MAC_PROVISION_PROFILE_BASE64`); restricted entitlements without that profile keep the app from launching. The Windows `nsis.guid` is pinned to the old `com.synthor.app` value so installs upgrade in place. `npm run electron:native` also compiles the stamped icon PNGs into `build/Assets.car` (`scripts/build-asset-catalog.mjs`, `actool`) for `CFBundleIconName`, next to the `.icns`.
- Auto-update (`electron/updater.ts`, electron-updater) reads the `latest*.yml` feeds of the latest GitHub release; the release workflow must keep uploading them with the blockmaps and the mac `.zip` (macOS updates from the zip, and only Developer ID-signed builds). Artifact names must not contain spaces. It checks hourly and on focus and pushes an `UpdateStatus` (downloading with percent → ready) to the toolbar's `UpdateButton`; clicking it installs without a dialog. Installing waits for the renderer's save (`onSaveBeforeQuit`). Updating only runs in the packaged app.

## Testing — required on every code change

- Changes in `domain/`, `engine/`, `state/`, `persist/`, `player/playbackData` **ship a vitest** in the same folder. These are pure and have no excuse. Extend the existing `*.test.ts` next to the file rather than starting a parallel one.
- `src/native/` (C++) is **not unit-tested** — it ships with the vendored renderer. The txSeq node IS covered via the offline renderer in `src/engine/txSeq.test.ts` (SDK-wasm based).
- UI components ship jsdom/RTL **snapshot tests** colocated in `src/ui/*.test.tsx` with `// @vitest-environment jsdom` and `src/test/setup.ts` stubs. Seed stores via `resetStores()` from `src/ui/test/testUtils.tsx`; avoid locale/date-dependent output. Currently excluded: `App`, `ModularEditor`/`ModuleNode` (xyflow native deps), the `SampleEditor` shell + its dialogs (host/OPFS/decode flows — its gestures, edit commands and view math are pure modules in `ui/sampleEditor/` and tested), and canvas content (null-ctx guarded).
- Cover `audio/host`, `midi/`, and any UI logic too coupled for jsdom by `npm run typecheck` plus running the app.
- New logic that would be awkward to test belongs one layer down as a pure function, not inline in a view. That's what keeps coverage high.
- A schema change ships a `migrate` test that loads an old-version fixture.
- Before reporting done: `npm test` and `npm run typecheck`, both clean. Report failures, don't route around them.

## Style

- Function-first. Classes only for a mutable resource with a lifecycle (`AudioHost`, `KeyboardPlayer`, `ParamRefRegistry`); everything else is pure functions, stores and components. Don't wrap pure modules in classes.
- Respect layer direction: UI → state → engine → domain. The engine imports no React and no AudioContext.
- Don't grow `App.tsx` (~140 lines) or `docStore.ts` (~100 lines) — new features get a new module or view, wired in from there.
- Comments stay short, English, why-not-what.
