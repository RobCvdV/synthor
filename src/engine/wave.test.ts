import { describe, expect, it } from 'vitest'
import OfflineRenderer from '@elemaudio/offline-renderer'
import { el } from '@elemaudio/core'
import { compileModular } from './modular'
import type { SampleMeta } from './instruments'
import { buildWavetableMips, wavetableMipKey, wavetableTables } from './wavetableMips'
import { DEFAULT_EFFECT_SETTINGS, MASTER_CHANNEL_ID, type ModularInstrument } from '../domain/types'

/** A 0.25 s single cycle, declared as such. */
const META_SHORT: SampleMeta = { hash: 'wavehash', channels: 1, sampleRate: 44100, frames: 11025, cycleLength: 11025 }
const META_SHORT_2: SampleMeta = { hash: 'wavehash2', channels: 1, sampleRate: 44100, frames: 11025, cycleLength: 11025 }
/** 1 s, undeclared — no single cycle, must be filtered out. */
const META_LONG: SampleMeta = { hash: 'longhash', channels: 1, sampleRate: 44100, frames: 44100 }

/** A minimal patch: note → wave.freq, wave.out → output.inL. */
/** `params.sampleIndex` picks sample `s<index>` from the metadata passed to `compile`. */
function makeWavePatch({ sampleIndex = 0, ...params }: Record<string, number>, extra: Partial<ModularInstrument> = {}): ModularInstrument {
  const base: ModularInstrument = {
    id: 'i1', kind: 'modular', name: 'Test',
    modules: {
      note: { id: 'note', type: 'note', params: {}, pos: { x: 0, y: 0 } },
      wv: { id: 'wv', type: 'wave', params, sampleId: `s${sampleIndex}`, pos: { x: 0, y: 0 } },
      out: { id: 'out', type: 'output', params: { gain: 1 }, pos: { x: 0, y: 0 } },
    },
    connections: {
      c1: { id: 'c1', from: { moduleId: 'note', port: 'freq' }, to: { moduleId: 'wv', port: 'freq' }, gain: 1 },
      c2: { id: 'c2', from: { moduleId: 'wv', port: 'out' }, to: { moduleId: 'out', port: 'inL' }, gain: 1 },
    },
    outputId: 'out',
    effectSettings: { ...DEFAULT_EFFECT_SETTINGS },
    channelId: MASTER_CHANNEL_ID,
    pan: 0,
  }
  return {
    ...base,
    modules: { ...base.modules, ...extra.modules },
    connections: { ...base.connections, ...extra.connections },
  }
}

/** Minimal mock of ParamRefRegistry — records keys and returns el.const nodes. */
function mockParamRefs() {
  const keys = new Set<string>()
  return {
    keys,
    getOrCreate(key: string, value: number) {
      keys.add(key)
      return el.const({ key, value })
    },
  }
}

const compile = (
  inst: ModularInstrument,
  freqHz: number,
  sampleMeta: SampleMeta[],
  paramRefs?: ReturnType<typeof mockParamRefs>,
) =>
  compileModular(
    inst, el.const({ value: freqHz }), el.const({ value: 0 }), 'voice',
    Object.fromEntries(sampleMeta.map((m, i) => [`s${i}`, m])), 1, {}, undefined, paramRefs as never,
  )

/** Visit every Elementary node in a repr tree (see delayTime.test.ts). */
function walkAll(n: unknown, visit: (node: Record<string, unknown>) => void) {
  if (!n || typeof n !== 'object') return
  const node = n as Record<string, unknown>
  if (node.symbol === '__ELEM_NODE__') visit(node)
  const children = node.children
  if (Array.isArray(children)) {
    for (const c of children) walkAll(c, visit)
    return
  }
  if (children && children !== 0) {
    const pair = children as Record<string, unknown>
    walkAll(pair.hd, visit)
    walkAll(pair.tl, visit)
    return
  }
  walkAll(node.hd, visit)
  walkAll(node.tl, visit)
}

