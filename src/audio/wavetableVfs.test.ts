import { describe, expect, it, vi } from 'vitest'
import { createWavetableVfs, type WavetableVfsHost } from './wavetableVfs'
import { wavetableMipKey, type WavetableMipRequest } from '../engine/wavetableMips'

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
