/**
 * The set's instruments: one shared kit for every song (so the voices a game
 * compiles stay few — each costs CPU whether it sounds or not) plus a
 * signature sound per song: a warm bass, an acid bass, a deep reese, and a
 * harpsichord. Levels are set so every part sits at its loudness target
 * (`inSides.test.ts`).
 */
import { buildPatch } from '../patchBuilder'
import { env, mix, osc, toOutput, vca, widen } from '../factoryInstruments'
import type { ModularInstrument } from '../../types'

// Module param enums, by index (see `moduleDefs`).
const SAW = 0
const SQUARE = 1
const TRIANGLE = 2
const SINE = 3
const PULSE_12 = 6
const SOFT_SAW = 13
const HOLLOW = 14
const LOWPASS = 0
const HIGHPASS = 1
const BANDPASS = 2

/** Instrument names: the songs and the game settings refer to these */
export const INST = {
  kick: 'Kick',
  snare: 'Snare',
  hats: 'Hats',
  perc: 'Perc',
  warmBass: 'Warm Bass',
  acidBass: 'Acid Bass',
  deepBass: 'Deep Bass',
  pad: 'Pad',
  pluck: 'Pluck',
  harpsi: 'Harpsichord',
  lead: 'Lead',
  tension: 'Tension',
  stinger: 'Stinger',
} as const

export type InstKey = keyof typeof INST

/** Which mix bus an instrument plays into */
export type Bus = 'drums' | 'pads' | 'space' | 'master'

interface InstDef { build: () => ModularInstrument; bus: Bus; pan?: number }