/** Collect {kind, props, children} triples in a repr tree. */
function collect(n: unknown): Array<{ kind: string; props: Record<string, unknown>; children: unknown }> {
  const found: Array<{ kind: string; props: Record<string, unknown>; children: unknown }> = []
  walkAll(n, (node) => found.push({
    kind: node.kind as string,
    props: (node.props ?? {}) as Record<string, unknown>,
    children: node.children,
  }))
  return found
}

/** Estimate the frequency of a periodic signal via up-crossings (one per
 *  cycle), skipping the initial const-glide ramp. */
function estimateFreq(samples: Float32Array, sampleRate: number, skip = 2000): number {
  let crossings = 0
  for (let i = skip + 1; i < samples.length; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) crossings++
  }
  return (crossings * sampleRate) / (samples.length - skip)
}

describe('wave module structure', () => {
  it('reads the whole sample as one cycle via table + phasor', () => {
    const refs = mockParamRefs()
    const { left } = compile(makeWavePatch({ sampleIndex: 0, finetune: 0, gain: 1 }), 440, [META_SHORT], refs)
    const nodes = collect(left)
    const table = nodes.find((n) => ['table', 'mc.table'].includes(n.kind as string))
    expect(table).toBeDefined()
    expect(table!.props.path).toBe('wavehash')
    // The table index is the phasor plus the phase offset, wrapped to 0..1 — no duration
    // scaling, so one full sample = one cycle.
    const index = collect(table!.children)
    expect(index.some((n) => n.kind === 'phasor')).toBe(true)
    expect(index.some((n) => n.kind === 'floor')).toBe(true)
  })

  it('does not normalize pitch against the sample rate (no :rf: factor)', () => {
    const { left } = compile(makeWavePatch({ sampleIndex: 0, finetune: 0, gain: 1 }), 440, [META_SHORT])
    const nodes = collect(left)
    expect(nodes.some((n) => n.kind === 'const' && String(n.props.key ?? '').includes(':rf:'))).toBe(false)
  })

  it('registers a live ref for gain; tuning is compiled in', () => {
    const refs = mockParamRefs()
    compile(makeWavePatch({ sampleIndex: 0, finetune: 0, gain: 1 }), 440, [META_SHORT], refs)
    expect(refs.keys.has('i1:wv:gain')).toBe(true)
    expect(refs.keys.has('i1:wv:finetune')).toBe(false)
  })

  it('falls back to silence without an eligible sample', () => {
    const { left } = compile(makeWavePatch({ sampleIndex: 0, finetune: 0, gain: 1 }), 440, [])
    expect(collect(left).some((n) => ['table', 'mc.table'].includes(n.kind as string))).toBe(false)
  })

  it('filters out samples longer than the max waveform length', () => {
    // The long sample is ineligible, so referencing it plays nothing.
    const { left } = compile(makeWavePatch({ sampleIndex: 0, finetune: 0, gain: 1 }), 440, [META_LONG])
    expect(collect(left).some((n) => ['table', 'mc.table'].includes(n.kind as string))).toBe(false)

    // With both: the short one plays, the long one stays silent.
    const both0 = compile(makeWavePatch({ sampleIndex: 0, finetune: 0, gain: 1 }), 440, [META_SHORT, META_LONG])
    expect(collect(both0.left).find((n) => ['table', 'mc.table'].includes(n.kind as string))?.props.path).toBe('wavehash')
    const both1 = compile(makeWavePatch({ sampleIndex: 1, finetune: 0, gain: 1 }), 440, [META_SHORT, META_LONG])
    expect(collect(both1.left).some((n) => ['table', 'mc.table'].includes(n.kind as string))).toBe(false)
  })

  it('switching the sample swaps the table path', () => {
    const { left } = compile(makeWavePatch({ sampleIndex: 1, finetune: 0, gain: 1 }), 440, [META_SHORT, META_SHORT_2])
    expect(collect(left).find((n) => ['table', 'mc.table'].includes(n.kind as string))?.props.path).toBe('wavehash2')
  })
})

