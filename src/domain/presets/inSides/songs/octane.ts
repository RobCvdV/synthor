/**
 * Octane — after "P.E.T.R.O.L.": urgent and mechanical, a chase. A minor with
 * a phrygian bite (B flat); a 16th acid bassline whose filter sweeps over four
 * bars (the "Cutoff" lane); broken beats that straighten into a drive; a
 * two-note siren; offbeat chord stabs in the chorus. Its own sound: the acid bass.
 */
import { arp, bassline, chordVoices, drone, dyn, grid, line, merge, n, ns, riser, roll, shift, thin, up, type Part } from '../notation'
import { T, type PatternSpec, type SongSpec } from '../set'

const P = 64
const KICK = n('C2')
const SNARE = n('C4')
const HAT = n('C4')

// Am · Am · F · G | Am · Am · Bb · E — a bar each; the B flat is the danger, the E the pull home.
const RUN = [ns('A3 C4 E4 A4'), ns('A3 C4 E4 A4'), ns('A3 C4 F4 A4'), ns('G3 B3 D4 G4'), ns('A3 C4 E4 A4'), ns('A3 C4 E4 A4'), ns('Bb3 D4 F4 Bb4'), ns('G#3 B3 E4 G#4')]
// The acid line keeps its A pedal under the F (its seventh and flat second over F would leave the key).
const RUN_ROOTS = ns('A2 A2 A2 G2 A2 A2 Bb2 E2')
const half = <X>(xs: X[], h: number) => xs.slice(h * 4, h * 4 + 4)

// The acid line: root pedal, the octave, the seventh and the flat second biting in.
const ACID = "R! R' O R' R 7 R' O! R' R b' R O' R 5' R"
const ACID_B = "R! - O R' R - 7 O! R' R - b R O' - R"
const ACID_SPARSE = "R! - - R' - - O' - R - - R' - - 7' -"

/** The filter lane: a slow sweep over the pattern, from `lo` to `hi` and back */
const sweep = (lo: number, hi: number): number[] =>
  Array.from({ length: P }, (_, r) => Math.round((lo + (hi - lo) * Math.sin((Math.PI * r) / P)) * 100) / 100)

/** Drums by level: 0 hats only, 1 broken beat, 2 broken with perc, 3 the drive */
function drums(level: number, seed: number, fillAtEnd = false): Partial<Record<number, Part>> {
  const hats16 = grid('xgxgXgxgxgxgXgxg', HAT, P, 0.85)
  if (level === 0) return { [T.hats]: thin(hats16, 0.7, seed) }
  const kick = level === 3 ? grid('X---X---X---X-x-', KICK, P) : grid('X-----X---X-----', KICK, P)
  let snare = level === 3 ? merge(grid('----X-------X---', SNARE, P), thin(grid('-------g-g----gg', SNARE, P), 0.8, seed)) : merge(grid('----X-------X---', SNARE, P, 0.9), thin(grid('-------g------g-', SNARE, P), 0.7, seed))
  if (fillAtEnd) snare = merge(snare.filter((e) => e.row < 56), roll(SNARE, 8, 0.5, 1, 56))
  const metal = line("- - A6' - - - E6' - - A6' - - E6 - - -", P, { vol: 0.45 })
  return {
    [T.kick]: kick,
    [T.snare]: snare,
    [T.hats]: level === 3 ? grid('xgX=xgX=xgX=xgxg', HAT, P) : hats16,
    ...(level >= 2 ? { [T.perc]: thin(metal, 0.85, seed) } : {}),
  }
}

interface Run {
  half: 0 | 1
  drums: number
  acid: string
  lo: number
  hi: number
  stabs?: boolean
  chordVol?: number
  seq?: number
  lead?: Part
  siren?: boolean
  seed?: number
  fillAtEnd?: boolean
}

/** The siren: two notes a semitone apart, swapping every half bar */
const siren = (low: string, high: string, vol = 0.32): Part => line(`${low} = = = = = = = ${high} = = = = = = =`, P, { vol })

function pattern(name: string, g: Run): PatternSpec {
  const chords = half(RUN, g.half)
  // Sustained pads, or offbeat stabs that pump against the kick.
  const voices = g.stabs
    ? chordVoices(chords, 16, P, { vol: g.chordVol ?? 0.5, rhythm: [2, 6, 10, 14], strike: 2 })
    : chordVoices(chords, 16, P, { vol: g.chordVol ?? 0.3 })
  return {
    name,
    length: P,
    parts: {
      ...drums(g.drums, g.seed ?? 1, g.fillAtEnd),
      [T.bass]: bassline(half(RUN_ROOTS, g.half), g.acid, P, { rowsPerRoot: 16 }),
      [T.chord1]: voices[0], [T.chord2]: voices[1], [T.chord3]: voices[2], [T.chord4]: voices[3],
      ...(g.seq !== undefined ? { [T.arp]: arp(up(chords), 16, P, { order: [0, 2, 1], accents: [1, 0.45, 0.7, 0.45], vol: g.seq }) } : {}),
      ...(g.lead ? { [T.lead]: g.lead } : {}),
      ...(g.siren ? { [T.tension]: siren('E5', 'F5') } : {}),
    },
    lanes: { [T.bass]: { type: 'Cutoff', values: sweep(g.lo, g.hi) } },
  }
}

