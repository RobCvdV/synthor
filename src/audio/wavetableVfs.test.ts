import { describe, expect, it, vi } from 'vitest'
import OfflineRenderer from '@elemaudio/offline-renderer'
import { el } from '@elemaudio/core'
import { compileModular } from '../engine/modular'
import type { SampleMeta } from '../engine/instruments'
import { DEFAULT_EFFECT_SETTINGS, MASTER_CHANNEL_ID, type ModularInstrument } from '../domain/types'
import { createWavetableVfs, type WavetableVfsHost } from './wavetableVfs'
import { wavetableMipKey, wavetableTables, type WavetableMipRequest } from '../engine/wavetableMips'

function fakeHost() {
  const store = new Map<string, Float32Array>()
  const host: WavetableVfsHost & { store: typeof store } = {
    store,
    listVfs: vi.fn(async () => new Set(store.keys())),
    updateVfs: vi.fn(async (vfs: Record<string, Float32Array>) => {
      for (const [k, v] of Object.entries(vfs)) store.set(k, v)
    }),
  }
  return host
}

const request = (hash: string, size: number, channel = 0): WavetableMipRequest => ({
  key: wavetableMipKey(hash, size, channel), hash, size, channel,
})
/** Decodes any known hash to `channels` channels of 512 frames. */
const loader = (known: Record<string, number>) =>
  vi.fn(async (hash: string) => (known[hash] ? Array.from({ length: known[hash] }, () => new Float32Array(512).fill(0.5)) : null))