describe('wave module rendering', () => {
  /** One full cycle of a 4 Hz sine spanning exactly 0.25 s (the whole buffer). */
  const pcm = (() => {
    const frames = 11025
    const data = new Float32Array(frames)
    for (let i = 0; i < frames; i++) data[i] = Math.sin((2 * Math.PI * 4 * i) / 44100)
    return data
  })()

  async function renderWave(freqHz: number, inst = makeWavePatch({ sampleIndex: 0, finetune: 0, gain: 1 })): Promise<Float32Array> {
    const { left, right } = compile(inst, freqHz, [META_SHORT])
    const r = new OfflineRenderer()
    await r.initialize({
      numInputChannels: 0, numOutputChannels: 2, blockSize: 512, sampleRate: 44100,
      virtualFileSystem: { wavehash: pcm },
    })
    await r.render(left, right)
    const blocks = 20
    const all = new Float32Array(blocks * 512)
    const L = new Float32Array(512)
    const R = new Float32Array(512)
    for (let b = 0; b < blocks; b++) {
      r.process([], [L, R])
      all.set(L, b * 512)
    }
    return all
  }

  it('plays one buffer cycle per wave: 50 Hz in → ~50 Hz out', async () => {
    const out = await renderWave(50)
    expect(Math.max(...Array.from(out, Math.abs))).toBeGreaterThan(0.1)
    const f = estimateFreq(out, 44100)
    expect(f).toBeGreaterThan(45)
    expect(f).toBeLessThan(55)
  })

  it('doubling the frequency doubles the output pitch', async () => {
    const out = await renderWave(100)
    const f = estimateFreq(out, 44100)
    expect(f).toBeGreaterThan(90)
    expect(f).toBeLessThan(110)
  })
})

describe('wave module as an oscillator', () => {
  const pcm = Float32Array.from({ length: 11025 }, (_, i) => Math.sin((2 * Math.PI * 4 * i) / 44100))

  async function render(inst: ModularInstrument, freqHz = 50): Promise<Float32Array> {
    const { left, right } = compile(inst, freqHz, [META_SHORT])
    const r = new OfflineRenderer()
    await r.initialize({ numInputChannels: 0, numOutputChannels: 2, blockSize: 512, sampleRate: 44100, virtualFileSystem: { wavehash: pcm } })
    await r.render(left, right)
    const all = new Float32Array(20 * 512)
    const L = new Float32Array(512)
    const R = new Float32Array(512)
    for (let b = 0; b < 20; b++) {
      r.process([], [L, R])
      all.set(L, b * 512)
    }
    return all
  }

  const lfoInto = (port: string, params: Record<string, number>, gain = 1): Partial<ModularInstrument> => ({
    modules: { lfo: { id: 'lfo', type: 'lfo', params, pos: { x: 0, y: 0 } } },
    connections: { c3: { id: 'c3', from: { moduleId: 'lfo', port: 'out' }, to: { moduleId: 'wv', port }, gain } },
  })

  it('tunes by octave and semitones', async () => {
    expect(estimateFreq(await render(makeWavePatch({ octave: 1 })), 44100)).toBeCloseTo(100, -1)
    expect(estimateFreq(await render(makeWavePatch({ semi: -12 }), 100), 44100)).toBeCloseTo(50, -1)
  })

  it('registers live refs for depths and phase, not for the structural tuning', () => {
    const refs = mockParamRefs()
    compile(makeWavePatch({}, lfoInto('fm', {})), 440, [META_SHORT], refs)
    for (const k of ['fmDepth', 'phase']) expect(refs.keys.has(`i1:wv:${k}`)).toBe(true)
    for (const k of ['octave', 'semi', 'finetune']) expect(refs.keys.has(`i1:wv:${k}`)).toBe(false)
  })

  it('stays bounded under deep through-zero FM', async () => {
    const out = await render(makeWavePatch({ fmDepth: 4 }, lfoInto('fm', { rate: 7, amountScale: 1 })))
    expect(out.every(Number.isFinite)).toBe(true)
    expect(Math.max(...Array.from(out, Math.abs))).toBeLessThanOrEqual(1.0001)
    expect(Math.max(...Array.from(out, Math.abs))).toBeGreaterThan(0.5)
  })

  it('adds phase modulation and resyncs on the sync inlet', () => {
    const refs = mockParamRefs()
    const { left } = compile(makeWavePatch({}, {
      ...lfoInto('pm', {}),
      connections: {
        c3: { id: 'c3', from: { moduleId: 'lfo', port: 'out' }, to: { moduleId: 'wv', port: 'pm' }, gain: 1 },
        c4: { id: 'c4', from: { moduleId: 'note', port: 'freq' }, to: { moduleId: 'wv', port: 'sync' }, gain: 1 },
      },
    }), 440, [META_SHORT], refs)
    expect(refs.keys.has('i1:wv:pmDepth')).toBe(true)
    const kinds = collect(left).map((n) => n.kind)
    expect(kinds).toContain('sphasor')
  })
})

