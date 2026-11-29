import { el, type NodeRepr_t } from '@elemaudio/core'
import type { DrumKitSlot, Id, Instrument } from '../domain/types'
import { midiToFreq } from '../domain/notes'
import { compileModular, type StereoOut } from './modular'
import { makeSampleOneShot } from './samplePlay'

/**
 * An instrument is a node factory: given the control signals a track drives
 * (frequency + gate), it returns a stereo audio pair. Modular synths can route
 * different signals to the output module's L/R inlets for true stereo.
 */
/** Sample metadata needed by the compile pipeline. */
export interface SampleMeta {
  /** VFS path; empty while the sample isn't loaded, which callers treat as missing. */
  hash: string
  channels: number
  /** Sample rate in Hz (e.g. 44100). */
  sampleRate: number
  /** Total frames per channel. */
  frames: number
  /** Frames per wavetable cycle, when known. */
  cycleLength?: number
  /** Sum of |channel 0| — used to L1-normalize conv IRs (see mixer.ts). */
  l1?: number
  /** The compile's band-limited wave tables, shared by every sample: which are
   *  in the VFS (the wave module plays raw cycles without them), and which
   *  the graph uses. */
  tables?: import('./wavetableMips').WavetableTables
}

export function renderInstrument(
  inst: Instrument,
  freq: NodeRepr_t | number,
  gate: NodeRepr_t | number,
  voiceKey: string,
  /** Sample metadata by sample id. */
  sampleMeta: Record<Id, SampleMeta> = {},
  /** Raw MIDI note (0-127) for drumkit slot mapping. */
  note: NodeRepr_t | number = 0,
  /** sampleId → VFS hash lookup for drumkit slot resolution. */
  sampleHashById: Record<string, string> = {},
  /** Per-cell volume signal (0..1). Defaults to 1 (no attenuation). */
  volume: NodeRepr_t | number = 1,
  /** Per-effect-lane seq2 signals for named instrument inlets, keyed by inlet name. */
  inletSignals: Record<string, NodeRepr_t> = {},
  /** MIDI CC values (0-127 → raw 0-127).  Used by `midicc` source modules. */
  midiCcValues?: Record<number, number>,
  /** Param ref registry for zero-recompile value updates. */
  paramRefs?: import('../audio/paramRefs').ParamRefRegistry,
  /** CC binding table — populated during compile so MIDI CC changes update refs. */
  ccBindings?: import('../audio/ccBindings').CcBindings,
  /** Live rows-per-second node for tempo-synced delay/echo times. */
  rowHzNode: NodeRepr_t | number = 8,
): StereoOut {
  switch (inst.kind) {
    case 'modular': {
      void note
      return compileModular(inst, freq, gate, voiceKey, sampleMeta, volume, inletSignals, midiCcValues, paramRefs, ccBindings, rowHzNode)
    }
    case 'drumkit': {
      // Drumkit rendering is handled at the compile level via renderDrumKitSlot,
      // so per-slot sequencer signals (gate + freq) can be used.
      void voiceKey; void freq; void note; void sampleMeta; void sampleHashById; void volume; void gate; void inletSignals; void ccBindings
      return { left: el.const({ value: 0 }), right: el.const({ value: 0 }) }
    }
  }
}

/**
 * Render a single drumkit slot as a stereo pair.
 *
 * For sample-based slots the sample is played back with pitch tracking via a
 * table + phasor, so the per-row frequency signal from the slot sequencer
 * controls pitch. For instrument-based slots the assigned instrument is
 * rendered with the slot's gate and frequency signals.
 */