describe('createWavetableVfs', () => {
  it('builds and uploads the wanted tables, then reports their keys', async () => {
    const host = fakeHost()
    const onChange = vi.fn()
    const mips = createWavetableVfs(host, loader({ a: 2 }), onChange)
    await mips.ensure([request('a', 256, 0), request('a', 256, 1)])
    expect([...mips.keys()].sort()).toEqual(['a:wt:256:c0', 'a:wt:256:c1'])
    expect(host.store.get('a:wt:256:c0')?.[1]).toBe(2) // two 256-frame cycles in 512 frames
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(mips.revision()).toBe(1)
  })

  it('decodes a sample once, only when a table of it is wanted', async () => {
    const load = loader({ a: 1, b: 1 })
    const mips = createWavetableVfs(fakeHost(), load, () => {})
    await mips.ensure([request('a', 256), request('a', 128)])
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith('a')
  })

  it('skips tables already in the VFS and samples it has no audio for', async () => {
    const host = fakeHost()
    host.store.set('a:wt:256:c0', new Float32Array(1))
    const mips = createWavetableVfs(host, loader({}), () => {})
    await mips.ensure([request('a', 256), request('c', 256)])
    expect(host.updateVfs).not.toHaveBeenCalled()
    expect([...mips.keys()]).toEqual(['a:wt:256:c0'])
  })

  it('forgets pruned tables without a recompile, and rebuilds them when wanted again', async () => {
    const host = fakeHost()
    const onChange = vi.fn()
    const mips = createWavetableVfs(host, loader({ a: 1 }), onChange)
    await mips.ensure([request('a', 256)])
    host.store.clear()
    await mips.pruned()
    expect([...mips.keys()]).toEqual([])
    expect(onChange).toHaveBeenCalledTimes(1)
    // The next compile still wants it: it's built again and picked up.
    mips.want([request('a', 256)])
    await vi.waitFor(() => expect([...mips.keys()]).toEqual(['a:wt:256:c0']))
    expect(host.updateVfs).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('does nothing when a compile wants what is already in', async () => {
    const host = fakeHost()
    const mips = createWavetableVfs(host, loader({ a: 1 }), () => {})
    await mips.ensure([request('a', 256)])
    mips.want([request('a', 256)])
    expect(mips.busy()).toBe(false)
    expect(host.listVfs).toHaveBeenCalledTimes(1)
  })

  it('drops keys no graph wants any more', async () => {
    const mips = createWavetableVfs(fakeHost(), loader({ a: 1 }), () => {})
    await mips.ensure([request('a', 256)])
    await mips.ensure([request('a', 128)])
    expect([...mips.keys()]).toEqual(['a:wt:128:c0'])
  })
})

describe('wave tables, end to end against the runtime', () => {
  // The app's flow: compile (raw cycles) → the graph reports its tables → build and upload
  // → recompile with them → the note plays band-limited, and a prune keeps what it holds.
  it('turns an aliasing wave note into a clean one after the tables are in', async () => {
    const SR = 44100
    const saw = Float32Array.from({ length: 2048 }, (_, i) => (2 * i) / 2048 - 1)
    const meta: SampleMeta = { hash: 'saw', channels: 1, sampleRate: SR, frames: 2048, cycleLength: 2048 }
    const inst: ModularInstrument = {
      id: 'i1', kind: 'modular', name: 'Wave',
      modules: {
        note: { id: 'note', type: 'note', params: {}, pos: { x: 0, y: 0 } },
        wv: { id: 'wv', type: 'wave', params: {}, sampleId: 's0', pos: { x: 0, y: 0 } },
        out: { id: 'out', type: 'output', params: { gain: 1 }, pos: { x: 0, y: 0 } },
      },
      connections: {
        c1: { id: 'c1', from: { moduleId: 'note', port: 'freq' }, to: { moduleId: 'wv', port: 'freq' }, gain: 1 },
        c2: { id: 'c2', from: { moduleId: 'wv', port: 'out' }, to: { moduleId: 'out', port: 'inL' }, gain: 1 },
      },
      outputId: 'out', effectSettings: { ...DEFAULT_EFFECT_SETTINGS }, channelId: MASTER_CHANNEL_ID, pan: 0,
    }
    const r = new OfflineRenderer()
    await r.initialize({ numInputChannels: 0, numOutputChannels: 1, blockSize: 512, sampleRate: SR, virtualFileSystem: { saw } })
    const host: WavetableVfsHost = {
      listVfs: async () => new Set(r.listVirtualFileSystem() as string[]),
      updateVfs: async (vfs) => { r.updateVirtualFileSystem(vfs) },
    }
    const f = 3100
    const compileAndPlay = async (tables: ReturnType<typeof wavetableTables>) => {
      await r.render(compileModular(inst, el.const({ value: f }), el.const({ value: 1 }), 'v', { s0: { ...meta, tables } }).left)
      const out = new Float32Array(24 * 512)
      const buf = new Float32Array(512)
      for (let b = 0; b < 24; b++) { r.process([], [buf]); out.set(buf, b * 512) }
      return out.subarray(4096)
    }
    // Energy where a naive saw's 8th harmonic folds back (44.1 kHz − 8·3.1 kHz).
    const folded = (x: Float32Array) => {
      let re = 0, im = 0
      for (let i = 0; i < x.length; i++) {
        re += x[i] * Math.cos((2 * Math.PI * (SR - 8 * f) * i) / SR)
        im += x[i] * Math.sin((2 * Math.PI * (SR - 8 * f) * i) / SR)
      }
      return Math.hypot(re, im) / x.length
    }

    const onChange = vi.fn()
    const mips = createWavetableVfs(host, async (hash) => (hash === 'saw' ? [saw] : null), onChange)
    const first = wavetableTables(mips.keys())
    const raw = await compileAndPlay(first)
    await mips.ensure(first.used.values())
    expect(onChange).toHaveBeenCalledTimes(1)

    const second = wavetableTables(mips.keys())
    const banded = await compileAndPlay(second)
    expect(folded(raw)).toBeGreaterThan(10 * folded(banded))
    // The graph uses what it was built with, so a second pass wants nothing new.
    mips.want(second.used.values())
    expect(mips.busy()).toBe(false)

    r.pruneVirtualFileSystem()
    await mips.pruned()
    expect([...mips.keys()]).toEqual(['saw:wt:2048:c0'])
  })
})