describe('wave module wavetables', () => {
  /** Two 256-frame frames: +0.5 then −0.5, so the output level shows the position. */
  const table = Float32Array.from({ length: 512 }, (_, i) => (i < 256 ? 0.5 : -0.5))
  const META_TABLE: SampleMeta = { hash: 'tablehash', channels: 1, sampleRate: 44100, frames: 512, cycleLength: 256 }

  async function level(params: Record<string, number>): Promise<number> {
    const { left, right } = compile(makeWavePatch(params), 441, [META_TABLE])
    const r = new OfflineRenderer()
    await r.initialize({ numInputChannels: 0, numOutputChannels: 2, blockSize: 512, sampleRate: 44100, virtualFileSystem: { tablehash: table } })
    await r.render(left, right)
    const L = new Float32Array(512)
    const R = new Float32Array(512)
    let sum = 0
    for (let b = 0; b < 10; b++) {
      r.process([], [L, R])
      // Skip the first blocks while the param consts settle.
      if (b >= 2) sum += L.reduce((acc, v) => acc + v, 0)
    }
    return sum / (8 * 512)
  }

  it('crossfades between frames by position', async () => {
    expect(await level({ position: 0 })).toBeCloseTo(0.5, 2)
    expect(await level({ position: 1 })).toBeCloseTo(-0.5, 2)
    expect(await level({ position: 0.5 })).toBeCloseTo(0, 2)
  })

  it('reads the whole sample as one cycle when the cycle choice says so', async () => {
    // One cycle across both halves averages to ~0.
    expect(Math.abs(await level({ cycle: 1 }))).toBeLessThan(0.03)
  })

  it('adds a crossfading second read only for tables', () => {
    const tables = (meta: SampleMeta) => collect(compile(makeWavePatch({}), 440, [meta]).left)
      .filter((n) => ['table', 'mc.table'].includes(n.kind)).reduce((keys, n) => keys.add(n.props.key), new Set()).size
    expect(tables(META_TABLE)).toBe(2)
    expect(tables(META_SHORT)).toBe(1)
  })
})

