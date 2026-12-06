/**
 * A small language for writing tracker patterns in code: notes by name, chords,
 * drum grids, step sequences, arpeggios and basslines, all as note events that
 * become a track's cells. Pure and deterministic (variation uses a seeded RNG).
 */
import { emptyCells } from '../../factory'
import type { Cell } from '../../types'

/** Rows per beat and per bar: the set is written at 4 rows per beat in 4/4 */
export const BEAT = 4
export const BAR = 16

/** A note on a track: `len` rows held (1 = a single row), `vol` 0..1 (absent = full) */
export interface NoteEvent {
  row: number
  note: number
  len: number
  vol?: number
}

export type Part = NoteEvent[]

const NAMES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** MIDI note of a name like `A3`, `F#4`, `Bb2` (C4 = 60) */
export function n(name: string): number {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name)
  if (!m) throw new Error(`bad note name ${name}`)
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0
  return 12 * (Number(m[3]) + 1) + NAMES[m[1]] + acc
}

/** Several notes by name: `ns('A3 C4 E4')` */
export const ns = (names: string): number[] => names.trim().split(/\s+/).map(n)

/** A deterministic random source (mulberry32): the same seed writes the same variation */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A drum grid, one character per row, repeated to `length`:
 * `X` full, `x` 0.8, `o` 0.55, `g` a ghost (0.3), `-`/`.` rest, `=` holds the hit before.
 * `scale` multiplies every velocity.
 */
export function grid(pattern: string, note: number, length: number, scale = 1): Part {
  const steps = pattern.replace(/\s|\|/g, '')
  const vel: Record<string, number> = { X: 1, x: 0.8, o: 0.55, g: 0.3 }
  const out: Part = []
  for (let row = 0; row < length; row++) {
    const ch = steps[row % steps.length]
    if (ch === '=' && out.length > 0 && out[out.length - 1].row + out[out.length - 1].len === row) {
      out[out.length - 1].len++
    } else if (vel[ch] !== undefined) {
      out.push({ row, note, len: 1, vol: Math.min(1, vel[ch] * scale) })
    }
  }
  return out
}

/**
 * A step line over `notes`: one token per step of `stepRows` rows. A token is a
 * note name, a digit (an index into `palette`), `-` rest or `=` to hold the step
 * before; a trailing `!` accents (full), `'` softens (0.5). Repeats to `length`.
 */
