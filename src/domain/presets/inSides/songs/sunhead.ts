/**
 * Sunhead — after "The Girl with the Sun in Her Head": warm and hopeful, it
 * blooms slowly. A dorian (the raised sixth, F#, is its sunlight); a rolling
 * 16th arpeggio whose accents cycle in threes against the bar, so it seems to
 * phase; pads that swell; a gentle four-to-the-floor that arrives rather than
 * starts. Its own sound: a round, woody bass.
 */
import { arp, bassline, chordVoices, dyn, grid, line, merge, n, ns, shift, span, thin, up, type Part } from '../notation'
import { T, type PatternSpec, type SongSpec } from '../set'

const P = 64
const KICK = n('C2')
const SNARE = n('C4')
const HAT = n('C4')

// Am9 · Cmaj9 · Dadd9 · Em9: two bars each, voices led smoothly.
const MAIN = [ns('A3 C4 E4 B4'), ns('G3 B3 D4 E4'), ns('F#3 A3 D4 E4'), ns('G3 B3 D4 F#4')]
const MAIN_ROOTS = [n('A2'), n('C3'), n('D3'), n('E2')]
// Interlude: Em9 · Am9 · Bm7 · D — the dorian colours without the tonic's pull.
const DRIFT = [ns('G3 B3 D4 F#4'), ns('A3 C4 E4 B4'), ns('F#3 A3 D4 B4'), ns('F#3 A3 D4 E4')]
const DRIFT_ROOTS = [n('E2'), n('A2'), n('B2'), n('D3')]

/** Chords and roots for half `h` (0: the first two chords, 1: the last two) of a cycle */
const half = <X>(xs: X[], h: number) => xs.slice(h * 2, h * 2 + 2)

interface Groove {
  chords: number[][]
  roots: number[]
  drums: 0 | 1 | 2 | 3
  bass: string
  arpOrder?: number[]
  arpVol?: number
  lead?: Part
  chordVol?: number
  fillAtEnd?: boolean
  percSeed?: number
  tension?: Part
}

const ARP_ORDER = [0, 2, 3, 1, 2, 4]
const ARP_ACCENTS = [1, 0.5, 0.72]

/** Drums by level: 0 none, 1 kick and soft hats, 2 the groove, 3 everything */
function drums(level: number, fillAtEnd: boolean, seed: number): Partial<Record<number, Part>> {
  if (level === 0) return {}
  const kick = level === 1 ? grid('X-------X-------', KICK, P, 0.75) : grid('X---X---X---X---', KICK, P)
  const hats = level === 1 ? grid('--o---o---o---o-', HAT, P) : level === 2 ? grid('g-X=g-X=g-X=g-X=', HAT, P) : grid('xgX=xgX=xgX=xgXg', HAT, P)
  let snare = level >= 2 ? grid('----x-------x---', SNARE, P, level === 2 ? 0.7 : 0.9) : []
  if (level === 3) snare = merge(snare, thin(grid('-------g------g-', SNARE, P), 0.7, seed))
  // The last half bar rolls into the next pattern.
  if (fillAtEnd) snare = merge(span(snare, 0, 56), Array.from({ length: 8 }, (_, i) => ({ row: 56 + i, note: SNARE, len: 1, vol: 0.4 + i * 0.08 })))
  const percLine = "A5' - - E5' - - D5 - - A5' - E5 - - G5' -"
  const perc = level >= 2 ? thin(line(percLine, P, { vol: 0.5 }), level === 3 ? 0.9 : 0.6, seed) : []
  return { [T.kick]: kick, [T.hats]: hats, [T.snare]: snare, [T.perc]: perc }
}

function pattern(name: string, g: Groove): PatternSpec {
  const voices = chordVoices(g.chords, 32, P, { vol: g.chordVol ?? 0.4 })
  return {
    name,
    length: P,
    parts: {
      ...drums(g.drums, !!g.fillAtEnd, g.percSeed ?? 1),
      [T.bass]: bassline(g.roots, g.bass, P, { rowsPerRoot: 32 }),
      [T.chord1]: voices[0], [T.chord2]: voices[1], [T.chord3]: voices[2], [T.chord4]: voices[3],
      [T.arp]: arp(up(g.chords), 32, P, { order: g.arpOrder ?? ARP_ORDER, accents: ARP_ACCENTS, vol: g.arpVol ?? 0.6 }),
      ...(g.lead ? { [T.lead]: g.lead } : {}),
      ...(g.tension ? { [T.tension]: g.tension } : {}),
    },
  }
}

const BASS_LONG = 'R = = = = = = = = = = = - - O\' -'
const BASS_GROOVE = "R! - - R O' - R - - R - R O' - 5 -"
const BASS_GROOVE_B = "R! - R' - O - R - 5' - R - O' - R' -"
const BASS_DRIVE = "R! - R O' R - R O' R! - R O' 5 - O R'"

const LEAD_A = line('E5 = = = = = G5 = A5 = = = G5 = E5 = D5 = = = = = = = - - E5 = D5 = B4 =', P, { stepRows: 2, vol: 0.8 })
const LEAD_B = line('A4 = = = = = F#5 = E5 = = = D5 = = = B4 = = = = = = = - - D5 = E5 = G5 =', P, { stepRows: 2, vol: 0.8 })