describe('wave module band-limited tables', () => {
  const SR = 44100
  const withMips = (meta: SampleMeta, size: number): SampleMeta => ({
    ...meta,
    tables: wavetableTables(new Set(Array.from({ length: meta.channels }, (_, c) => wavetableMipKey(meta.hash, size, c)))),
  })

  async function renderWith(inst: ModularInstrument, freqHz: number, meta: SampleMeta, vfs: Record<string, Float32Array>, blocks = 24): Promise<Float32Array> {
    const { left, right } = compile(inst, freqHz, [meta])
    const r = new OfflineRenderer()
    await r.initialize({ numInputChannels: 0, numOutputChannels: 2, blockSize: 512, sampleRate: SR, virtualFileSystem: vfs })
    await r.render(left, right)
    const all = new Float32Array(blocks * 512)
    const L = new Float32Array(512)
    const R = new Float32Array(512)
    for (let b = 0; b < blocks; b++) {
      r.process([], [L, R])
      all.set(L, b * 512)
    }
    return all.subarray(2048)
  }

  /** Hann-windowed single-bin magnitude at `hz`. */
  function magnitude(x: Float32Array, hz: number): number {
    let re = 0, im = 0
    for (let i = 0; i < x.length; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (x.length - 1))
      re += x[i] * w * Math.cos((2 * Math.PI * hz * i) / SR)
      im -= x[i] * w * Math.sin((2 * Math.PI * hz * i) / SR)
    }
    return Math.hypot(re, im) / (x.length / 4)
  }

  const saw = Float32Array.from({ length: 2048 }, (_, i) => (2 * i) / 2048 - 1)
  const META_SAW: SampleMeta = { hash: 'sawhash', channels: 1, sampleRate: SR, frames: 2048, cycleLength: 2048 }

  it('plays through one wtosc per channel once the tables are in', () => {
    const stereo: SampleMeta = { ...META_SAW, channels: 2 }
    const inst = makeWavePatch({}, {
      connections: { c5: { id: 'c5', from: { moduleId: 'wv', port: 'outR' }, to: { moduleId: 'out', port: 'inR' }, gain: 1 } },
    })
    const { left, right } = compile(inst, 440, [withMips(stereo, 2048)])
    const nodes = [...collect(left), ...collect(right)]
    expect(nodes.filter((n) => n.kind === 'wtosc').map((n) => n.props.path).sort()).toEqual(['sawhash:wt:2048:c0', 'sawhash:wt:2048:c1'])
    expect(nodes.some((n) => ['table', 'mc.table'].includes(n.kind))).toBe(false)
  })

  it('reads the raw cycle until the tables are in', () => {
    const nodes = collect(compile(makeWavePatch({}), 440, [{ ...META_SAW, tables: wavetableTables(new Set(['other'])) }]).left)
    expect(nodes.some((n) => n.kind === 'wtosc')).toBe(false)
    expect(nodes.some((n) => n.kind === 'mc.table')).toBe(true)
  })

  it('reports the tables it builds — the right channel only once outR is read', () => {
    const stereo: SampleMeta = { ...META_SAW, channels: 2 }
    const usedBy = (inst: ModularInstrument) => {
      const tables = wavetableTables()
      compile(inst, 440, [{ ...stereo, tables }])
      return [...tables.used.keys()].sort()
    }
    expect(usedBy(makeWavePatch({}))).toEqual(['sawhash:wt:2048:c0'])
    expect(usedBy(makeWavePatch({}, {
      connections: { c5: { id: 'c5', from: { moduleId: 'wv', port: 'outR' }, to: { moduleId: 'out', port: 'inR' }, gain: 1 } },
    }))).toEqual(['sawhash:wt:2048:c0', 'sawhash:wt:2048:c1'])
    // A wave module nothing listens to builds nothing, so it wants no tables.
    expect(usedBy(makeWavePatch({}, { connections: { c2: { id: 'c2', from: { moduleId: 'note', port: 'freq' }, to: { moduleId: 'out', port: 'inL' }, gain: 1 } } }))).toEqual([])
    expect(usedBy(makeWavePatch({ cycle: 3 }))).toEqual(['sawhash:wt:512:c0'])
  })

  it('keeps a high note free of the aliases the raw cycle folds back', async () => {
    const f = 3100
    const folded = [8, 9, 10, 11].map((n) => SR - n * f)
    const raw = await renderWith(makeWavePatch({}), f, META_SAW, { sawhash: saw })
    const banded = await renderWith(makeWavePatch({}), f, withMips(META_SAW, 2048), { 'sawhash:wt:2048:c0': buildWavetableMips(saw, 2048) })
    expect(magnitude(banded, f)).toBeCloseTo(magnitude(raw, f), 1)
    for (const hz of folded) {
      expect(magnitude(raw, hz)).toBeGreaterThan(0.02)
      expect(magnitude(banded, hz)).toBeLessThan(0.005)
    }
  })

  it('morphs across frames by position', async () => {
    // Two 256-frame frames: +0.5 then −0.5 (DC survives the tables).
    const table = Float32Array.from({ length: 512 }, (_, i) => (i < 256 ? 0.5 : -0.5))
    const meta = withMips({ hash: 'tablehash', channels: 1, sampleRate: SR, frames: 512, cycleLength: 256 }, 256)
    const vfs = { 'tablehash:wt:256:c0': buildWavetableMips(table, 256) }
    const mean = async (position: number) => {
      const out = await renderWith(makeWavePatch({ position }), 441, meta, vfs, 10)
      return out.reduce((a, b) => a + b, 0) / out.length
    }
    expect(await mean(0)).toBeCloseTo(0.5, 2)
    expect(await mean(1)).toBeCloseTo(-0.5, 2)
    expect(await mean(0.5)).toBeCloseTo(0, 2)
  })

  it('feeds sync to the reset input', () => {
    const inst = makeWavePatch({}, {
      connections: { c4: { id: 'c4', from: { moduleId: 'note', port: 'freq' }, to: { moduleId: 'wv', port: 'sync' }, gain: 1 } },
    })
    const wt = collect(compile(inst, 440, [withMips(META_SAW, 2048)]).left).find((n) => n.kind === 'wtosc')!
    let inputs = 0
    for (let list: unknown = wt.children; list && list !== 0; list = (list as { tl: unknown }).tl) inputs++
    expect(inputs).toBe(3)
  })
})

