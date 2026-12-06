/**
 * Clockwork Cabinet — after "The Box": a cinematic, slightly sinister
 * mechanism. A harmonic minor over a descending lament bass (A G# G F# F E D# E);
 * a harpsichord ostinato grouped in threes, turning against the 4/4 like gears;
 * a ticking clock; a half-time march that only opens into four-to-the-floor in
 * the chorus. Its own sound: the harpsichord.
 */
import { arp, bassline, chordVoices, drone, dyn, grid, line, merge, n, ns, riser, roll, shift, thin, up, type Part } from '../notation'
import { T, type PatternSpec, type SongSpec } from '../set'

const P = 64
const KICK = n('C2')
const SNARE = n('C4')
const HAT = n('C4')

// The lament: Am · E/G# · Am/G · D/F# · Dm/F · Am/E · B7/D# · E — one bar each.
const LAMENT = [ns('A3 C4 E4 A4'), ns('G#3 B3 E4 G#4'), ns('G3 C4 E4 A4'), ns('F#3 A3 D4 A4'), ns('F3 A3 D4 F4'), ns('E3 A3 C4 E4'), ns('D#3 F#3 A3 B3'), ns('E3 G#3 B3 E4')]
const LAMENT_ROOTS = ns('A2 G#2 G2 F#2 F2 E2 D#2 E2')
// The chorus lifts: F · G · Em · Am · F · G · Esus4 · E.
const LIFT = [ns('F3 A3 C4 F4'), ns('G3 B3 D4 G4'), ns('G3 B3 E4 G4'), ns('A3 C4 E4 A4'), ns('F3 A3 C4 F4'), ns('G3 B3 D4 G4'), ns('E3 A3 B3 E4'), ns('E3 G#3 B3 E4')]
const LIFT_ROOTS = ns('F2 G2 E2 A2 F2 G2 E2 E2')

const half = <X>(xs: X[], h: number) => xs.slice(h * 4, h * 4 + 4)

// Gears: a three-step figure against four-step beats meets itself again every three beats.
const GEARS = [0, 1, 2]
const GEARS_WIDE = [0, 2, 1, 3, 2, 1]
const GEAR_ACCENTS = [1, 0.5, 0.65]

/** Drums by level: 0 the clock only, 1 half-time march, 2 march with toms, 3 the full drive */
function drums(level: number, seed: number, fillAtEnd = false): Partial<Record<number, Part>> {
  const clock = line("E6' - B5' - E6' - B5' - E6' - B5' - E6' - B5' -", P, { vol: 0.4 })
  if (level === 0) return { [T.perc]: clock }
  if (level === 1) {
    return {
      [T.kick]: grid('X---------x-----', KICK, P, 0.9),
      [T.snare]: grid('--------X-------', SNARE, P, 0.75),
      [T.hats]: grid('o-g-o-g-o-g-o-g-', HAT, P),
      [T.perc]: thin(clock, 0.8, seed),
    }
  }
  const toms = line("- - - - - - - - - - A3' - E3' - A3 -", P, { vol: 0.6 })
  const kick = level === 2 ? grid('X---------x-----', KICK, P) : grid('X---X---X---X---', KICK, P)
  let snare = level === 2 ? merge(grid('--------X-------', SNARE, P, 0.85), thin(grid('-------------g-g', SNARE, P), 0.6, seed)) : merge(grid('----X-------X---', SNARE, P), thin(grid('-------g------gg', SNARE, P), 0.7, seed))
  if (fillAtEnd) snare = merge(snare.filter((e) => e.row < 48), roll(SNARE, 16, 0.4, 1, 48))
  return {
    [T.kick]: kick,
    [T.snare]: snare,
    [T.hats]: level === 2 ? grid('o-g-x-g-o-g-x-g-', HAT, P) : grid('xgx=xgx=xgx=xgxg', HAT, P),
    [T.perc]: level === 2 ? toms : merge(thin(clock, 0.5, seed), toms),
  }
}

interface Part8 {
  chords: number[][]
  roots: number[]
  drums: number
  bass: string
  gears?: number[]
  gearVol?: number
  chordVol?: number
  lead?: Part
  tension?: Part
  seed?: number
  fillAtEnd?: boolean
}

function pattern(name: string, g: Part8): PatternSpec {
  const voices = chordVoices(g.chords, 16, P, { vol: g.chordVol ?? 0.38 })
  return {
    name,
    length: P,
    parts: {
      ...drums(g.drums, g.seed ?? 1, g.fillAtEnd),
      [T.bass]: bassline(g.roots, g.bass, P, { rowsPerRoot: 16 }),
      [T.chord1]: voices[0], [T.chord2]: voices[1], [T.chord3]: voices[2], [T.chord4]: voices[3],
      [T.arp]: arp(up(g.chords), 16, P, { order: g.gears ?? GEARS, accents: GEAR_ACCENTS, vol: g.gearVol ?? 0.6 }),
      ...(g.lead ? { [T.lead]: g.lead } : {}),
      ...(g.tension ? { [T.tension]: g.tension } : {}),
    },
  }
}

const BASS_SLOW = 'R = = = = = = = R = = = = = - -'
// Octaves only: the lament's bass notes are inversions, so a fifth above them can fall outside the chord.
const BASS_WALK = "R - O' - R - O' - R - O' - R - O -"
const BASS_DRIVE = "R! - O R' R - O R' R! - O R' 5 - O R'"

