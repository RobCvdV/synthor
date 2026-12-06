/**
 * Deep Water — after "Dŵr Budr" and "Out There Somewhere?": dark, slow-moving
 * water that finally breaks into the open. A aeolian with a flat-second shadow
 * (B flat); a sub drone with beating saws; half-time drums that feel twice as
 * slow; drips (sparse high blips) and swells; then a chorus that bursts into a
 * full four-to-the-floor on a brighter progression with a soaring lead. Its own
 * sound: the deep reese bass.
 */
import { arp, bassline, chordVoices, drone, dyn, grid, line, merge, n, ns, riser, rng, roll, shift, thin, up, type Part } from '../notation'
import { T, type PatternSpec, type SongSpec } from '../set'

const P = 64
const KICK = n('C2')
const SNARE = n('C4')
const HAT = n('C4')

// Am(add9) · Fmaj7 · Dm9 · Bbmaj7 — two bars each; the B flat keeps it under water.
const DEPTH = [ns('A3 B3 C4 E4'), ns('A3 C4 E4 F4'), ns('A3 C4 D4 F4'), ns('Bb3 D4 F4 A4')]
const DEPTH_ROOTS = ns('A1 F1 D2 Bb1')
// Out in the open: Am · F · C · G.
const OPEN = [ns('A3 C4 E4 A4'), ns('A3 C4 F4 A4'), ns('G3 C4 E4 G4'), ns('G3 B3 D4 G4')]
const OPEN_ROOTS = ns('A1 F1 C2 G1')
const half = <X>(xs: X[], h: number) => xs.slice(h * 2, h * 2 + 2)

/** Drips: a few high notes of the pentatonic at seeded places */
function drips(seed: number, count: number, vol = 0.45): Part {
  const r = rng(seed)
  const pool = ns('A6 E6 C7 G6 D7 A5')
  const rows = new Set<number>()
  while (rows.size < count) rows.add(Math.floor(r() * P))
  return [...rows].sort((a, b) => a - b).map((row) => ({ row, note: pool[Math.floor(r() * pool.length)], len: 1, vol: vol * (0.6 + 0.4 * r()) }))
}

/** Drums by level: 0 drips, 1 a heartbeat, 2 half-time, 3 the open drive */
function drums(level: number, seed: number, fillAtEnd = false): Partial<Record<number, Part>> {
  if (level === 0) return { [T.perc]: drips(seed, 5) }
  if (level === 1) return { [T.kick]: grid('X---------------', KICK, P, 0.8), [T.hats]: grid('------o-------o-', HAT, P, 0.8), [T.perc]: drips(seed, 6) }
  if (level === 2) {
    return {
      [T.kick]: grid('X---------X-----', KICK, P),
      [T.snare]: merge(grid('--------X-------', SNARE, P), thin(grid('---------------g', SNARE, P), 0.5, seed)),
      [T.hats]: grid('g-o-g-o-g-o-g-x-', HAT, P),
      [T.perc]: drips(seed, 4),
    }
  }
  let snare = merge(grid('----X-------X---', SNARE, P), thin(grid('-----------g---g', SNARE, P), 0.6, seed))
  if (fillAtEnd) snare = merge(snare.filter((e) => e.row < 48), roll(SNARE, 16, 0.4, 1, 48))
  return {
    [T.kick]: grid('X---X---X---X---', KICK, P),
    [T.snare]: snare,
    [T.hats]: grid('xgX=xgX=xgX=xgXg', HAT, P),
    [T.perc]: thin(line("- - E5' - - - A5' - - - E5' - - C6' - -", P, { vol: 0.5 }), 0.8, seed),
  }
}

interface Depth {
  chords: number[][]
  roots: number[]
  drums: number
  bass: string
  drops?: number
  chordVol?: number
  lead?: Part
  tension?: Part
  seed?: number
  fillAtEnd?: boolean
}

function pattern(name: string, g: Depth): PatternSpec {
  const voices = chordVoices(g.chords, 32, P, { vol: g.chordVol ?? 0.42 })
  return {
    name,
    length: P,
    parts: {
      ...drums(g.drums, g.seed ?? 1, g.fillAtEnd),
      [T.bass]: bassline(g.roots, g.bass, P, { rowsPerRoot: 32 }),
      [T.chord1]: voices[0], [T.chord2]: voices[1], [T.chord3]: voices[2], [T.chord4]: voices[3],
      // Slow drops of the arpeggio: dotted 8ths, the echo turning them into ripples.
      ...(g.drops !== undefined ? { [T.arp]: arp(up(g.chords), 32, P, { order: [3, 1, 2, 0, 2, 1], stepRows: 3, accents: [1, 0.6], vol: g.drops }) } : {}),
      ...(g.lead ? { [T.lead]: g.lead } : {}),
      ...(g.tension ? { [T.tension]: g.tension } : {}),
    },
  }
}