export const INSTRUMENTS: Record<InstKey, InstDef> = {
  kick: {
    bus: 'drums',
    // A sine whose pitch drops from five times the note to the note: play it at C2.
    build: () => buildPatch('in-sides-kick', INST.kick, { voices: 2, level: 0.9 }, (b) => {
      const body = osc(b, { waveform: SINE, fmDepth: 4 })
      b.wire(env(b, 0.001, 0.055, 0, 0.01), body, 'fm')
      const punch = b.add('tanh', { drive: 2.2, level: 0.85 })
      b.wire(vca(b, body, env(b, 0.001, 0.32, 0, 0.05)), punch, 'in')
      const click = b.add('filter', { mode: HIGHPASS, cutoff: 2500, q: 0.7 })
      b.wire(b.add('noise'), click, 'in')
      toOutput(b, mix(b, punch, vca(b, click, env(b, 0.001, 0.006, 0, 0.004), 0.25)))
    }),
  },
  snare: {
    bus: 'drums',
    // Tone plus a noise burst through a band: half snare, half clap.
    build: () => buildPatch('in-sides-snare', INST.snare, { voices: 2, level: 2 }, (b) => {
      const tone = vca(b, b.add('dxop', { freqMode: 1, fixedHz: 190 }), env(b, 0.001, 0.09, 0, 0.04), 0.85)
      const noise = b.add('noise')
      const band = b.add('filter', { mode: BANDPASS, cutoff: 1800, q: 0.9 })
      b.wire(noise, band, 'in')
      const hiss = b.add('filter', { mode: HIGHPASS, cutoff: 5000, q: 0.7 })
      b.wire(noise, hiss, 'in')
      toOutput(b, mix(b, tone, vca(b, band, env(b, 0.001, 0.16, 0, 0.09), 1.6), vca(b, hiss, env(b, 0.001, 0.07, 0, 0.04), 0.35)))
    }),
  },
  hats: {
    bus: 'drums',
    pan: 0.2,
    // A held note opens the hat: the envelope sustains a little while the gate is up.
    build: () => buildPatch('in-sides-hats', INST.hats, { voices: 2, level: 1.2 }, (b) => {
      const hp = b.add('filter', { mode: HIGHPASS, cutoff: 7500, q: 1 })
      b.wire(b.add('noise'), hp, 'in')
      const band = b.add('filter', { mode: BANDPASS, cutoff: 10500, q: 0.7 })
      b.wire(hp, band, 'in')
      toOutput(b, vca(b, band, env(b, 0.001, 0.045, 0.18, 0.06)))
    }),
  },
  perc: {
    bus: 'drums',
    pan: -0.2,
    // A pitched FM blip whose brightness falls fast: tuned percussion, rims and drips by note.
    build: () => buildPatch('in-sides-perc', INST.perc, { voices: 2, level: 0.42 }, (b) => {
      const carrier = b.add('dxop', { ratio: 1 })
      b.wire(b.note, carrier, 'freq')
      const mod = b.add('dxop', { ratio: 1.47 })
      b.wire(b.note, mod, 'freq')
      b.wire(vca(b, mod, env(b, 0.001, 0.05, 0, 0.03), 1.6), carrier, 'mod')
      toOutput(b, vca(b, carrier, env(b, 0.001, 0.16, 0, 0.08)))
    }),
  },
  warmBass: {
    bus: 'master',
    // Round and woody: a soft saw and a sub square, a short filter blip on each note.
    build: () => buildPatch('in-sides-warm-bass', INST.warmBass, { voices: 1, level: 0.8 }, (b) => {
      const body = osc(b, { waveform: SOFT_SAW, gain: 0.7 })
      const sub = osc(b, { waveform: SQUARE, detune: -12, gain: 0.35 })
      const f = b.add('filter', { mode: LOWPASS, cutoff: 260, q: 2.2, modDepth: 1, modDepthScale: 7 })
      b.wire(mix(b, body, sub), f, 'in')
      b.wire(env(b, 0.002, 0.18, 0.2, 0.08), f, 'cutoffMod')
      const sat = b.add('tanh', { drive: 1.6, level: 0.9 })
      b.wire(f, sat, 'in')
      toOutput(b, vca(b, sat, env(b, 0.003, 0.35, 0.65, 0.08)))
    }),
  },
  acidBass: {
    bus: 'master',
    // The squelch: a resonant filter kicked by each note; the "Cutoff" lane opens it further.
    build: () => buildPatch('in-sides-acid-bass', INST.acidBass, { voices: 1, level: 0.62 }, (b) => {
      const o = osc(b, { waveform: SAW })
      const f = b.add('filter', { mode: LOWPASS, cutoff: 170, q: 8.5, modDepth: 1, modDepthScale: 16 })
      b.wire(o, f, 'in')
      b.wire(env(b, 0.002, 0.16, 0, 0.08), f, 'cutoffMod')
      b.wire(b.add('eff', { default: 0.25 }, 'Cutoff'), f, 'cutoffMod', 0.7)
      const drive = b.add('tanh', { drive: 2.4, level: 0.8 })
      b.wire(f, drive, 'in')
      toOutput(b, vca(b, drive, env(b, 0.002, 0.25, 0.65, 0.04)))
    }),
  },
  deepBass: {
    bus: 'master',
    // Dark water: a sub sine under two slowly beating saws, the filter breathing.
    build: () => buildPatch('in-sides-deep-bass', INST.deepBass, { voices: 1, level: 0.6 }, (b) => {
      const sub = osc(b, { waveform: SINE, gain: 0.9 })
      const a = osc(b, { waveform: SAW, finetune: -11, gain: 0.35 })
      const c = osc(b, { waveform: SAW, finetune: 11, gain: 0.35 })
      const f = b.add('filter', { mode: LOWPASS, cutoff: 420, q: 1.4, modDepth: 0.4 })
      b.wire(mix(b, a, c), f, 'in')
      b.wire(b.add('lfo', { rate: 0.17 }), f, 'cutoffMod')
      const sat = b.add('tanh', { drive: 1.8, level: 0.85 })
      b.wire(mix(b, sub, f), sat, 'in')
      toOutput(b, vca(b, sat, env(b, 0.01, 0.4, 0.85, 0.25)))
    }),
  },
  pad: {
    bus: 'pads',
    // Wide and soft, but quick enough to answer rhythmic chords; the bus adds the hall.
    // One filtered path spread by a width module: half the cost of two detuned sides.
    build: () => buildPatch('in-sides-pad', INST.pad, { voices: 6, level: 0.75 }, (b) => {
      const f = b.add('filter', { mode: LOWPASS, cutoff: 1500, q: 0.9, modDepth: 0.8 })
      b.wire(mix(b, osc(b, { waveform: SAW, finetune: -9, gain: 0.4 }), osc(b, { waveform: SAW, finetune: 9, gain: 0.4 }), osc(b, { waveform: SOFT_SAW, detune: 12, gain: 0.3 })), f, 'in')
      b.wire(b.add('lfo', { rate: 0.11, amount: 0.35 }), f, 'cutoffMod')
      widen(b, vca(b, f, env(b, 0.09, 0.9, 0.78, 1.3)), 1.7)
    }),
  },
  pluck: {
    bus: 'space',
    pan: -0.15,
    // The arpeggio voice: bright on the attack, gone fast, so the echo carries it.
    build: () => buildPatch('in-sides-pluck', INST.pluck, { voices: 8, level: 1.6 }, (b) => {
      const a = osc(b, { waveform: SAW, finetune: -7, gain: 0.55 })
      const c = osc(b, { waveform: TRIANGLE, detune: 12, gain: 0.35 })
      const f = b.add('filter', { mode: LOWPASS, cutoff: 500, q: 2.5, modDepth: 1, modDepthScale: 12 })
      b.wire(mix(b, a, c), f, 'in')
      b.wire(env(b, 0.001, 0.14, 0, 0.08), f, 'cutoffMod')
      widen(b, vca(b, f, env(b, 0.001, 0.32, 0, 0.18)), 1.3)
    }),
  },
  harpsi: {
    bus: 'space',
    pan: 0.15,
    // Thin and plucked with a nasal edge: a narrow pulse and a hollow tone an octave up.
    build: () => buildPatch('in-sides-harpsichord', INST.harpsi, { voices: 8, level: 1.5 }, (b) => {
      const quill = osc(b, { waveform: PULSE_12, gain: 0.55 })
      const body = osc(b, { waveform: HOLLOW, detune: 12, finetune: 5, gain: 0.4 })
      const f = b.add('filter', { mode: LOWPASS, cutoff: 2600, q: 1.2, modDepth: 1, modDepthScale: 3 })
      b.wire(mix(b, quill, body), f, 'in')
      const amp = env(b, 0.001, 0.55, 0, 0.22)
      b.wire(amp, f, 'cutoffMod')
      widen(b, vca(b, f, amp), 1.2)
    }),
  },
  lead: {
    bus: 'space',
    pan: 0.1,
    // A singing lead: soft saw and a detuned square, a slow vibrato.
    build: () => buildPatch('in-sides-lead', INST.lead, { voices: 4, level: 0.95 }, (b) => {
      const vibrato = b.add('lfo', { rate: 5.2, amount: 0.004 })
      const a = osc(b, { waveform: SOFT_SAW, gain: 0.6 })
      const c = osc(b, { waveform: SQUARE, finetune: 7, gain: 0.3 })
      b.wire(vibrato, a, 'fm')
      b.wire(vibrato, c, 'fm')
      const f = b.add('filter', { mode: LOWPASS, cutoff: 2300, q: 1.1 })
      b.wire(mix(b, a, c), f, 'in')
      toOutput(b, vca(b, f, env(b, 0.03, 0.4, 0.8, 0.35)))
    }),
  },
  tension: {
    bus: 'pads',
    // Drones, swells and sirens: hollow tones beating against each other, air on top.
    build: () => buildPatch('in-sides-tension', INST.tension, { voices: 4, level: 2 }, (b) => {
      const amp = env(b, 0.5, 1, 0.9, 1.4)
      const a = osc(b, { waveform: HOLLOW, gain: 0.5 })
      const c = osc(b, { waveform: HOLLOW, finetune: 14, gain: 0.5 })
      const tremolo = b.add('lfo', { rate: 6.5, amount: 0.25 })
      const g = b.add('gain', { level: 0.8 })
      b.wire(mix(b, a, c), g, 'in')
      b.wire(tremolo, g, 'mod')
      const air = b.add('filter', { mode: BANDPASS, cutoff: 3200, q: 1.5 })
      b.wire(b.add('noise'), air, 'in')
      widen(b, vca(b, mix(b, g, vca(b, air, amp, 0.25)), amp), 1.5)
    }),
  },
  stinger: {
    bus: 'space',
    // A clear FM bell for the game's notes (the contract: instrument "Stinger" on track 13).
    build: () => buildPatch('in-sides-stinger', INST.stinger, { voices: 8, level: 0.72 }, (b) => {
      const carrier = b.add('dxop', { ratio: 1 })
      b.wire(b.note, carrier, 'freq')
      const mod = b.add('dxop', { ratio: 3.5 })
      b.wire(b.note, mod, 'freq')
      b.wire(vca(b, mod, env(b, 0.001, 0.9, 0, 0.9), 1.5), carrier, 'mod')
      toOutput(b, vca(b, carrier, env(b, 0.001, 1.2, 0, 1)))
    }),
  },
}
