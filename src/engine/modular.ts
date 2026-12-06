import { el, type NodeRepr_t } from '@elemaudio/core'
import { makeSampleLoop, makeSampleOneShot } from './samplePlay'
import type { Connection, Id, Module, ModularInstrument } from '../domain/types'
import { midiToFreq } from '../domain/notes'
import { cycleLength, fitsWavetable, wavetableFrameCount } from '../domain/sampleChoices'
import { makeFdnReverb } from './reverbFdn'
import { WAVETABLE_SHAPES, wtosc, wtoscTable, type WavetableShape } from './wavetableShapes'
import { wavetableMipKey } from './wavetableMips'
import { LFO_WAVEFORMS, WAVEFORMS } from '../domain/moduleDefs'
import type { SampleMeta } from './instruments'

type Node = NodeRepr_t | number
const SILENCE = 0
const toNode = (n: Node): NodeRepr_t => (typeof n === 'number' ? el.const({ value: n }) : n)
/**
 * 1 for the sample where `x` jumps up by more than 0.5 (a gate or pulse edge), else 0 —
 * the reset rule of the native wtosc. `el.syncphasor` alone resets on *any* rise, so a
 * slowly rising sync source would freeze it; feeding it this keeps both paths alike.
 */
const risingEdge = (x: Node): NodeRepr_t => {
  const n = toNode(x)
  return el.geq(el.sub(n, el.z(n)), el.const({ value: 0.5 }))
}

export interface StereoOut {
  left: NodeRepr_t
  right: NodeRepr_t
}

/**
 * Custom ADSR envelope generator.
 *
 * Elementary's built-in `el.adsr()` uses `counter(gate)` to time the attack
 * phase.  `counter` only counts from a rising edge, so a constant gate (like
 * the preview keyboard's `el.const({value:1})`) never triggers it — the ADSR
 * stays stuck in attack forever and you never hear decay or sustain.
 *
 * This version uses `el.accum` instead, which counts every sample the gate
 * is high and resets to zero when it's low — no rising edge required.
 *
 * Time parameters are the time constant τ of the one-pole smoother:
 *   • ~63 % of target reached in τ seconds
 *   • ~95 % of target reached in 3τ seconds
 */
export function makeAdsr(
  attack: Node,
  decay: Node,
  sustain: Node,
  release: Node,
  gate: Node,
): NodeRepr_t {
  const one = el.const({ value: 1 })
  const zero = el.const({ value: 0 })
  const eps = el.const({ value: 1e-4 })

  // Count how long the gate has been continuously high.
  // accum(xn, reset): adds xn each sample, resets to 0 when reset > 0.
  const atkCounter = el.accum(gate, el.sub(one, gate))
  const atkSamps = el.mul(attack, el.sr())
  const atkGate = el.le(atkCounter, atkSamps)

  // Phase → target value.
  //   gate=0           → 0        (release / idle)
  //   gate=1, atkGate  → 1        (attack)
  //   gate=1, !atkGate → sustain  (decay / sustain)
  const targetValue = el.select(gate, el.select(atkGate, one, sustain), zero)

  // Phase → smoothing rate (tau, in seconds).  We pass tau directly to
  // tau2pole — no t60/6.91 indirection.
  const tau = el.max(eps, el.select(gate, el.select(atkGate, attack, decay), release))

  return el.smooth(el.tau2pole(tau), targetValue)
}

/** Maximum delay/echo buffer: 16 ticks at 20 BPM, 4 rows/beat, 48 kHz. */
export const TICK_DELAY_SIZE = 576000

/** Haas pseudo-side delay for the width effect: ~13 ms at 44.1 kHz. */
export const HAAS_DELAY_SAMPLES = 573
/** Buffer for the Haas delay line. */
export const HAAS_DELAY_SIZE = 2048

/**
 * Delay time in samples from a tick (row) count. Both ticks and rowHz can be
 * live refs, so slider and tempo changes retune the delay without a graph
 * recompile: samples = ticks * sampleRate / rowHz.
 */
export function tickTimeSamps(ticks: NodeRepr_t | number, rowHzNode: NodeRepr_t | number): NodeRepr_t {
  return el.div(el.mul(ticks, el.sr()), rowHzNode)
}

/**
 * Compile a modular instrument's block graph into a stereo pair. Modules are
 * mono throughout — only the `output` module's L/R inlets create true stereo
 * separation. When the right channel is unconnected it falls back to the left
 * (mono duplicate), so existing mono patches keep working unchanged.
 *
 * Evaluation is a memoised depth-first walk from the `output` module: each
 * module's inlets are the sum of every incoming cord's source scaled by that
 * cord's `gain`. The track's control signals enter through the `note` (freq,
 * Hz) and `gate` source modules.
 *
 * Pure: no React, no Zustand, no AudioContext. v1 assumes an acyclic graph; a
 * back-edge (cycle) is broken by returning silence for the re-entered module.
 */