// Lead lines, 8th steps (four bars a pattern).
const THEME_LAMENT_A = line('E5 = = = = = = = E5 = = = D5 = = = C5 = = = = = = = D5 = = = = = = =', P, { stepRows: 2, vol: 0.6 })
const THEME_LAMENT_B = line('F5 = = = = = E5 = C5 = = = = = = = B4 = = = A4 = = = G#4 = = = = = = =', P, { stepRows: 2, vol: 0.6 })
const THEME_LIFT_A = line('A4 = = = C5 = = = B4 = = = D5 = = = E5 = = = = = D5 = C5 = = = = = = =', P, { stepRows: 2, vol: 0.8 })
const THEME_LIFT_B = line('A4 = = = C5 = F5 = E5 = = = D5 = B4 = C5 = = = = = B4 = G#4 = = = = = = =', P, { stepRows: 2, vol: 0.8 })

export const CABINET: SongSpec = {
  id: 'cabinet',
  title: 'Clockwork Cabinet',
  after: 'The Box: a cinematic harpsichord figure, a lament bass, a march that turns into a drive',
  insts: { bass: 'warmBass', arp: 'harpsi' },
  energy: { stage1: 2.6, interlude: 2.8 },
  sections: {
    arrive: [pattern('cabinet arrive', { chords: half(LAMENT, 0), roots: half(LAMENT_ROOTS, 0), drums: 0, bass: BASS_SLOW, gearVol: 0.4, chordVol: 0.28, tension: drone(n('E5'), P, 0.25) })],
    calm: [
      pattern('cabinet calm A', { chords: half(LAMENT, 0), roots: half(LAMENT_ROOTS, 0), drums: 0, bass: BASS_SLOW, gearVol: 0.5 }),
      pattern('cabinet calm B', { chords: half(LAMENT, 1), roots: half(LAMENT_ROOTS, 1), drums: 0, bass: BASS_SLOW, gearVol: 0.5 }),
    ],
    stage1: [
      pattern('cabinet stage1 A', { chords: half(LAMENT, 0), roots: half(LAMENT_ROOTS, 0), drums: 1, bass: BASS_WALK, seed: 1 }),
      pattern('cabinet stage1 B', { chords: half(LAMENT, 1), roots: half(LAMENT_ROOTS, 1), drums: 1, bass: BASS_WALK, seed: 2 }),
      pattern('cabinet stage1 C', { chords: half(LAMENT, 0), roots: half(LAMENT_ROOTS, 0), drums: 2, bass: BASS_WALK, gears: GEARS_WIDE, seed: 3 }),
      pattern('cabinet stage1 D', { chords: half(LAMENT, 1), roots: half(LAMENT_ROOTS, 1), drums: 2, bass: BASS_WALK, gears: GEARS_WIDE, seed: 4, fillAtEnd: true }),
    ],
    interlude: [
      pattern('cabinet interlude A', { chords: half(LAMENT, 0), roots: half(LAMENT_ROOTS, 0), drums: 2, bass: BASS_WALK, gears: GEARS_WIDE, lead: THEME_LAMENT_A, seed: 5 }),
      pattern('cabinet interlude B', { chords: half(LAMENT, 1), roots: half(LAMENT_ROOTS, 1), drums: 2, bass: BASS_WALK, gears: GEARS_WIDE, lead: THEME_LAMENT_B, seed: 6 }),
    ],
    'fill-in': [(() => {
      // On the dominant: E held under the gears, the snare rolling in, the strings climbing.
      const p = pattern('cabinet fill-in', { chords: [LIFT[6], LIFT[6], LIFT[7], LIFT[7]], roots: ns('E2 E2 E2 E2'), drums: 2, bass: BASS_DRIVE, gears: [0, 1, 2, 3], gearVol: 0.65 })
      return { ...p, parts: { ...p.parts, [T.snare]: merge(grid('--------X-------', SNARE, 32, 0.8), shift(roll(SNARE, 32, 0.3, 1), 32)), [T.tension]: riser(ns('E4 F#4 G#4 A4 B4 C5 D#5 E5'), 8, 0.3, 0.8) } }
    })()],
    chorus: [
      pattern('cabinet chorus A', { chords: half(LIFT, 0), roots: half(LIFT_ROOTS, 0), drums: 3, bass: BASS_DRIVE, gears: GEARS_WIDE, gearVol: 0.65, chordVol: 0.44, lead: THEME_LIFT_A, seed: 7 }),
      pattern('cabinet chorus B', { chords: half(LIFT, 1), roots: half(LIFT_ROOTS, 1), drums: 3, bass: BASS_DRIVE, gears: GEARS_WIDE, gearVol: 0.65, chordVol: 0.44, lead: THEME_LIFT_B, seed: 8, fillAtEnd: true }),
    ],
    break: [{
      ...pattern('cabinet break', { chords: [LAMENT[0], LAMENT[2], LAMENT[4], LAMENT[7]], roots: ns('A2 G2 F2 E2'), drums: 0, bass: BASS_SLOW, gears: [0, -1, -1, 2, -1, -1, 1, -1], gearVol: 0.5, tension: dyn(drone(n('A4'), P, 0.4), 1) }),
    }],
  },
}
