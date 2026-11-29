import { buildWavetableMips, type WavetableMipRequest } from '../engine/wavetableMips'

/** The slice of `AudioHost` this needs (a fake in tests). */
export interface WavetableVfsHost {
  listVfs(): Promise<Set<string>>
  updateVfs(vfs: Record<string, Float32Array>): Promise<void>
}

export interface WavetableVfs {
  /** Table keys in the VFS that the last compile asked for — pass to the next compile. */
  keys(): ReadonlySet<string>
  /** Bumps when `keys()` gains or loses tables a compile should pick up. */
  revision(): number
  /** Whether tables are being built or uploaded right now. */
  busy(): boolean
  /** The tables the last compile's graph uses (`WavetableTables.used`); builds the missing ones. */
  want(requests: Iterable<WavetableMipRequest>): void
  /** After a VFS prune: forget the tables it dropped. No graph used them, so
   *  nothing recompiles; a later compile that wants them again rebuilds them. */
  pruned(): Promise<void>
  /** Wants `requests` and resolves once their tables are in (or can't be built). */
  ensure(requests: Iterable<WavetableMipRequest>): Promise<void>
}

/**
 * Keeps the band-limited wave tables the graph uses in the VFS. Audio comes
 * from `loadPcm` (decoded channels by sample hash), cached only for the samples
 * a graph wants tables of. `onChange` fires when `keys()` changes in a way a
 * compile should see — recompile then.
 */
export function createWavetableVfs(
  host: WavetableVfsHost,
  loadPcm: (hash: string) => Promise<Float32Array[] | null>,
  onChange: () => void,
): WavetableVfs {
  const pcm = new Map<string, Promise<Float32Array[] | null>>()
  let wanted = new Map<string, WavetableMipRequest>()
  let keys: ReadonlySet<string> = new Set()
  let rev = 0
  let running: Promise<void> | null = null
  let again = false

  const audioOf = (hash: string) => {
    let p = pcm.get(hash)
    if (!p) {
      p = loadPcm(hash).catch((err) => {
        console.error('[wavetableVfs] decoding failed:', err)
        return null
      })
      pcm.set(hash, p)
    }
    return p
  }

  const reconcile = async (): Promise<void> => {
    const present = await host.listVfs()
    for (const r of wanted.values()) {
      if (present.has(r.key)) continue
      const channels = await audioOf(r.hash)
      const data = channels?.[r.channel]
      if (!data) continue
      await host.updateVfs({ [r.key]: buildWavetableMips(data, r.size) })
      present.add(r.key)
      // Long tables take a while: let the UI breathe between them.
      await new Promise((res) => setTimeout(res, 0))
    }
    const next = new Set([...wanted.keys()].filter((k) => present.has(k)))
    if (next.size !== keys.size || [...next].some((k) => !keys.has(k))) {
      keys = next
      rev++
      onChange()
    }
  }

  const kick = (): Promise<void> => {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        try {
          await reconcile()
        } catch (err) {
          console.error('[wavetableVfs] building tables failed:', err)
        }
      } while (again)
      running = null
    })()
    return running
  }

  const setWanted = (requests: Iterable<WavetableMipRequest>) => {
    wanted = new Map([...requests].map((r) => [r.key, r]))
    // Keep decoded audio only for samples still in use.
    const hashes = new Set([...wanted.values()].map((r) => r.hash))
    for (const h of pcm.keys()) if (!hashes.has(h)) pcm.delete(h)
  }

  return {
    keys: () => keys,
    revision: () => rev,
    busy: () => running !== null,
    want(requests) {
      setWanted(requests)
      const missing = [...wanted.keys()].some((k) => !keys.has(k))
      const extra = [...keys].some((k) => !wanted.has(k))
      if (missing || extra) void kick()
    },
    async pruned() {
      const present = await host.listVfs()
      keys = new Set([...keys].filter((k) => present.has(k)))
    },
    ensure(requests) {
      setWanted(requests)
      return kick()
    },
  }
}