export function compileModular(
  inst: ModularInstrument,
  freq: Node,
  gate: Node,
  keyPrefix: string = inst.id,
  /** Sample metadata by sample id (`Module.sampleId`). */
  sampleMeta: Record<Id, SampleMeta> = {},
  /** Per-cell volume signal (0..1), available to the `volume` source module. */
  vol: Node = 1,
  /** Per-effect-lane seq2 signals for named instrument inlets, keyed by
   *  inlet name. `eff` modules look up their signal by their `name` param. */
  inletSignals: Record<string, NodeRepr_t> = {},
  /** MIDI CC values (0-127 → raw 0-127).  Used by `midicc` source modules. */
  midiCcValues?: Record<number, number>,
  /** Param ref registry — uses createRef so values update without recompile. */
  paramRefs?: import('../audio/paramRefs').ParamRefRegistry,
  /** CC binding table — populated during graph build so MIDI CC changes
   *  can update the right refs without a recompile. */
  ccBindings?: import('../audio/ccBindings').CcBindings,
  /** Live rows-per-second node (a 'transport:rowHz' ref) for tempo-synced
   *  delay/echo times. Defaults to 8 (120 BPM, 4 rows/beat). */
  rowHzNode: NodeRepr_t | number = 8,
): StereoOut {
  const memo = new Map<string, Node>()
  /** Outlets built only when something reads them (e.g. a wave module's outR). */
  const lazyOutlets = new Map<string, () => Node>()
  const visiting = new Set<string>()

  // Param refs use instrument-scoped keys so ALL voices/tracks sharing this
  // instrument see the same ref.  Voice-specific keys (keyPrefix) are used
  // only for voice-owned nodes (freq/gate consts), not for shared params.
  // Without this, slider changes via updateParamRef wouldn't find the ref
  // because it was stored under a per-voice key like "preview:inst:60:mod:cutoff".
  const refKey = (key: string) => `${inst.id}:${key}`
  const kconst = (key: string, value: number): NodeRepr_t => {
    if (paramRefs) {
      const fullKey = refKey(key)
      const existing = paramRefs.getOrCreate(fullKey, value)
      // Log only on first creation (getOrCreate logs CREATE internally).
      return existing
    }
    return el.const({ key: `${keyPrefix}:${key}`, value })
  }

  const conns = Object.values(inst.connections)

  /** Sum of all cords feeding `moduleId`'s named inlet, or null if none. */
  function inlet(moduleId: string, port: string): Node | null {
    const feeders = conns.filter((c) => c.to.moduleId === moduleId && c.to.port === port)
    if (feeders.length === 0) return null
    const scaled = feeders.map((c: Connection) => {
      const src = evalModule(c.from.moduleId, c.from.port)
      return el.mul(src, kconst(`${c.id}:gain`, c.gain))
    })
    return scaled.reduce((a, b) => el.add(a, b))
  }

  function evalModule(id: string, outletPort?: string): Node {
    // Stereo ports: check the specifically-keyed cache first (e.g. 'modId:outR').
    const portOf = (): Node | undefined => {
      const k = `${id}:${outletPort}`
      const cached = memo.get(k)
      if (cached !== undefined) return cached
      const lazy = lazyOutlets.get(k)
      if (!lazy) return undefined
      lazyOutlets.delete(k)
      const built = lazy()
      memo.set(k, built)
      return built
    }
    if (outletPort && outletPort !== 'outL') {
      const portCache = portOf()
      if (portCache !== undefined) return portCache
    }
    // Default cache (left / only channel).
    const cached = memo.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return SILENCE // cycle: break the back-edge
    const m = inst.modules[id]
    if (!m) return SILENCE

    visiting.add(id)
    const out = render(m)
    visiting.delete(id)
    memo.set(id, out)

    // After render, the reverb module may have stored a stereo pair — pick it up.
    if (outletPort && outletPort !== 'outL') {
      const portResult = portOf()
      if (portResult !== undefined) return portResult
    }

    return out
  }

  /** `f` scaled by the `fm` inlet: f · (1 + fm · depth). */
  function withFm(f: NodeRepr_t, m: Module): NodeRepr_t {
    const fm = inlet(m.id, 'fm')
    if (fm === null) return f
    return el.mul(f, el.add(el.const({ value: 1 }), el.mul(fm, kconst(`${m.id}:fmDepth`, m.params.fmDepth ?? 1))))
  }

  /** One osc waveform (see WAVEFORMS). Saw and square are the cheapest as
   *  native bleps (they only run forward, hence the clamp at 0 Hz); pulse keeps a
   *  live width and so a phasor pulse with a dcblock. Everything else is a
   *  band-limited wavetable, which runs through zero and carries no DC. */
  function oscShape(wf: number, freqHz: NodeRepr_t, width: NodeRepr_t): NodeRepr_t {
    const forward = () => el.max(el.const({ value: 0 }), freqHz)
    switch (WAVEFORMS[wf]) {
      case 'saw': return el.blepsaw(forward())
      case 'square': return el.blepsquare(forward())
      case 'pulse':
        return el.dcblock(el.sub(el.mul(el.le(el.phasor(forward()), width), el.const({ value: 2 })), el.const({ value: 1 })))
      default: {
        // Unknown index (a newer song): the shape index is -1, which the node plays as silence.
        const shape = WAVETABLE_SHAPES.indexOf(WAVEFORMS[wf] as WavetableShape)
        return wtosc(shape, freqHz)
      }
    }
  }

  /** One DX operator shape (0=sine,1=saw,2=square,3=triangle,4=pulse) from its
   *  ramp (0..1) plus phase modulation in radians. Naive shapes (no blep) — PM
   *  jitters the phase, so band-limiting wouldn't stay alias-free anyway. */
  function dxShape(wf: number, ramp: NodeRepr_t, pm: NodeRepr_t, width: () => NodeRepr_t): NodeRepr_t {
    if (wf === 0) return el.sin(el.add(el.mul(ramp, el.const({ value: 2 * Math.PI })), pm))
    // PM can push the phase outside one cycle: wrap it so every shape stays in −1..1.
    const shifted = el.add(ramp, el.mul(pm, el.const({ value: 1 / (2 * Math.PI) })))
    const norm = el.sub(shifted, el.floor(shifted))
    const one = el.const({ value: 1 })
    const two = el.const({ value: 2 })
    switch (wf) {
      case 1: return el.sub(el.mul(norm, two), one)
      case 2: return el.sub(el.mul(el.le(norm, el.const({ value: 0.5 })), two), one)
      case 3: return el.sub(one, el.mul(two, el.abs(el.sub(el.mul(norm, two), one))))
      default: return el.sub(el.mul(el.le(norm, width()), two), one)
    }
  }

  /** One LFO shape (see LFO_WAVEFORMS). Pulse keeps a live width, so it stays a
   *  phasor pulse; the rest play the exact wavetable shape (no band-limiting —
   *  its edge ringing would show at LFO rates). `reset` restarts the cycle. */
  function lfoShape(wf: number, rate: NodeRepr_t, reset: NodeRepr_t | null, width: () => NodeRepr_t): NodeRepr_t {
    const name = LFO_WAVEFORMS[wf]
    if (name === 'pulse') {
      const phase = reset === null ? el.phasor(rate) : el.syncphasor(rate, risingEdge(reset))
      return el.sub(el.mul(el.le(phase, width()), el.const({ value: 2 })), el.const({ value: 1 }))
    }
    // Unknown index (a newer song): shape −1, which the node plays as silence.
    const shape = WAVETABLE_SHAPES.indexOf(name as WavetableShape)
    return wtosc(shape, rate, { bandlimit: false, ...(reset === null ? {} : { reset }) })
  }

  /** The wave module's raw cycle read: table lookups into the sample itself. */
  function rawWaveRead(
    id: Id, meta: SampleMeta, size: number, count: number, rate: NodeRepr_t,
    sync: Node | null, phaseShift: NodeRepr_t, position: () => NodeRepr_t,
  ): NodeRepr_t[] {
    const ramp = sync === null ? el.phasor(rate) : el.syncphasor(rate, risingEdge(sync))
    const shifted = el.add(ramp, phaseShift)
    const phase = el.sub(shifted, el.floor(shifted))
    // The table index is normalized over the whole buffer: frame k spans
    // [k·size, k·size + size − 1] of its frames − 1 steps.
    const span = Math.max(1, meta.frames - 1)
    const read = (frame: NodeRepr_t | number, tag: string) => el.mc.table({
      key: `${keyPrefix}:${id}:${tag}:${meta.hash}`,
      path: meta.hash,
      channels: meta.channels,
    }, el.div(el.add(el.mul(frame, size), el.mul(phase, size - 1)), span)) as unknown as NodeRepr_t[]
    if (count === 1) return read(0, 'tbl')
    // Position (plus the pos inlet) picks a point between frames; the two
    // neighbouring frames are crossfaded so sweeps morph smoothly.
    const at = el.mul(position(), count - 1)
    const lo = el.floor(at)
    const hi = el.min(count - 1, el.add(lo, 1))
    const frac = el.sub(at, lo)
    const a = read(lo, 'tblA')
    const b = read(hi, 'tblB')
    return a.map((x, i) => el.add(x, el.mul(el.sub(b[i], x), frac)))
  }

  function render(m: Module): Node {
    const p = m.params
    const key = (name: string) => `${m.id}:${name}`

    switch (m.type) {
      case 'note':
        return freq
      case 'gate':
        return gate
      case 'volume':
        return vol
      case 'eff': {
        const inletName = m.name ?? ''
        const laneSig = inletName ? (inletSignals[inletName] ?? null) : null
        const cc = Math.round(m.params.cc ?? 0)
        const ccVal = cc > 0 ? (midiCcValues?.[cc] ?? 0) / 127 : 0
        const node = kconst(key('cc'), ccVal)
        ccBindings?.register(cc, refKey(key('cc')))
        // No lane bound → hold the module's Default param (a live ref, so the
        // node slider applies without a recompile).
        const fallback = kconst(key('default'), p.default ?? 0)
        return el.add(laneSig ?? fallback, node)
      }

      case 'midicc': {
        const cc = Math.round(p.cc ?? 1)
        const raw = midiCcValues?.[cc] ?? 0
        const node = kconst(key('val'), raw / 127)
        ccBindings?.register(cc, refKey(key('val')))
        return node
      }

      case 'osc': {
        const f = inlet(m.id, 'freq') ?? 440
        // Waveform and tuning are structural: only the chosen shape is built and
        // the tuning ratio is a plain constant — every node costs CPU per voice.
        const ratio = 2 ** ((p.detune ?? 0) / 12 + (p.finetune ?? 0) / 1200)
        const base = typeof f === 'number' ? el.const({ value: f * ratio }) : ratio === 1 ? f : el.mul(f, el.const({ value: ratio }))
        const tuned = withFm(base, m)
        const gain = kconst(key('gain'), p.gain ?? 1)
        return el.mul(oscShape(Math.round(p.waveform ?? 0), tuned, kconst(key('pulseWidth'), p.pulseWidth ?? 0.5)), gain)
      }

      case 'dxop': {
        // Unwired freq inlet falls back to the voice's note Hz — ratio mode is
        // note-relative by default, exactly like a DX operator.
        const baseFreq = inlet(m.id, 'freq') ?? freq
        const modSum = inlet(m.id, 'mod')
        const fbRef = kconst(key('feedback'), p.feedback ?? 0)
        const levelRef = kconst(key('level'), p.level ?? 1)
        // Frequency mode and waveform are structural: only the chosen branch is built.
        const opFreq = Math.round(p.freqMode ?? 0) === 1
          ? kconst(key('fixedHz'), p.fixedHz ?? 440)
          : el.mul(baseFreq, kconst(key('ratio'), p.ratio ?? 1))
        const ramp = el.phasor(opFreq)
        // PM feedback via tapIn/tapOut (implicit block-size delay). The tap
        // wraps the raw operator output so level/EG stay out of the loop, as
        // on the DX. All shapes stay bounded, so the loop stays stable.
        const fbTap = `${keyPrefix}:${m.id}:fb`
        const fb = el.mul(fbRef, el.tapIn({ name: fbTap }))
        const pm = modSum === null ? fb : el.add(modSum, fb)
        const out = dxShape(Math.round(p.waveform ?? 0), ramp, pm, () => kconst(key('pulseWidth'), p.pulseWidth ?? 0.5))
        return el.mul(el.tapOut({ name: fbTap }, out), levelRef)
      }

      case 'noise': {
        const level = kconst(key('level'), p.level ?? 1)
        // The mode is structural: only the chosen generator is built (pink
        // noise's shaping filters cost as much as a small voice). Explicit
        // voice-scoped keys: an unkeyed rand has no inputs, so every voice
        // would hash identically and share one RNG stream. White noise has no
        // DC; pink's filters can leave some, so only it gets a dcblock.
        if (Math.round(p.mode ?? 0) === 1) return el.mul(el.dcblock(el.pinknoise({ key: `${keyPrefix}:${m.id}:pink` })), level)
        return el.mul(el.noise({ key: `${keyPrefix}:${m.id}:noise` }), level)
      }

      case 'filter': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        const cutoffMod = inlet(m.id, 'cutoffMod')
        const base = kconst(key('cutoff'), p.cutoff ?? 1200)
        const q = kconst(key('q'), p.q ?? 0.7)
        const fc =
          cutoffMod !== null
            ? el.mul(
                base,
                el.add(
                  el.const({ value: 1 }),
                  el.mul(
                    cutoffMod,
                    kconst(key('modDepth'), p.modDepth ?? 0.5),
                    kconst(key('modDepthScale'), p.modDepthScale ?? 1),
                  ),
                ),
              )
            : base

        // Three parallel SVFs (one per mode) selected by a kconst mode ref.
        // Each SVF is scoped to keyPrefix so pattern tracks and preview voices
        // get independent filter nodes — no shared SVF state across paths.
        // The mode ref is instrument-scoped (kconst), so changing the mode
        // slider affects all voices/tracks without a recompile.
        const modeRef = kconst(key('mode'), p.mode ?? 0)
        const lp = el.svf({ key: `${keyPrefix}:${m.id}:lp`, mode: 'lowpass' }, fc, q, input)
        const hp = el.svf({ key: `${keyPrefix}:${m.id}:hp`, mode: 'highpass' }, fc, q, input)
        const bp = el.svf({ key: `${keyPrefix}:${m.id}:bp`, mode: 'bandpass' }, fc, q, input)
        return el.select(
          el.le(modeRef, el.const({ value: 0.5 })), lp,
          el.select(el.le(modeRef, el.const({ value: 1.5 })), hp, bp),
        )
      }

      case 'adsr': {
        const g = inlet(m.id, 'gate') ?? SILENCE
        return makeAdsr(
          kconst(key('attack'), p.attack ?? 0.005),
          kconst(key('decay'), p.decay ?? 0.12),
          kconst(key('sustain'), p.sustain ?? 0.7),
          kconst(key('release'), p.release ?? 0.25),
          g,
        )
      }

      case 'gain': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        const mod = inlet(m.id, 'mod') ?? 1
        return el.mul(input, kconst(key('level'), p.level ?? 0.8), mod)
      }

      case 'comp': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        const mode = kconst(key('mode'), p.mode ?? 1)
        const threshold = kconst(key('threshold'), p.threshold ?? -20)
        const ratio = kconst(key('ratio'), p.ratio ?? 4)
        const attack = kconst(key('attack'), p.attack ?? 10)
        const release = kconst(key('release'), p.release ?? 100)
        const knee = kconst(key('knee'), p.knee ?? 6)
        const makeup = kconst(key('makeup'), p.makeup ?? 0)

        // Both compressors run in the graph; the mode ref picks. Self-keyed:
        // sidechain = xn = input. Elementary has no makeup gain — add it after.
        const hard = el.compress(attack, release, threshold, ratio, input, input)
        // knee=0 → /0 inside skcompress (kneeWidth = 2·knee); NaN would
        // propagate through el.select (g·a + (1−g)·b) even in hard mode.
        const kneeSafe = el.max(knee, el.const({ value: 0.01 }))
        const soft = el.skcompress(attack, release, threshold, ratio, kneeSafe, input, input)
        const comp = el.select(el.le(mode, el.const({ value: 0.5 })), hard, soft)
        return el.mul(el.db2gain(makeup), comp)
      }

      case 'mix': {
        if (p.bypass) return inlet(m.id, 'a') ?? SILENCE
        const parts = ['a', 'b', 'c', 'd']
          .map((port) => inlet(m.id, port))
          .filter((n): n is Node => n !== null)
        if (parts.length === 0) return SILENCE
        // Both add and multiply reductions run in the graph; mode ref picks.
        const sum = parts.reduce((acc, n) => el.add(acc, n))
        const prod = parts.reduce((acc, n) => el.mul(acc, n))
        const mode = kconst(key('mode'), p.mode ?? 0)
        return el.select(el.le(mode, el.const({ value: 0.5 })), sum, prod)
      }

      case 'lfo': {
        const rate = kconst(key('rate'), p.rate ?? 4)
        const amount = kconst(key('amount'), p.amount ?? 1)
        const amountScale = kconst(key('amountScale'), p.amountScale ?? 1)
        // Sync mode and waveform are structural: only the chosen shape is built.
        // Gate sync restarts the cycle on each note-on (the gate's rising edge).
        const reset = Math.round(p.sync ?? 0) === 1 ? toNode(inlet(m.id, 'gate') ?? SILENCE) : null
        const shape = lfoShape(Math.round(p.waveform ?? 0), rate, reset, () => kconst(key('pulseWidth'), p.pulseWidth ?? 0.5))
        return el.mul(shape, amount, amountScale)
      }

      // ── Distortion effects ──────────────────────────────────────────
      //
      // tanh = hyperbolic tangent waveshaper — smooth saturation with
      //   odd-harmonic overtones. Soft, analog-tape-like clipping.
      // clip = hard-clip at a threshold — aggressive, brick-wall limiting
      //   with many high harmonics. Classic digital distortion.
      // fold = wave-folding — the waveform folds back on itself when it
      //   exceeds the threshold, creating rich, complex harmonics.
      // crush = bit-depth reduction — quantises the signal to N bits,
      //   producing crunchy lo-fi digital artefacts.

      case 'tanh': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        const driveMod = inlet(m.id, 'drive') ?? el.const({ value: 1 })
        const drive = el.mul(kconst(key('drive'), p.drive ?? 4), driveMod)
        return el.mul(el.tanh(el.mul(input, drive)), kconst(key('level'), p.level ?? 1))
      }

      case 'clip': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        const driveMod = inlet(m.id, 'drive') ?? el.const({ value: 1 })
        const drive = el.mul(kconst(key('drive'), p.drive ?? 4), driveMod)
        const threshold = kconst(key('threshold'), p.threshold ?? 0.7)
        const negThreshold = el.sub(el.const({ value: 0 }), threshold)
        const driven = el.mul(input, drive)
        // Hard-clip: clamp to [-threshold, +threshold]
        const clipped = el.max(negThreshold, el.min(threshold, driven))
        return el.mul(clipped, kconst(key('level'), p.level ?? 0.7))
      }

      case 'fold': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        const driveMod = inlet(m.id, 'drive') ?? el.const({ value: 1 })
        const drive = el.mul(kconst(key('drive'), p.drive ?? 3), driveMod)
        const threshold = kconst(key('threshold'), p.threshold ?? 0.35)
        const negThreshold = el.sub(el.const({ value: 0 }), threshold)
        const two = el.const({ value: 2 })
        const driven = el.mul(input, drive)
        // One-stage wave-folder: reflect the waveform when it exceeds the
        // threshold.  x > +T  →  2T - x;   x < -T  →  -2T - x.
        const overPos = el.ge(driven, threshold)
        const overNeg = el.le(driven, negThreshold)
        const folded = el.select(
          overPos,
          el.sub(el.mul(two, threshold), driven),
          el.select(overNeg, el.sub(el.mul(two, negThreshold), driven), driven),
        )
        return el.mul(folded, kconst(key('level'), p.level ?? 0.7))
      }

      case 'crush': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        const bitsMod = inlet(m.id, 'bits') ?? el.const({ value: 1 })
        const bits = el.mul(kconst(key('bits'), p.bits ?? 4), bitsMod)
        // Quantise to N bits:  steps = 2^(N-1),  out = round(in·steps) / steps
        const steps = el.pow(el.const({ value: 2 }), el.sub(bits, el.const({ value: 1 })))
        const quantised = el.div(el.round(el.mul(input, steps)), steps)
        return el.mul(quantised, kconst(key('level'), p.level ?? 1))
      }

      case 'delay': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        // Single-tap delay — no feedback, one repeat at the given tick time.
        // Ticks as a live ref so the Time slider retunes without a recompile.
        const timeRef = kconst(key('time'), p.time ?? 1.25)
        const timeSamps = tickTimeSamps(timeRef, rowHzNode)
        const wet = el.delay({ key: `${keyPrefix}:${m.id}`, size: TICK_DELAY_SIZE }, timeSamps, 0, input)
        const dryMix = kconst(key('mix'), p.mix ?? 0.5)
        return el.add(el.mul(input, el.sub(el.const({ value: 1 }), dryMix)), el.mul(wet, dryMix))
      }

      case 'echo': {
        const input = inlet(m.id, 'in') ?? SILENCE
        if (p.bypass) return input
        // Repeating echo — delay line with feedback for multiple repeats.
        // Ticks as a live ref so the Time slider retunes without a recompile.
        const timeRef = kconst(key('time'), p.time ?? 1.25)
        const timeSamps = tickTimeSamps(timeRef, rowHzNode)
        const fb = kconst(key('feedback'), p.feedback ?? 0.25)
        const wet = el.delay({ key: `${keyPrefix}:${m.id}`, size: TICK_DELAY_SIZE }, timeSamps, fb, input)
        const dryMix = kconst(key('mix'), p.mix ?? 0.5)
        return el.add(el.mul(input, el.sub(el.const({ value: 1 }), dryMix)), el.mul(wet, dryMix))
      }

      case 'delayS': {
        const inputL = inlet(m.id, 'in') ?? SILENCE
        const inputR = inlet(m.id, 'inR') // optional stereo right input
        const hasStereoIn = inputR !== null
        const r = hasStereoIn ? (inputR as Node) : inputL
        if (p.bypass) {
          memo.set(`${m.id}:outR`, r)
          return inputL
        }
        // Ticks as a live ref so the Time slider retunes without a recompile.
        const timeRef = kconst(key('time'), p.time ?? 1.25)
        const timeSamps = tickTimeSamps(timeRef, rowHzNode)
        const mixRef = kconst(key('mix'), p.mix ?? 0.5)
        const ppRef = kconst(key('pingpong'), p.pingpong ?? 0)
        const dry = el.sub(el.const({ value: 1 }), mixRef)
        const invPp = el.sub(el.const({ value: 1 }), ppRef)
        const tapL = el.delay({ key: `${keyPrefix}:${m.id}:L`, size: TICK_DELAY_SIZE }, timeSamps, 0, inputL)
        const tapR = el.delay({ key: `${keyPrefix}:${m.id}:R`, size: TICK_DELAY_SIZE }, timeSamps, 0, r)
        // Mono fallback: the cross tap is silent, so pp pans the single echo
        // from L (0) to R (1) instead of duplicating it on both sides.
        const crossInL = hasStereoIn ? tapR : el.const({ value: 0 })
        const wetL = el.add(el.mul(tapL, invPp), el.mul(crossInL, ppRef))
        const wetR = el.add(el.mul(tapR, invPp), el.mul(tapL, ppRef))
        const outL = el.add(el.mul(inputL, dry), el.mul(wetL, mixRef))
        const outR = el.add(el.mul(r, dry), el.mul(wetR, mixRef))
        memo.set(`${m.id}:outR`, outR)
        return outL
      }

      case 'echoS': {
        const inputL = inlet(m.id, 'in') ?? SILENCE
        const inputR = inlet(m.id, 'inR') // optional stereo right input
        const hasStereoIn = inputR !== null
        const r = hasStereoIn ? (inputR as Node) : inputL
        if (p.bypass) {
          memo.set(`${m.id}:outR`, r)
          return inputL
        }
        // Ticks as a live ref so the Time slider retunes without a recompile.
        const timeRef = kconst(key('time'), p.time ?? 1.25)
        const timeSamps = tickTimeSamps(timeRef, rowHzNode)
        const time2 = el.mul(timeSamps, el.const({ value: 2 }))
        const fb = kconst(key('feedback'), p.feedback ?? 0.25)
        const fb2 = el.mul(fb, fb)
        const mixRef = kconst(key('mix'), p.mix ?? 0.5)
        const ppRef = kconst(key('pingpong'), p.pingpong ?? 0)
        const dry = el.sub(el.const({ value: 1 }), mixRef)
        const invPp = el.sub(el.const({ value: 1 }), ppRef)

        // Plain per-channel echo at pp=0.
        const plainL = el.delay({ key: `${keyPrefix}:${m.id}:pL`, size: TICK_DELAY_SIZE }, timeSamps, fb, inputL)
        const plainR = el.delay({ key: `${keyPrefix}:${m.id}:pR`, size: TICK_DELAY_SIZE }, timeSamps, fb, r)
        // Ping-pong network: first repeat crosses at T, then alternates every
        // T via per-channel 2T lines with fb² loop gain. In the mono fallback
        // the right side's own taps are silent so repeats strictly alternate.
        const crossL = el.delay({ key: `${keyPrefix}:${m.id}:xL`, size: TICK_DELAY_SIZE }, timeSamps, 0, inputL)
        const crossR = hasStereoIn
          ? el.delay({ key: `${keyPrefix}:${m.id}:xR`, size: TICK_DELAY_SIZE }, timeSamps, 0, r)
          : el.const({ value: 0 })
        const ppL = el.delay({ key: `${keyPrefix}:${m.id}:ppL`, size: TICK_DELAY_SIZE }, time2, fb2, el.add(inputL, el.mul(crossR, fb)))
        const ppR = el.delay({ key: `${keyPrefix}:${m.id}:ppR`, size: TICK_DELAY_SIZE }, time2, fb2, el.add(hasStereoIn ? r : el.const({ value: 0 }), el.mul(crossL, fb)))
        const wetL = el.add(el.mul(plainL, invPp), el.mul(el.add(crossR, ppL), ppRef))
        const wetR = el.add(el.mul(plainR, invPp), el.mul(el.add(crossL, ppR), ppRef))
        const outL = el.add(el.mul(inputL, dry), el.mul(wetL, mixRef))
        const outR = el.add(el.mul(r, dry), el.mul(wetR, mixRef))
        memo.set(`${m.id}:outR`, outR)
        return outL
      }

      case 'conv': {
        const inputL = inlet(m.id, 'in') ?? SILENCE
        const inputR = inlet(m.id, 'inR') // optional stereo right input
        const hasStereoIn = inputR !== null
        const r = hasStereoIn ? (inputR as Node) : inputL
        if (p.bypass) {
          memo.set(`${m.id}:outR`, r)
          return inputL
        }
        const meta = m.sampleId ? sampleMeta[m.sampleId] : undefined
        // Missing/unloaded IR → dry passthrough rather than silence.
        if (!meta?.hash) {
          memo.set(`${m.id}:outR`, r)
          return inputL
        }
        const mixRef = kconst(key('mix'), p.mix ?? 0.5)
        const gainRef = kconst(key('gain'), p.gain ?? 1)
        // L1-normalize: wet can never exceed the dry peak, whatever the IR.
        const norm = meta.l1 && meta.l1 > 0 ? el.const({ value: 1 / meta.l1 }) : el.const({ value: 1 })
        const conv = (sig: Node, sideKey: string): NodeRepr_t =>
          el.mul(el.convolve({ key: `${keyPrefix}:${m.id}:${sideKey}:${meta.hash}`, path: meta.hash }, sig), norm, gainRef)
        const dry = el.sub(el.const({ value: 1 }), mixRef)

        // Width-process the wet pair (mid/side + Haas past width 1).
        const wRef = kconst(key('width'), p.width ?? 1)
        const wetL0 = conv(inputL, 'L')
        const wetR0 = conv(r, 'R')
        const mid = el.mul(el.const({ value: 0.5 }), el.add(wetL0, wetR0))
        const sideWet = el.mul(el.const({ value: 0.5 }), el.sub(wetL0, wetR0))
        const spread = el.max(el.const({ value: 0 }), el.sub(wRef, el.const({ value: 1 })))
        const pseudo = el.delay({ key: `${keyPrefix}:${m.id}:wspread`, size: HAAS_DELAY_SIZE }, el.const({ value: HAAS_DELAY_SAMPLES }), 0, mid)
        const wetL = el.add(mid, el.mul(wRef, sideWet), el.mul(spread, pseudo))
        const wetR = el.sub(mid, el.mul(wRef, sideWet), el.mul(spread, pseudo))

        const outL = el.add(el.mul(inputL, dry), el.mul(wetL, mixRef))
        const outR = el.add(el.mul(r, dry), el.mul(wetR, mixRef))
        memo.set(`${m.id}:outR`, outR)
        return outL
      }

      case 'width': {
        const inputL = inlet(m.id, 'in') ?? SILENCE
        const inputR = inlet(m.id, 'inR') // optional stereo right input
        const hasStereoIn = inputR !== null
        if (p.bypass) {
          memo.set(`${m.id}:outR`, hasStereoIn ? inputR : inputL)
          return inputL
        }

        const w = kconst(key('width'), p.width ?? 1)
        const r = hasStereoIn ? (inputR as Node) : inputL
        const mid = el.mul(el.const({ value: 0.5 }), el.add(inputL, r))
        const sideReal = el.mul(el.const({ value: 0.5 }), el.sub(inputL, r))
        // Pseudo-side for mono sources (Haas): a delayed copy of mid, injected
        // only past width 1. L+R still sums to 2×mid, so mono stays compatible.
        const spread = el.max(el.const({ value: 0 }), el.sub(w, el.const({ value: 1 })))
        const pseudo = el.delay({ key: `${keyPrefix}:${m.id}:spread`, size: HAAS_DELAY_SIZE }, el.const({ value: HAAS_DELAY_SAMPLES }), 0, mid)
        const outL = el.add(mid, el.mul(w, sideReal), el.mul(spread, pseudo))
        const outR = el.sub(mid, el.mul(w, sideReal), el.mul(spread, pseudo))

        // Store the right channel so connections from outR can pick it up.
        memo.set(`${m.id}:outR`, outR)

        return outL
      }

      case 'reverb': {
        const inputL = inlet(m.id, 'in') ?? SILENCE
        const inputR = inlet(m.id, 'inR') // optional stereo right input
        const hasStereoIn = inputR !== null
        if (p.bypass) {
          memo.set(`${m.id}:outR`, hasStereoIn ? inputR : inputL)
          return inputL
        }

        const roomSize = kconst(key('roomSize'), p.roomSize ?? 0.5)
        const feedback = kconst(key('feedback'), p.feedback ?? 0.45)
        const damping = kconst(key('damping'), p.damping ?? 0.5)
        const stereoWidth = kconst(key('stereoWidth'), p.stereoWidth ?? 0.6)
        const wetMix = kconst(key('mix'), p.mix ?? 0.35)

        const { left: outL, right: outR } = makeFdnReverb(
          `${keyPrefix}:${m.id}`,
          roomSize, feedback, damping, stereoWidth, wetMix,
          inputL, hasStereoIn ? (inputR as Node) : inputL,
        )

        // Store the right channel so connections from outR can pick it up later.
        memo.set(`${m.id}:outR`, outR)

        return outL
      }

      case 'sample': {
        const gateSig = inlet(m.id, 'gate') ?? SILENCE
        const freqIn = inlet(m.id, 'freq')

        const meta = m.sampleId ? sampleMeta[m.sampleId] : undefined
        if (!meta?.hash) return SILENCE

        const pitchTrack = Math.round(p.pitchTrack ?? 1)
        const loop = Math.round(p.loop ?? 0)
        const gain = kconst(key('gain'), p.gain ?? 1)

        // playRate + finetune as live kconst refs → ratio = 2^(semitones/12).
        const playRateRef = kconst(key('playRate'), p.playRate ?? 0)
        const finetuneRef = kconst(key('finetune'), p.finetune ?? 0)
        const ln2 = el.const({ value: Math.LN2 })
        const ratio = el.exp(el.mul(ln2, el.add(el.div(playRateRef, 12), el.div(finetuneRef, 12))))

        // rate = freqIn / midiToFreq(60) * ratio  — pitch-tracked
        // rate = ratio                            — no pitch tracking
        const rate = pitchTrack && freqIn !== null
          ? el.mul(el.div(freqIn, el.const({ value: midiToFreq(60) })), ratio)
          : ratio

        // Loop ON: table+phasor for continuous cycling.  Loop OFF: the
        // shared one-shot — deterministic playback from sample 0 on the gate
        // edge, with signal-rate rate for live pitch changes.
        if (loop) {
          const ch = makeSampleLoop(
            `${keyPrefix}:${m.id}:${meta.hash}`, meta.hash, meta.channels,
            rate, meta.frames, meta.sampleRate,
          )
          const env = makeAdsr(0.001, 0.05, 1, 0.05, gateSig)
          const outL = el.mul(ch[0], gain, env)
          if (meta.channels === 2) memo.set(`${m.id}:outR`, el.mul(ch[1], gain, env))
          else memo.set(`${m.id}:outR`, outL)
          return outL
        }

        // Slowest playRate (−48 st) at the lowest note (C-2) ≈ 0.002.
        const minRate = 0.001
        const ch = makeSampleOneShot(
          `${keyPrefix}:${m.id}:${meta.hash}`, meta.hash, meta.channels, gateSig,
          el.div(rate, el.const({ value: meta.frames })), meta.frames, minRate,
        )
        const out = el.mul(ch[0], gain)
        if (meta.channels === 2) memo.set(`${m.id}:outR`, el.mul(ch[1], gain))
        else memo.set(`${m.id}:outR`, out)
        return out
      }

      case 'wave': {
        const freqIn = inlet(m.id, 'freq')
        // One cycle of the table per period, so the phasor runs directly at the
        // requested frequency — the sample's native rate is irrelevant.
        const meta = m.sampleId ? sampleMeta[m.sampleId] : undefined
        // Same eligibility as the UI's sampleChoices; also covers a sample that no longer qualifies.
        if (!meta?.hash || !fitsWavetable(meta)) return SILENCE

        const gain = kconst(key('gain'), p.gain ?? 1)
        // Tuning is structural, so the ratio is a constant, not a per-sample exp chain.
        const ratio = 2 ** ((p.octave ?? 0) + (p.semi ?? 0) / 12 + (p.finetune ?? 0) / 1200)
        const base = freqIn === null ? el.const({ value: 440 * ratio }) : ratio === 1 ? freqIn : el.mul(freqIn, el.const({ value: ratio }))
        // Through-zero FM is fine here: the phasor wraps both ways.
        const rate = withFm(typeof base === 'number' ? el.const({ value: base }) : base, m)
        const sync = inlet(m.id, 'sync')
        const pm = inlet(m.id, 'pm')
        const offset = kconst(key('phase'), p.phase ?? 0)
        const phaseShift = pm === null ? offset : el.add(offset, el.mul(pm, kconst(key('pmDepth'), p.pmDepth ?? 1)))
        const size = cycleLength(meta, p.cycle ?? 0)
        const count = wavetableFrameCount(meta.frames, size)
        const posIn = inlet(m.id, 'pos')
        const posRef = kconst(key('position'), p.position ?? 0)
        const position = () => el.min(1, el.max(0, posIn === null ? posRef : el.add(posRef, posIn)))

        // Per channel: the band-limited tables once they're in (one native node
        // does the phase, octave levels and frame morph), else the raw cycle —
        // until they're built, and for auditioned audio, which has none. Each
        // channel built reports its tables, so only those get built.
        let raw: NodeRepr_t[] | null = null
        const channel = (c: number): NodeRepr_t => {
          const path = wavetableMipKey(meta.hash, size, c)
          meta.tables?.used.set(path, { key: path, hash: meta.hash, size, channel: c })
          if (meta.tables?.loaded.has(path)) {
            return wtoscTable(path, rate, {
              phase: phaseShift,
              ...(sync === null ? {} : { reset: toNode(sync) }),
              ...(count > 1 ? { position: position() } : {}),
            })
          }
          raw ??= rawWaveRead(m.id, meta, size, count, rate, sync, phaseShift, position)
          return raw[c]
        }
        const outL = el.mul(channel(0), gain)
        if (meta.channels === 2) lazyOutlets.set(`${m.id}:outR`, () => el.mul(channel(1), gain))
        else memo.set(`${m.id}:outR`, outL)
        return outL
      }

      // output is evaluated per-channel at the top level — render() for the
      // output module isn't called. Keep as a fallback.
      case 'output':
        return SILENCE
    }
  }

  const outMod = inst.modules[inst.outputId]
  const outGain = outMod ? kconst(`${outMod.id}:gain`, outMod.params.gain ?? 1) : el.const({ value: 1 })
  const left = outMod ? (inlet(inst.outputId, 'inL') ?? SILENCE) : SILENCE
  const right = outMod ? (inlet(inst.outputId, 'inR') ?? left) : SILENCE
  const node = (n: Node): NodeRepr_t =>
    typeof n === 'number' ? el.const({ value: n }) : n
  return { left: el.mul(node(left), outGain), right: el.mul(node(right), outGain) }
}