const swell = (note: number, vol = 0.45): Part => [{ row: 0, note, len: P, vol }]

export const SUNHEAD: SongSpec = {
  id: 'sunhead',
  title: 'Sunhead',
  after: 'The Girl with the Sun in Her Head: a slow, warm bloom; a rolling arpeggio that seems to phase against the beat',
  insts: { bass: 'warmBass', arp: 'pluck' },
  sections: {
    arrive: [pattern('sunhead arrive', { chords: half(MAIN, 0), roots: half(MAIN_ROOTS, 0), drums: 0, bass: BASS_LONG, arpVol: 0.35, chordVol: 0.35, tension: swell(n('E5'), 0.3) })],
    calm: [
      pattern('sunhead calm A', { chords: half(MAIN, 0), roots: half(MAIN_ROOTS, 0), drums: 1, bass: BASS_LONG, arpVol: 0.5 }),
      pattern('sunhead calm B', { chords: half(MAIN, 1), roots: half(MAIN_ROOTS, 1), drums: 1, bass: BASS_LONG, arpVol: 0.5 }),
    ],
    stage1: [
      pattern('sunhead stage1 A', { chords: half(MAIN, 0), roots: half(MAIN_ROOTS, 0), drums: 2, bass: BASS_GROOVE, percSeed: 1 }),
      pattern('sunhead stage1 B', { chords: half(MAIN, 1), roots: half(MAIN_ROOTS, 1), drums: 2, bass: BASS_GROOVE, percSeed: 2 }),
      pattern('sunhead stage1 C', { chords: half(MAIN, 0), roots: half(MAIN_ROOTS, 0), drums: 2, bass: BASS_GROOVE_B, arpOrder: [0, 3, 1, 4, 2, 5], percSeed: 3 }),
      pattern('sunhead stage1 D', { chords: half(MAIN, 1), roots: half(MAIN_ROOTS, 1), drums: 2, bass: BASS_GROOVE_B, arpOrder: [0, 3, 1, 4, 2, 5], percSeed: 4, fillAtEnd: true }),
    ],
    interlude: [
      pattern('sunhead interlude A', { chords: half(DRIFT, 0), roots: half(DRIFT_ROOTS, 0), drums: 2, bass: BASS_GROOVE_B, arpOrder: [4, 2, 3, 0, 1, 2], percSeed: 5, lead: line('- - - - - - - - B4 = = = = = = = = = = = A4 = = = = = = = = = = =', P, { stepRows: 2, vol: 0.55 }) }),
      pattern('sunhead interlude B', { chords: half(DRIFT, 1), roots: half(DRIFT_ROOTS, 1), drums: 2, bass: BASS_GROOVE_B, arpOrder: [4, 2, 3, 0, 1, 2], percSeed: 6, lead: line('- - - - - - - - F#4 = = = = = = = A4 = = = = = = = = = = = = = = =', P, { stepRows: 2, vol: 0.55 }) }),
    ],
    'fill-in': [{
      ...pattern('sunhead fill-in', { chords: [MAIN[2], MAIN[3]], roots: [MAIN_ROOTS[2], MAIN_ROOTS[3]], drums: 2, bass: BASS_DRIVE, arpVol: 0.7 }),
      // The rise: the snare rolls in over the last two bars, the air swells up a fifth.
      parts: {
        ...pattern('x', { chords: [MAIN[2], MAIN[3]], roots: [MAIN_ROOTS[2], MAIN_ROOTS[3]], drums: 2, bass: BASS_DRIVE, arpVol: 0.7 }).parts,
        [T.snare]: merge(grid('----x-------x---', SNARE, 32, 0.7), shift(dyn(grid('x-x-x-x-xxxxxxxx', SNARE, 32), 0.3, 1, 32), 32)),
        [T.tension]: [{ row: 0, note: n('A4'), len: 32, vol: 0.35 }, { row: 32, note: n('E5'), len: 32, vol: 0.6 }],
      },
    }],
    chorus: [
      pattern('sunhead chorus A', { chords: half(MAIN, 0), roots: half(MAIN_ROOTS, 0), drums: 3, bass: BASS_DRIVE, arpVol: 0.7, chordVol: 0.45, lead: LEAD_A, percSeed: 7 }),
      pattern('sunhead chorus B', { chords: half(MAIN, 1), roots: half(MAIN_ROOTS, 1), drums: 3, bass: BASS_DRIVE, arpVol: 0.7, chordVol: 0.45, lead: LEAD_B, percSeed: 8, fillAtEnd: true }),
    ],
    break: [pattern('sunhead break', { chords: [MAIN[0], MAIN[2]], roots: [MAIN_ROOTS[0], MAIN_ROOTS[2]], drums: 0, bass: BASS_LONG, arpOrder: [0, -1, 2, -1, 3, -1, 1, -1], arpVol: 0.5, tension: swell(n('B4'), 0.35) })],
  },
}
