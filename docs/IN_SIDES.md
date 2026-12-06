# In Sides — a game song set

Four game songs in one project (`songs/in-sides.synthor`), after the moods of
Orbital's 1996 album *In Sides*. No melodies, chord sequences or sounds are
taken from it; what carries over is feeling, rhythm and atmosphere. Built for
Zwap: the same score contract as its current score, so the game conducts it
the way it conducts that one, and the game settings chain the songs so a long
session moves from one to the next.

The set is code: `src/domain/presets/inSides/` writes every pattern, and
`node scripts/run-ts.mjs scripts/in-sides.ts songs` builds the project (add an
output directory without `songs` and drop `--no-render` to also render MP3/WAV
previews and loudness per section).

## The songs

All at 124 BPM, 4 rows per beat, at home on A (so Zwap's A minor pentatonic
stingers fit each), in play order:

| Song | After | Mode | What makes it |
|---|---|---|---|
| **Sunhead** | *The Girl with the Sun in Her Head* | A dorian (the F# is its light) | Warm, slow bloom: Am9 · Cmaj9 · Dadd9 · Em9; a rolling 16th pluck arpeggio whose accents cycle in threes against the bar, so it seems to phase; four-to-the-floor that arrives gradually; round woody bass |
| **Clockwork Cabinet** | *The Box* | A harmonic minor | Cinematic and slightly sinister: a descending lament bass (A G# G F# F E D# E); a harpsichord ostinato grouped in threes, turning against the 4/4 like gears; a ticking clock; a half-time march that opens into a drive and a lifting chorus (F · G · Em · Am …) |
| **Octane** | *P.E.T.R.O.L.* | A minor, a phrygian B♭ | Urgent and mechanical, a chase: a 16th acid bassline on an A pedal, its filter sweeping over four bars (the `Cutoff` lane); broken beats that straighten in the chorus; a two-note siren; offbeat chord stabs |
| **Deep Water** | *Dŵr Budr* and *Out There Somewhere?* | A aeolian, a B♭ shadow | Dark slow water: sub drone with beating saws, half-time drums, drips and swells (Am(add9) · Fmaj7 · Dm9 · B♭maj7); its chorus breaks into the open (Am · F · C · G) at full tempo with a soaring lead |

Each song has the sections Zwap's conductor plays with, as `<song> <role>`:
`arrive` (a 4-bar entrance, played once when the song takes over), `calm`,
`stage1` (16 bars, four variations), `interlude`, `fill-in` (the build into the
chorus), `chorus` and `break`. Shared by all four: `menu`, `intro`, `danger`,
`lastMove` (a build on E), `gameover`, and the patterns `blast`,
`fill-cascade`, `fill-soft`, `fill-down` and `to-stage2` — drums and A-centred
harmony only, so they fit whichever song is playing. The arrangement reads as a
set list, so pressing play in the editor walks through each song.

## The contract (as Zwap's score)

- Every pattern has the 13 tracks: 1 kick, 2 snare/clap, 3 hats, 4 tuned
  percussion, 5 bass, 6–9 chords (one note each), 10 arp, 11 lead, 12 tension,
  13 stingers (empty, instrument `Stinger`, played live).
- Instruments: a shared kit (Kick, Snare, Hats, Perc, Pad, Pluck, Lead,
  Tension, Stinger) plus a signature sound per song on tracks 5 and 10: Warm
  Bass (Sunhead, Clockwork Cabinet), Acid Bass (Octane), Deep Bass (Deep Water)
  and Harpsichord (Clockwork Cabinet).
- Mixer: a drum bus, a pad bus (hall reverb) and a space bus (dotted-8th
  ping-pong echo and reverb) for arps, leads and stingers; a gentle master
  compressor.
- The mix is balanced role by role against Zwap's score (each track soloed,
  `scripts/render-song.ts … --stems`): choruses land around −18.5 dB RMS with
  peaks near −1.5 dB.

## How a game moves through it

- Play starts in Sunhead (`song.start`), through the shared `intro`.
- A song wanders between its own sections by energy (the DJ fades, swaps and
  cuts parts meanwhile). Near a level's end (85%) it heads for **its own**
  `fill-in` — a section's `peak` (new in this branch) names the way into the
  peak from there, since one project now holds four choruses.
- After a song's chorus (or its break) the grammar allows staying (break, calm)
  or handing over to the **next** song's `arrive`, about as likely either way.
  So songs change every level or two, always in order: Sunhead → Clockwork
  Cabinet → Octane → Deep Water → Sunhead.
- Moods (danger, last move, game over) are shared; danger returns to whichever
  song was playing.
- Visits last 2–4× a section's length (Zwap's score uses 4–8×), so each song
  gets through more of its sections. A simulated game (`inSides.test.ts`)
  checks the songs follow each other in order and each reaches its chorus. In
  simulation, with 3–5 minute levels the time splits roughly calm 22%, stage1
  30%, interlude 14%, chorus 25%, break 5%; with very short levels (under 2
  minutes) the chorus dominates, because it starts near the level's end and a
  level-up lets it play on. Tune `dj.stays` and section `bars` in the Game
  screen if Zwap's levels are short.

## For Zwap

- **Needs a player built from this branch** (or later): the project is schema
  19 (older players reject it), and the per-section `peak` is new. With an older
  player that read it, songs 2–4 would play but without heading for their
  choruses.
- The game settings live in the file (`doc.game`); Zwap's `music.ts` fallback
  doesn't need to change for them, but its section names won't match this set
  if it ever falls back.
- Cost: every song's instruments are compiled at once (one project, one graph),
  so the set has 16 voice slots against the current score's 13. Offline it
  renders at roughly 1.3× the current score's CPU. The engine backlog's shared
  voices per instrument would bring that down.

## Changing it

- A part: edit the song's file in `src/domain/presets/inSides/songs/` (the
  notation is in `notation.ts`: drum grids, step lines, chord voices, arps,
  basslines), rebuild with the script, and run `inSides.test.ts` — it checks the
  contract, each song's key (it caught two wrong notes while writing these), the
  chain, a simulated session, and each chorus's loudness.
- A level: the instrument's `level` in `instruments.ts`, then compare stems
  against the reference score with `scripts/render-song.ts <file> x <section> --stems`.
- A fifth song: a `SongSpec` in `songs/`, added to `IN_SIDES_SONGS` in
  `index.ts`; the chain closes the loop by itself.