const BASS_DRONE = 'R = = = = = = = = = = = = = = = = = = = = = = = = = = = - - O\' -'
const BASS_PULSE = "R = = - - - R' - R = = - - - O' - R = = - - - R' - R = - - 5' - O' -"
const BASS_OPEN = "R! - O R' - R O' - R! - O R' - R 5 O'"

const SOAR_A = line('E5 = = = = = = = = = = = G5 = A5 = C6 = = = = = = = B5 = = = A5 = G5 =', P, { stepRows: 2, vol: 0.8 })
const SOAR_B = line('E5 = = = = = = = D5 = = = C5 = D5 = E5 = = = = = = = = = = = - - - -', P, { stepRows: 2, vol: 0.8 })

export const DEEPWATER: SongSpec = {
  id: 'deepwater',
  title: 'Deep Water',
  after: 'Dŵr Budr and Out There Somewhere?: dark, slow water, half-time; then it breaks into the open',
  insts: { bass: 'deepBass', arp: 'pluck' },
  energy: { calm: 1.6, stage1: 2.6, interlude: 2.3 },
  sections: {
    arrive: [pattern('deepwater arrive', { chords: half(DEPTH, 0), roots: half(DEPTH_ROOTS, 0), drums: 0, bass: BASS_DRONE, chordVol: 0.3, tension: drone(n('A3'), P, 0.3), seed: 9 })],
    calm: [
      pattern('deepwater calm A', { chords: half(DEPTH, 0), roots: half(DEPTH_ROOTS, 0), drums: 1, bass: BASS_DRONE, drops: 0.35, seed: 1 }),
      pattern('deepwater calm B', { chords: half(DEPTH, 1), roots: half(DEPTH_ROOTS, 1), drums: 1, bass: BASS_DRONE, drops: 0.35, seed: 2 }),
    ],
    stage1: [
      pattern('deepwater stage1 A', { chords: half(DEPTH, 0), roots: half(DEPTH_ROOTS, 0), drums: 2, bass: BASS_PULSE, drops: 0.45, seed: 3 }),
      pattern('deepwater stage1 B', { chords: half(DEPTH, 1), roots: half(DEPTH_ROOTS, 1), drums: 2, bass: BASS_PULSE, drops: 0.45, seed: 4 }),
      pattern('deepwater stage1 C', { chords: half(DEPTH, 0), roots: half(DEPTH_ROOTS, 0), drums: 2, bass: BASS_PULSE, drops: 0.5, tension: drone(n('E4'), P, 0.3), seed: 5 }),
      pattern('deepwater stage1 D', { chords: half(DEPTH, 1), roots: half(DEPTH_ROOTS, 1), drums: 2, bass: BASS_PULSE, drops: 0.5, tension: drone(n('F4'), P, 0.3), seed: 6 }),
    ],
    interlude: [
      pattern('deepwater interlude A', { chords: half(DEPTH, 0), roots: half(DEPTH_ROOTS, 0), drums: 1, bass: BASS_DRONE, drops: 0.55, lead: line('- - - - - - - - C5 = = = = = = = = = = = B4 = = = = = = = - - - -', P, { stepRows: 2, vol: 0.5 }), seed: 7 }),
      pattern('deepwater interlude B', { chords: half(DEPTH, 1), roots: half(DEPTH_ROOTS, 1), drums: 1, bass: BASS_DRONE, drops: 0.55, lead: line('- - - - - - - - D5 = = = = = = = = = = = C5 = = = = = = = - - - -', P, { stepRows: 2, vol: 0.5 }), seed: 8 }),
    ],
    'fill-in': [(() => {
      // Rising out of the water: Dm9 to an E that wants the open A, everything swelling.
      const p = pattern('deepwater fill-in', { chords: [DEPTH[2], ns('G#3 B3 D4 E4')], roots: ns('D2 E2'), drums: 2, bass: BASS_PULSE, drops: 0.6 })
      return { ...p, parts: { ...p.parts, [T.kick]: grid('X---X---X---X---', KICK, P), [T.snare]: shift(roll(SNARE, 32, 0.3, 1), 32), [T.tension]: riser(ns('A4 B4 C5 D5 E5 F5 G5 G#5'), 8, 0.3, 0.85) } }
    })()],
    chorus: [
      pattern('deepwater chorus A', { chords: half(OPEN, 0), roots: half(OPEN_ROOTS, 0), drums: 3, bass: BASS_OPEN, drops: 0.6, chordVol: 0.48, lead: SOAR_A, seed: 10 }),
      pattern('deepwater chorus B', { chords: half(OPEN, 1), roots: half(OPEN_ROOTS, 1), drums: 3, bass: BASS_OPEN, drops: 0.6, chordVol: 0.48, lead: SOAR_B, seed: 11, fillAtEnd: true }),
    ],
    break: [pattern('deepwater break', { chords: [DEPTH[0], DEPTH[3]], roots: ns('A1 Bb1'), drums: 0, bass: BASS_DRONE, drops: 0.4, tension: dyn(drone(n('E4'), P, 0.4), 1), seed: 12 })],
  },
}
