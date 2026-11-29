import { useEffect, useRef } from 'react'
import { AudioHost, OUTPUT_WARMUP_MS } from '../audio/host'
import { compileGraph, type DecodedSize } from '../engine/compile'
import { buildArrangement, resolveStep, type StepRef } from '../engine/arrangement'
import { buildPlaybackData, slicePlaybackData, type PlaybackData } from '../player/playbackData'
import { trackMuteValues } from '../player/cues'
import { buildTxSeqData } from '../player/txSeqData'
import { syncSamplesToVfs } from '../audio/vfsLoader'
import { createWavetableVfs } from '../audio/wavetableVfs'
import { wavetableTables } from '../engine/wavetableMips'
import { decodePcm } from '../audio/vfsDecode'
import { readSampleAsset } from '../persist/sampleStorage'
import { withAudition } from '../engine/audition'
import { syncAudition } from './auditionSync'
import { computeSlotLayouts } from '../engine/voiceSlotLayout'
import { liveGraphOptions } from '../player/liveSlot'
import { liveVoiceCount } from '../domain/types'
import { structuralParamsKey } from '../domain/moduleDefs'
import { useDocStore } from '../state/docStore'
import { useMidiStore } from '../state/midiStore'
import { useProjectStore } from '../state/projectStore'
import { useTransportStore } from '../state/transportStore'
import { rowHz } from '../domain/notes'
import { useAppStore } from '../state/appStore'
import { useAudioStore } from '../state/audioStore'

/** Live notes route against the open song and the free-play selection. */
function storeLiveContext() {
  const { freePlay, selectedInstrumentId } = useAppStore.getState()
  return { doc: useDocStore.getState().doc, freePlay, selectedInstrumentId }
}

/**
 * Wires reactive stores to the audio host + the txSeq native sequencer.
 *
 * Playback runs entirely inside the Elementary runtime: the txSeq node holds
 * the per-slot sequences (uploaded as one shared resource), runs the row
 * clock on the audio thread, and the graph reads its outputs directly.
 * Note edits, transport, and BPM changes never recompile — they arrive as a
 * new data upload plus a cmd/rowsPerSec prop update on the keyed txSeq ref.
 * txSeq events feed the UI row counter.
 *
 * The graph is only recompiled for structural edits (instrument changes,
 * track add/remove, effect structure, sample changes).
 *
 * Voice slots are pre-allocated per instrument based on max concurrent tracks
 * in any single pattern. Tracks from non-overlapping patterns share slots.
 * Renders are coalesced to one per animation frame.
 */