describe('wave module tables against the runtime', () => {
  const SR = 44100
  const META: SampleMeta = { hash: 'cyc', channels: 1, sampleRate: SR, frames: 1024, cycleLength: 1024 }
  // A smooth cycle (two harmonics): band-limiting changes nothing at a low note.
  const cycle = Float32Array.from({ length: 1024 }, (_, i) => 0.6 * Math.sin((2 * Math.PI * i) / 1024) + 0.3 * Math.sin((6 * Math.PI * i) / 1024))
  const key = wavetableMipKey('cyc', 1024, 0)

  async function play(inst: ModularInstrument, meta: SampleMeta, vfs: Record<string, Float32Array>, blocks = 16) {
    const r = new OfflineRenderer()
    await r.initialize({ numInputChannels: 0, numOutputChannels: 2, blockSize: 512, sampleRate: SR, virtualFileSystem: vfs })
    const { left, right } = compile(inst, 110, [meta])
    await r.render(left, right)
    const L = new Float32Array(blocks * 512)
    const R = new Float32Array(blocks * 512)
    const bl = new Float32Array(512)
    const br = new Float32Array(512)
    for (let b = 0; b < blocks; b++) {
      r.process([], [bl, br])
      L.set(bl, b * 512)
      R.set(br, b * 512)
    }
    return { r, L: L.subarray(2048), R: R.subarray(2048) }
  }

  it('plays silence, not a failed render, when a table it was compiled for is gone', async () => {
    const { L } = await play(makeWavePatch({}), { ...META, tables: wavetableTables(new Set([key])) }, { cyc: cycle })
    expect(Math.max(...Array.from(L, Math.abs))).toBe(0)
  })

  it('sounds like the raw cycle with phase offset, phase modulation and hard sync', async () => {
    const inst = makeWavePatch({ phase: 0.25, pmDepth: 0.2 }, {
      modules: {
        lfo: { id: 'lfo', type: 'lfo', params: { rate: 5 }, pos: { x: 0, y: 0 } },
        // A 40 Hz square: its rising edges hard-sync the wave.
        sub: { id: 'sub', type: 'lfo', params: { rate: 40, waveform: 3 }, pos: { x: 0, y: 0 } },
      },
      connections: {
        c3: { id: 'c3', from: { moduleId: 'lfo', port: 'out' }, to: { moduleId: 'wv', port: 'pm' }, gain: 1 },
        c4: { id: 'c4', from: { moduleId: 'sub', port: 'out' }, to: { moduleId: 'wv', port: 'sync' }, gain: 1 },
      },
    })
    const raw = (await play(inst, META, { cyc: cycle })).L
    const banded = (await play(inst, { ...META, tables: wavetableTables(new Set([key])) }, { cyc: cycle, [key]: buildWavetableMips(cycle, 1024) })).L
    let err = 0
    for (let i = 0; i < raw.length; i++) err = Math.max(err, Math.abs(raw[i] - banded[i]))
    expect(Math.max(...Array.from(raw, Math.abs))).toBeGreaterThan(0.5)
    expect(err).toBeLessThan(0.02)
  })

  it('resyncs on jumps only — a slowly rising sync source leaves either path running', async () => {
    const inst = makeWavePatch({}, {
      modules: { sub: { id: 'sub', type: 'lfo', params: { rate: 3, waveform: 2 }, pos: { x: 0, y: 0 } } },
      connections: { c4: { id: 'c4', from: { moduleId: 'sub', port: 'out' }, to: { moduleId: 'wv', port: 'sync' }, gain: 1 } },
    })
    const plain = (await play(makeWavePatch({}), META, { cyc: cycle })).L
    for (const synced of [
      (await play(inst, META, { cyc: cycle })).L,
      (await play(inst, { ...META, tables: wavetableTables(new Set([key])) }, { cyc: cycle, [key]: buildWavetableMips(cycle, 1024) })).L,
    ]) {
      let err = 0
      for (let i = 0; i < plain.length; i++) err = Math.max(err, Math.abs(plain[i] - synced[i]))
      expect(err).toBeLessThan(0.02)
    }
  })

  it('plays each channel of a stereo sample from its own tables', async () => {
    const meta: SampleMeta = { hash: 'st', channels: 2, sampleRate: SR, frames: 256, cycleLength: 256 }
    const keys = [wavetableMipKey('st', 256, 0), wavetableMipKey('st', 256, 1)]
    const inst = makeWavePatch({}, {
      connections: { c5: { id: 'c5', from: { moduleId: 'wv', port: 'outR' }, to: { moduleId: 'out', port: 'inR' }, gain: 1 } },
    })
    const { L, R } = await play(inst, { ...meta, tables: wavetableTables(new Set(keys)) }, {
      [keys[0]]: buildWavetableMips(new Float32Array(256).fill(0.5), 256),
      [keys[1]]: buildWavetableMips(new Float32Array(256).fill(-0.25), 256),
    }, 8)
    const mean = (x: Float32Array) => x.reduce((a, b) => a + b, 0) / x.length
    expect(mean(L)).toBeCloseTo(0.5, 2)
    expect(mean(R)).toBeCloseTo(-0.25, 2)
  })

  it('keeps the tables a playing graph holds through a prune, and lists names (what syncing relies on)', async () => {
    const { r } = await play(makeWavePatch({}), { ...META, tables: wavetableTables(new Set([key])) }, {
      cyc: cycle, [key]: buildWavetableMips(cycle, 1024), unused: new Float32Array(4),
    }, 2)
    r.pruneVirtualFileSystem()
    const names = r.listVirtualFileSystem() as string[]
    expect(names).toContain(key)
    expect(names).not.toContain('unused')
  })
})