export function line(tokens: string, length: number, opts: { stepRows?: number; vol?: number; palette?: number[]; offset?: number } = {}): Part {
  const step = opts.stepRows ?? 1
  const words = tokens.trim().split(/\s+/)
  const out: Part = []
  for (let i = 0, row = opts.offset ?? 0; row < length; i++, row += step) {
    const raw = words[i % words.length]
    const accent = raw.endsWith('!') ? 1 : raw.endsWith("'") ? 0.5 : undefined
    const w = raw.replace(/[!']$/, '')
    if (w === '-' || w === '.') continue
    if (w === '=') {
      const last = out[out.length - 1]
      if (last && last.row + last.len === row) last.len += step
      continue
    }
    const note = /^\d+$/.test(w) ? opts.palette![Number(w)] : n(w)
    out.push({ row, note, len: step, vol: accent ?? opts.vol })
  }
  return out
}

/** Notes held from `row` for `len` rows: one per chord voice gets its own track */
export const held = (row: number, note: number, len: number, vol?: number): NoteEvent => ({ row, note, len, vol })

/**
 * Chord voices for the chord tracks: `chords[i]` lasts `rows` rows; voice `v`
 * of each chord goes on chord track `v`. `rhythm` (optional) re-strikes each
 * chord on those rows within its span, held `strike` rows.
 */
export function chordVoices(chords: number[][], rows: number, length: number, opts: { vol?: number; rhythm?: number[]; strike?: number } = {}): Part[] {
  const voices = Math.max(...chords.map((c) => c.length))
  const parts: Part[] = Array.from({ length: voices }, () => [])
  for (let start = 0, i = 0; start < length; start += rows, i++) {
    const chord = chords[i % chords.length]
    chord.forEach((note, v) => {
      if (!opts.rhythm) {
        parts[v].push({ row: start, note, len: Math.min(rows, length - start), vol: opts.vol })
        return
      }
      for (const r of opts.rhythm) {
        if (r < rows && start + r < length) parts[v].push({ row: start + r, note, len: Math.min(opts.strike ?? 2, length - start - r), vol: opts.vol })
      }
    })
  }
  return parts
}

/**
 * An arpeggio: each step (`stepRows` rows) plays `order[k]` — an index into the
 * current chord's tones, wrapping up an octave past its end. `accents` (per step,
 * repeating) shapes the velocity — an odd-length accent cycle against the 4/4
 * steps gives the rolling, phasing feel.
 */
export function arp(chords: number[][], rowsPerChord: number, length: number, opts: { order: number[]; stepRows?: number; accents?: number[]; vol?: number; len?: number }): Part {
  const step = opts.stepRows ?? 1
  const out: Part = []
  for (let row = 0, k = 0; row < length; row += step, k++) {
    const chord = chords[Math.floor(row / rowsPerChord) % chords.length]
    const idx = opts.order[k % opts.order.length]
    if (idx < 0) continue
    const note = chord[idx % chord.length] + 12 * Math.floor(idx / chord.length)
    const accent = opts.accents ? opts.accents[k % opts.accents.length] : 1
    out.push({ row, note, len: opts.len ?? step, vol: (opts.vol ?? 1) * accent })
  }
  return out
}

/**
 * A bassline: one token per step over each bar's root (`roots[bar]`):
 * `R` root, `O` octave up, `5` fifth, `4` fourth, `3` minor third, `7` minor
 * seventh, `2` major second, `b` minor second, `L` the octave below, `-` rest,
 * `=` hold; `!` accents, `'` softens.
 */
export function bassline(roots: number[], template: string, length: number, opts: { stepRows?: number; vol?: number; rowsPerRoot?: number } = {}): Part {
  const interval: Record<string, number> = { R: 0, O: 12, '5': 7, '4': 5, '3': 3, '7': 10, '2': 2, b: 1, L: -12 }
  const step = opts.stepRows ?? 1
  const per = opts.rowsPerRoot ?? BAR
  const words = template.trim().split(/\s+/)
  const out: Part = []
  for (let i = 0, row = 0; row < length; i++, row += step) {
    const raw = words[i % words.length]
    const accent = raw.endsWith('!') ? 1 : raw.endsWith("'") ? 0.5 : undefined
    const w = raw.replace(/[!']$/, '')
    if (w === '-' || w === '.') continue
    if (w === '=') {
      const last = out[out.length - 1]
      if (last && last.row + last.len === row) last.len += step
      continue
    }
    const root = roots[Math.floor(row / per) % roots.length]
    out.push({ row, note: root + interval[w], len: step, vol: accent ?? opts.vol })
  }
  return out
}

// ── Transformations ──────────────────────────────────────────────────────

/** Every event moved by `rows` (and kept inside `length`) */
export const shift = (part: Part, rows: number, length = Infinity): Part =>
  part.map((e) => ({ ...e, row: e.row + rows })).filter((e) => e.row >= 0 && e.row < length)

/** Velocities scaled (a crescendo when `to` differs from `from`, across `length`) */
export function dyn(part: Part, from: number, to = from, length = 64): Part {
  return part.map((e) => ({ ...e, vol: Math.min(1, (e.vol ?? 1) * (from + (to - from) * (e.row / length))) }))
}

/** Only the events in rows [start, end) */
export const span = (part: Part, start: number, end: number): Part => part.filter((e) => e.row >= start && e.row < end)

/** Drops events at random (each kept with `keep`), seeded */
export function thin(part: Part, keep: number, seed: number): Part {
  const r = rng(seed)
  return part.filter(() => r() < keep)
}

/** Transposed by `semitones` */
export const tr = (part: Part, semitones: number): Part => part.map((e) => ({ ...e, note: e.note + semitones }))

/** Parts merged; a later event on a row an earlier one holds cuts it short */
export function merge(...parts: Part[]): Part {
  const all = parts.flat().sort((a, b) => a.row - b.row)
  const out: Part = []
  for (const e of all) {
    const last = out[out.length - 1]
    if (last && last.row === e.row) {
      out[out.length - 1] = e
      continue
    }
    if (last && last.row + last.len > e.row) last.len = e.row - last.row
    out.push({ ...e })
  }
  return out
}

/** A part repeated `times` back to back, each copy `every` rows later */
export function repeat(part: Part, every: number, times: number): Part {
  return Array.from({ length: times }, (_, i) => shift(part, i * every)).flat()
}

/** The cells of a track of `length` rows playing `part`: a note, then holds; overlaps cut the earlier note */
export function toCells(part: Part, length: number): Cell[] {
  const cells = emptyCells(length)
  const sorted = [...part].sort((a, b) => a.row - b.row)
  sorted.forEach((e, i) => {
    if (e.row < 0 || e.row >= length) return
    const next = sorted[i + 1]?.row ?? length
    const end = Math.min(length, e.row + Math.max(1, e.len), next)
    cells[e.row].note = e.note
    cells[e.row].volume = e.vol === undefined || e.vol >= 0.999 ? null : Math.max(0.05, Math.round(e.vol * 100) / 100)
    for (let r = e.row + 1; r < end; r++) cells[r].hold = true
  })
  return cells
}

// ── Build-ups ────────────────────────────────────────────────────────────

/** A riser: `steps` one after another, `every` rows each, held, swelling from `vol` to `toVol` (a scale, not semitones: it stays in key) */
export function riser(steps: number[], every: number, vol = 0.5, toVol = 1): Part {
  const length = steps.length * every
  return steps.map((note, k) => ({ row: k * every, note, len: every, vol: vol + (toVol - vol) * ((k * every) / length) }))
}

/** A roll on `note`: 8ths for the first half, then 16ths, louder as it goes */
export function roll(note: number, length: number, from = 0.35, to = 1, offset = 0): Part {
  const out: Part = []
  for (let row = offset; row < offset + length; row += row - offset < length / 2 ? 2 : 1) out.push({ row, note, len: 1, vol: from + (to - from) * ((row - offset) / length) })
  return out
}

/** A note held for a whole pattern */
export const drone = (note: number, length: number, vol = 0.45): Part => [{ row: 0, note, len: length, vol }]

/** Chords moved up `semis` (an arpeggio above its pads) */
export const up = (chords: number[][], semis = 12) => chords.map((c) => c.map((x) => x + semis))