export function useEngine(): AudioHost {
  const hostRef = useRef<AudioHost | null>(null)
  if (hostRef.current === null) hostRef.current = new AudioHost({ liveContext: storeLiveContext })
  const host = hostRef.current

  // The master meter (MeterCanvas) polls this in every build, dev or packaged.
  const g = globalThis as Record<string, unknown>
  g.__host = host

  // Dev-only handles for debugging.
  if (import.meta.env.DEV) {
    g.__docStore = useDocStore
    g.__transportStore = useTransportStore
    g.__midiStore = useMidiStore
    import('@elemaudio/core').then((m) => { g.__el = m.el })
  }

  const vfsSyncRef = useRef<Promise<void> | null>(null)
  const vfsSeqRef = useRef(0)
  const lastVfsKeysRef = useRef('')
  const vfsLoadedRef = useRef<Set<string>>(new Set())
  const l1SumsRef = useRef<Record<string, number>>({})
  const decodedSizesRef = useRef<Record<string, DecodedSize>>({})

  const lastStructuralKeyRef = useRef('')
  const lastEpochRef = useRef(0)

  /** Latest playback data from the most recent pass — a deferred play-start
   *  must upload the data matching the live graph, not its own stale pass. */
  const latestPlaybackRef = useRef<PlaybackData | null>(null)
  /** Promise of the most recent host.render(). Awaited before the play cmd so
   *  the row clock never starts on a graph still uploading. Never nulled — a
   *  resolved promise awaits instantly. */
  const renderSettleRef = useRef<Promise<void> | null>(null)

  /** The keyed txSeq ref, created once per host.  Its identity survives
   *  recompiles, so the node (and its row clock) persists across them. */
  const txSeqNodeRef = useRef<unknown>(null)
  const setTxSeqRef = useRef<((props: Record<string, unknown>) => Promise<unknown>) | null>(null)
  const txSeqUploadRevRef = useRef(0)
  /** Global row of the node's row 0 — non-zero while a loop slice is playing. */
  const rowOffsetRef = useRef(0)

  useEffect(() => {
    let frame = 0

    // A sample being tuned in the editor plays everywhere in its tuned form.
    const audition = syncAudition(host, (ended) => {
      // Swapped out, the stored audio may have been pruned from the VFS: load it again.
      if (ended) lastVfsKeysRef.current = ''
      schedule()
    })
    /** The doc as the engine plays it. */
    const auditionL1Sums = () => {
      const o = audition.override()
      return o ? { ...l1SumsRef.current, [o.key]: audition.l1() ?? 0 } : l1SumsRef.current
    }
    const engineDoc = () => withAudition(useDocStore.getState().doc, audition.override())
    // Band-limited tables for the wave modules the graph uses, decoded from storage on demand.
    const mips = createWavetableVfs(
      host,
      async (hash) => {
        const raw = await readSampleAsset(useProjectStore.getState().slug, hash)
        return raw ? decodePcm(raw) : null
      },
      () => schedule(),
    )
    /** The table revision the live graph was compiled with, once it has rendered. */
    let renderedMipsRev = -1
    const loadedHashes = () => {
      const o = audition.override()
      return o ? new Set([...vfsLoadedRef.current, o.key]) : vfsLoadedRef.current
    }

    const liveOptions = () => {
      const { freePlay, selectedInstrumentId } = useAppStore.getState()
      return liveGraphOptions(freePlay, selectedInstrumentId)
    }

    /** Compute a structural hash over parts of the doc that require a recompile. */
    function structuralKey(): string {
      const doc = engineDoc()
      const loaded = loadedHashes()
      const parts: string[] = []

      // Live voices: which instrument and how many.
      const live = liveOptions()
      for (const id of live.liveVoiceInstIds) {
        const inst = doc.entities.instruments[id]
        parts.push(`live:${id}:${inst?.kind === 'modular' ? liveVoiceCount(inst) : inst?.kind}`)
      }

      // Instruments — any change that alters the signal chain.
      for (const [id, inst] of Object.entries(doc.entities.instruments)) {
        const chan = `ch${inst.channelId}:pan${inst.pan}`
        if (inst.kind === 'drumkit') {
          const slots = inst.slots.map((s) =>
            `${s.note}:${s.baseNote}:${s.instrumentId ?? ''}:${s.sampleId ?? ''}`,
          ).join(',')
          parts.push(`dk:${id}:${chan}:${slots}`)
        } else if (inst.kind === 'modular') {
          const mods = Object.keys(inst.modules).sort().map((mid) => {
            const mod = inst.modules[mid]
            let key = `${mid}:${mod.type}`
            // Sample changes are structural (different hash → different table key).
            if (mod.sampleId) key += `:s${mod.sampleId}`
            const params = structuralParamsKey(mod.type, mod.params)
            if (params) key += `:p[${params}]`
            return key
          }).join(',')
          const conns = Object.values(inst.connections)
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((c) => `${c.from.moduleId}:${c.from.port}->${c.to.moduleId}:${c.to.port}:${c.gain}`)
            .join(',')
          parts.push(`mod:${id}:${chan}:mods[${mods}]:conns[${conns}]:out${inst.outputId}`)
        }
      }

      // Track→instrument bindings + effect lane identity.
      for (const [id, t] of Object.entries(doc.entities.tracks)) {
        const laneDefs = t.effectLanes.map((l) => `${l.id}:${l.type}`).join(',')
        parts.push(`track:${id}->${t.instrumentId}:fx[${laneDefs}]`)
      }

      // Pattern→trackIds ordering.
      for (const [id, p] of Object.entries(doc.entities.patterns)) {
        parts.push(`pat:${id}:${p.trackIds.join(',')}`)
      }

      // Mix channels.
      for (const [id, c] of Object.entries(doc.entities.mixChannels)) {
        // conv's sample is structural: different hash → different VFS path.
        const fx = c.effects.map((e) => `${e.type}:${e.id}` + (e.sampleId ? `:s${e.sampleId}` : '')).join(',')
        parts.push(`chan:${id}:${c.kind}:${fx}`)
      }

      parts.push(`mips:${mips.revision()}`)

      // Samples.
      for (const s of Object.values(doc.entities.samples)) {
        parts.push(`samp:${s.hash}:${s.cycleLength ?? ''}:${loaded.has(s.hash) ? 'in' : 'out'}`)
      }

      // Sections.
      for (const [id, sec] of Object.entries(doc.entities.sections)) {
        parts.push(`sec:${id}:${sec.patternIds.join(',')}`)
      }

      // Instrument slot layouts — captures named inlet changes and slot counts.
      const slotLayouts = computeSlotLayouts(doc, live.ensureSlotInstId)
      for (const l of slotLayouts) {
        parts.push(`slots:${l.instId}:${l.slotCount}:${l.channelsPerSlot}:in[${l.namedInletIds.join(',')}]`)
      }

      return parts.join('|')
    }

    /** Push mute/solo state into every track-slot mute ref across all patterns.
     *  Solo overrides mute. Runs after structural recompiles (paramRefs.clear
     *  wipes the refs) and on mute/solo changes — ref-only, never a recompile. */
    const applyMuteRefs = () => {
      if (!host.isReady) return
      const { doc } = useDocStore.getState()
      const { mutedTrackNumbers, soloedTrackNumbers } = useAppStore.getState()
      const hasSolo = Object.values(soloedTrackNumbers).some(Boolean)
      // Current pattern last so it wins any slot shared between patterns.
      const muted = (n: number) => hasSolo ? !soloedTrackNumbers[n] : !!mutedTrackNumbers[n]
      for (const [key, value] of trackMuteValues(doc, muted, doc.patternId)) host.paramRefs.setValue(key, value)
    }

    const markAudioReady = () => {
      const audio = useAudioStore.getState()
      if (audio.status !== 'ready') audio.setStatus('ready')
    }

    /** Upload the latest playback data and drive the txSeq node.  Play starts
     *  a new session; update swaps data while the row keeps advancing. */
    const sendTxSeq = async (data: PlaybackData, epoch: number, isNewEpoch: boolean): Promise<void> => {
      const setTxSeq = setTxSeqRef.current
      if (!setTxSeq) return
      const t = useTransportStore.getState()
      if (!t.playing || t.playEpoch !== epoch) return

      const packed = buildTxSeqData(data)
      const dataKey = `txseq:${txSeqUploadRevRef.current++}`
      await host.updateVfs({ [dataKey]: packed })

      const { bpm, linesPerBeat } = useDocStore.getState().doc.tempo
      const rowsPerSec = rowHz(bpm, linesPerBeat)
      const offset = data.rowOffset ?? 0
      // A start outside the loop starts at its top.
      const nodeStart = t.startRow - offset >= 0 && t.startRow - offset < data.totalRows ? t.startRow - offset : 0
      const cmd = isNewEpoch
        ? {
            type: 'play',
            sessionId: epoch,
            rowsPerSec,
            startRow: nodeStart,
            totalRows: data.totalRows,
            dataPath: dataKey,
          }
        : {
            type: 'update',
            sessionId: epoch,
            rowsPerSec,
            totalRows: data.totalRows,
            dataPath: dataKey,
          }

      await setTxSeq({ cmd, dataPath: dataKey })
      rowOffsetRef.current = offset

      // Safe now: the node holds the new data; drop superseded uploads. Not
      // while new tables wait for the graph that uses them: a prune would drop them.
      if (!mips.busy() && renderedMipsRev === mips.revision()) void host.pruneVfs().then(() => mips.pruned())
    }

    const render = () => {
      frame = 0
      if (!host.isReady) return

      const doc = engineDoc()
      const slug = useProjectStore.getState().slug

      // Sync samples to VFS.
      const samples = Object.values(useDocStore.getState().doc.entities.samples)
      const keys = samples.map((s) => s.hash).sort().join(',')
      if (keys !== lastVfsKeysRef.current) {
        lastVfsKeysRef.current = keys
        if (samples.length > 0) {
          useAudioStore.getState().setStatus('warming')
          const seq = ++vfsSeqRef.current
          vfsSyncRef.current = syncSamplesToVfs(host, samples, slug).then(
            ({ loaded, l1Sums, decodedSizes }) => {
              // A newer sync has started: its result (and pending promise) wins.
              if (seq !== vfsSeqRef.current) return
              vfsSyncRef.current = null
              vfsLoadedRef.current = loaded
              l1SumsRef.current = l1Sums
              decodedSizesRef.current = decodedSizes
              useDocStore.getState().setVfsLoaded(loaded)
              // Samples compiled while still loading were silenced; recompile now they are in.
              schedule()
            },
          )
        }
      }

      /** Hold the first play command until the output stream has settled — a
       *  fresh AudioContext's first ~500ms can still gate a transient.
       *  Skips instantly once the stream is old enough; bails if the
       *  transport stopped or a newer session superseded this one. */
      const startWhenOutputSettled = async (epoch: number) => {
        while (host.outputAgeMs < OUTPUT_WARMUP_MS) {
          await new Promise((r) => setTimeout(r, 50))
          const t = useTransportStore.getState()
          if (!t.playing || t.playEpoch !== epoch) return
        }
        startPlayback(epoch)
      }

      /** Start the txSeq clock once the graph is live.  Deferred past the
       *  latest render so rows never advance against a dead graph.  Re-reads
       *  the store fresh: a stop during the wait cancels, and a newer play
       *  session (higher epoch) supersedes this deferred pass. */
      const startPlayback = (epoch: number) => {
        const t = useTransportStore.getState()
        const latest = latestPlaybackRef.current
        if (!t.playing || t.playEpoch !== epoch || !latest) return
        host.playStartTime = host.currentTime
        host.playStartRow = t.startRow
        host.paramRefs.setValue('transport:playing', 1)
        void sendTxSeq(latest, epoch, true)
        const audio = useAudioStore.getState()
        audio.setPlaybackStarted(true)
        if (audio.status !== 'ready') audio.setStatus('ready')
      }

      const doRecompile = () => {
        const { playing, startRow, playEpoch } = useTransportStore.getState()
        const { bpm, linesPerBeat } = doc.tempo
        const { playMode, currentStep } = useAppStore.getState()

        const arrangement = playMode !== 'pattern'
          ? buildArrangement(doc, playMode, currentStep)
          : undefined
        const effectiveArrangement = arrangement && arrangement.length > 1 ? arrangement : undefined

        const arr = effectiveArrangement ?? [{ patternId: doc.patternId, startRow: 0 }]
        const live = liveOptions()
        const fullData = buildPlaybackData(doc, arr, live.ensureSlotInstId)
        const { loop } = useTransportStore.getState()
        const playbackData = (loop && slicePlaybackData(fullData, loop.start, loop.end)) || fullData

        const currentKey = structuralKey()
        const needRecompile = currentKey !== lastStructuralKeyRef.current
        if (needRecompile) {
          console.log('[useEngine] structural change — recompiling')
          lastStructuralKeyRef.current = currentKey

          host.paramRefs.clear()

          const tables = wavetableTables(mips.keys())
          const tablesRev = mips.revision()
          const stereo = compileGraph(doc, {
            rowHz: rowHz(bpm, linesPerBeat),
            playing: playing ? 1 : 0,
            startRow,
            playEpoch,
            vfsLoadedHashes: loadedHashes(),
            l1Sums: auditionL1Sums(),
            decodedSizes: decodedSizesRef.current,
            wavetables: tables,
            midiCcValues: useMidiStore.getState().ccValues,
            paramRefs: host.paramRefs,
            ccBindings: host.ccBindings,
            arrangement: effectiveArrangement,
            txSeq: txSeqNodeRef.current as never,
            liveVoiceInstIds: live.liveVoiceInstIds,
            ensureSlotInstId: live.ensureSlotInstId,
          })
          renderSettleRef.current = host.render(stereo)
          renderSettleRef.current.then(markAudioReady)
          renderSettleRef.current.then(() => { renderedMipsRev = tablesRev })
          mips.want(tables.used.values())
          applyMuteRefs()
        }

        // Every pass overwrites this: a deferred play-start (below) must
        // upload the latest data, not the data captured by its own pass.
        latestPlaybackRef.current = playbackData

        // Upload + drive the node, once the (possibly in-flight) render lands.
        const transport = useTransportStore.getState()
        const settle = renderSettleRef.current
        if (transport.playing) {
          if (transport.playEpoch !== lastEpochRef.current) {
            console.log('[useEngine] new play session playEpoch=', transport.playEpoch)
            lastEpochRef.current = transport.playEpoch
            const epoch = transport.playEpoch
            ;(settle ?? Promise.resolve()).then(() => startWhenOutputSettled(epoch))
          } else {
            const epoch = transport.playEpoch
            ;(settle ?? Promise.resolve()).then(() => void sendTxSeq(playbackData, epoch, false))
          }
        } else {
          lastEpochRef.current = 0
        }
      }

      const pending = vfsSyncRef.current
      if (pending) {
        pending.then(() => doRecompile())
      } else {
        doRecompile()
      }
    }

    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(render)
    }

    // ── docStore subscription ─────────────────────────────────────────
    const unsubDoc = useDocStore.subscribe((state, prev) => {
      const tempo = state.doc.tempo
      if (tempo !== prev.doc.tempo) {
        // Keep tempo-synced delay/echo times and the row clock live without a recompile.
        const hz = rowHz(tempo.bpm, tempo.linesPerBeat)
        host.paramRefs.setValue('transport:rowHz', hz)
        if (useTransportStore.getState().playing) host.setTxSeqProps({ rowsPerSec: hz })
      }
      if (state.silentBatch) return
      if (state.doc === prev.doc) return
      if (host.skipNextRecompile) { host.skipNextRecompile = false; return }
      schedule()
    })

    // ── transport subscription ────────────────────────────────────────
    const unsubTransport = useTransportStore.subscribe((state, prev) => {
      if (state === prev) return

      if (state.playing && !prev.playing) {
        schedule()
        return
      }

      if (!state.playing && prev.playing) {
        host.paramRefs.setValue('transport:playing', 0)
        host.setTxSeqProps({ cmd: { type: 'stop', sessionId: prev.playEpoch } })
        lastEpochRef.current = 0
        useAudioStore.getState().setPlaybackStarted(false)
        return
      }
    })

    // ── mute/solo + live routing subscription ──────────────────────────
    const unsubApp = useAppStore.subscribe((state, prev) => {
      if (state.freePlay !== prev.freePlay || state.selectedInstrumentId !== prev.selectedInstrumentId ||
          state.playMode !== prev.playMode || playedSectionChanged(state.currentStep, prev.currentStep)) {
        schedule()
      }
      // Loop rows are arrangement-global; another mode means another arrangement.
      if (state.playMode !== prev.playMode) useTransportStore.getState().setLoop(null)
      if (state.mutedTrackNumbers === prev.mutedTrackNumbers &&
          state.soloedTrackNumbers === prev.soloedTrackNumbers) return
      applyMuteRefs()
    })

    /** Section mode plays the current step's section; a step move within it changes nothing. */
    function playedSectionChanged(next: StepRef | null, prev: StepRef | null): boolean {
      if (next === prev || useAppStore.getState().playMode !== 'section') return false
      const { doc } = useDocStore.getState()
      return resolveStep(doc, next)?.sectionId !== resolveStep(doc, prev)?.sectionId
    }

    host.onReady = () => {
      const core = host.core
      if (core) {
        // One stable txSeq ref for the host's lifetime — its identity (and
        // row clock) survives recompiles.
        const [txSeqNode, setTxSeq] = core.createRef('txseq', {
          key: 'txseq',
          emitEvery: 4,
          name: 'txseq',
        }, [])
        txSeqNodeRef.current = txSeqNode
        setTxSeqRef.current = setTxSeq as (props: Record<string, unknown>) => Promise<unknown>
        host.txSeqSetter = setTxSeqRef.current

        // Row feedback: the native node reports the row it just rendered.
        ;(core as unknown as {
          on: (type: string, fn: (event: { row?: number; sessionId?: number }) => void) => void
        }).on('txseq', (e) => {
          const t = useTransportStore.getState()
          // playing check: a late in-flight event must not repaint the row
          // after stop() has reset it.
          if (t.playing && e.sessionId === t.playEpoch && typeof e.row === 'number') {
            t.setCurrentRow(e.row + rowOffsetRef.current)
          }
        })
      }
      schedule()
    }

    return () => {
      host.onReady = null
      host.onVoicePoolCreated = null
      if (frame) cancelAnimationFrame(frame)
      unsubDoc()
      unsubTransport()
      unsubApp()
      audition.dispose()
    }
  }, [host])

  return host
}