export function renderDrumKitSlot(
  slot: DrumKitSlot,
  instruments: Record<Id, Instrument>,
  slotGate: NodeRepr_t | number,
  slotFreq: NodeRepr_t | number,
  voiceKey: string,
  sampleMeta: Record<Id, SampleMeta>,
  sampleHashById: Record<Id, string>,
  midiCcValues?: Record<number, number>,
  paramRefs?: import('../audio/paramRefs').ParamRefRegistry,
  ccBindings?: import('../audio/ccBindings').CcBindings,
  /** Named inlet signals from effect lanes, propagated to sub-instruments. */
  inletSignals: Record<string, NodeRepr_t> = {},
  /** Drumkit instrument id — when provided, slot volume/pan use createRef. */
  kitInstId?: string,
  /** Instrument-level pan (-1..+1). Combined with slot pan via addition. */
  instPan: NodeRepr_t | number = 0,
  /** Live rows-per-second node for tempo-synced delay/echo times. */
  rowHzNode: NodeRepr_t | number = 8,
): StereoOut {
  const zero = el.const({ value: 0 })
  let rawL: NodeRepr_t = zero
  let rawR: NodeRepr_t = zero

  if (slot.sampleId) {
    const hash = sampleHashById[slot.sampleId]
    if (!hash) {
      console.warn(`Drumkit slot "${slot.id}" references unknown sample "${slot.sampleId}" — no hash found`)
    }
    if (hash) {
      const meta = sampleMeta[slot.sampleId]
      if (!meta?.hash) {
        console.warn(`Sample hash "${hash.slice(0, 8)}…" (slot "${slot.id}") not loaded in VFS — sample may be missing from storage`)
      }
      if (meta?.hash) {
        const key = `${voiceKey}:slot:${slot.id}:${hash}`

        // One-shot via table + edge-reset phase. mc.sample's built-in fade
        // and alternating readers drop the first ms of the attack after
        // silence; the table plays deterministically from sample 0 on every
        // gate edge. The table index is normalized 0..1 (1 = full buffer),
        // so the phase advances playbackRate/frames per sample — but only
        // while the `running` window is open (edge → end of sample), never
        // free-running between hits.
        const baseFreq = 261.6255653005986 // midiToFreq(60)
        const playbackRate = midiToFreq(slot.baseNote) / baseFreq
        const ch = makeSampleOneShot(
          key, hash, meta.channels, slotGate,
          playbackRate / meta.frames, meta.frames, playbackRate,
        )
        rawL = ch[0]
        rawR = ch[meta.channels >= 2 ? 1 : 0]
      }
    }
  } else if (slot.instrumentId) {
    const inst = instruments[slot.instrumentId]
    if (inst) {
      const voice = renderInstrument(
        inst,
        slotFreq,
        slotGate,
        `${voiceKey}:${slot.id}`,
        sampleMeta,
        0,
        sampleHashById,
        1, // volume — slot volume multiplies in end stage
        inletSignals,
        midiCcValues,
        paramRefs,
        ccBindings,
        rowHzNode,
      )
      rawL = voice.left
      rawR = voice.right
    }
  }

  // Apply per-slot volume and combined pan (slot + instrument).
  const slotKey = (name: string) => kitInstId ? `${kitInstId}:slot:${slot.id}:${name}` : ''
  const volRef = paramRefs && kitInstId
    ? paramRefs.getOrCreate(slotKey('volume'), slot.volume)
    : el.const({ value: slot.volume })
  const slotPanRef = paramRefs && kitInstId
    ? paramRefs.getOrCreate(slotKey('pan'), slot.pan)
    : el.const({ value: slot.pan })
  // Combine slot pan + instrument pan, clamped to [-1, 1].
  const effPan = el.max(el.const({ value: -1 }),
    el.min(el.const({ value: 1 }),
      el.add(slotPanRef, instPan)))
  // Constant-power pan without √2 boost (channel-level applyPan provides it).
  const angle = el.add(el.mul(effPan, Math.PI / 4), Math.PI / 4)
  const panL = el.cos(angle)
  const panR = el.sin(angle)
  return {
    left: el.mul(rawL, volRef, panL),
    right: el.mul(rawR, volRef, panR),
  }
}