const HOOK_A = line('A5! - C6 - A5 - G5 - E5 = = = - - G5 A5 F5! - A5 - F5 - E5 - D5 = = = G5 = = =', P, { stepRows: 2, vol: 0.75 })
const HOOK_B = line('A5! - C6 - A5 - G5 - E5 = = = - - C6 A5 Bb5! - D6 - Bb5 - A5 - G#5 = = = B5 = = =', P, { stepRows: 2, vol: 0.75 })

export const OCTANE: SongSpec = {
  id: 'octane',
  title: 'Octane',
  after: 'P.E.T.R.O.L.: urgent, mechanical, a chase; acid bass, broken beats, a siren',
  insts: { bass: 'acidBass', arp: 'pluck' },
  energy: { calm: 2, stage1: 3, interlude: 2.8 },
  sections: {
    arrive: [{ ...pattern('octane arrive', { half: 0, drums: 0, acid: ACID_SPARSE, lo: 0.05, hi: 0.3, chordVol: 0.22 }), parts: { ...pattern('x', { half: 0, drums: 0, acid: ACID_SPARSE, lo: 0.05, hi: 0.3, chordVol: 0.22 }).parts, [T.tension]: siren('E5', 'F5', 0.22) } }],
    calm: [
      pattern('octane calm A', { half: 0, drums: 0, acid: ACID_SPARSE, lo: 0.1, hi: 0.4 }),
      pattern('octane calm B', { half: 1, drums: 0, acid: ACID_SPARSE, lo: 0.1, hi: 0.45 }),
    ],
    stage1: [
      pattern('octane stage1 A', { half: 0, drums: 1, acid: ACID, lo: 0.1, hi: 0.5, seed: 1 }),
      pattern('octane stage1 B', { half: 1, drums: 1, acid: ACID, lo: 0.15, hi: 0.6, seed: 2 }),
      pattern('octane stage1 C', { half: 0, drums: 2, acid: ACID_B, lo: 0.2, hi: 0.7, seq: 0.45, seed: 3 }),
      pattern('octane stage1 D', { half: 1, drums: 2, acid: ACID_B, lo: 0.25, hi: 0.8, seq: 0.45, seed: 4, fillAtEnd: true }),
    ],
    interlude: [
      pattern('octane interlude A', { half: 0, drums: 2, acid: ACID_B, lo: 0.1, hi: 0.4, seq: 0.55, siren: true, seed: 5 }),
      pattern('octane interlude B', { half: 1, drums: 2, acid: ACID_B, lo: 0.1, hi: 0.5, seq: 0.55, siren: true, seed: 6 }),
    ],
    'fill-in': [(() => {
      // Everything winds up: the filter opens all the way, the snare rolls, the siren climbs.
      const p = pattern('octane fill-in', { half: 1, drums: 2, acid: ACID, lo: 0.3, hi: 1, seq: 0.6 })
      return {
        ...p,
        parts: { ...p.parts, [T.snare]: merge(grid('----X-------X---', SNARE, 32, 0.8), shift(roll(SNARE, 32, 0.3, 1), 32)), [T.tension]: riser(ns('E5 F5 G5 G#5 A5 Bb5 B5 C6'), 8, 0.3, 0.8) },
        lanes: { [T.bass]: { type: 'Cutoff', values: Array.from({ length: P }, (_, r) => Math.round((0.3 + 0.7 * (r / P)) * 100) / 100) } },
      }
    })()],
    chorus: [
      pattern('octane chorus A', { half: 0, drums: 3, acid: ACID, lo: 0.35, hi: 0.85, stabs: true, seq: 0.5, lead: HOOK_A, seed: 7 }),
      pattern('octane chorus B', { half: 1, drums: 3, acid: ACID, lo: 0.35, hi: 0.9, stabs: true, seq: 0.5, lead: HOOK_B, seed: 8, fillAtEnd: true }),
    ],
    break: [{
      ...pattern('octane break', { half: 0, drums: 0, acid: ACID_SPARSE, lo: 0.05, hi: 0.25, chordVol: 0.32 }),
      parts: { ...pattern('x', { half: 0, drums: 0, acid: ACID_SPARSE, lo: 0.05, hi: 0.25, chordVol: 0.32 }).parts, [T.tension]: dyn(drone(n('E5'), P, 0.35), 1) },
    }],
  },
}
