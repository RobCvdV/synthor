/**
 * Renders a song's sections offline, in order (each section's patterns once):
 * a WAV (and an MP3 when ffmpeg is around), loudness per section, and how long
 * the render took against real time — a rough CPU cost for the whole graph.
 *   node scripts/run-ts.mjs scripts/render-song.ts <song.synthor> <out base> <section>[,<section>…]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import OfflineRenderer from '@elemaudio/offline-renderer'
import { createNode } from '@elemaudio/core'
import { compileGraph } from '../src/engine/compile'
import { buildPlaybackData } from '../src/player/playbackData'
import { buildTxSeqData } from '../src/player/txSeqData'
import { encodeWav } from '../src/audio/wav'
import { unpackSongBundle } from '../src/persist/songBundle'
import type { Doc } from '../src/domain/types'

const SR = 44100
const BLOCK = 512

export async function main(args: string[]) {
  const [file, base, sections] = args
  const { file: song } = unpackSongBundle(readFileSync(file))
  if (args.includes('--stems')) await stems(song.doc, sections.split(','))
  else await renderSections(song.doc, sections.split(','), base)
}

/** The loudness of each track # alone in `sectionNames` (the others emptied): the mix balance by role */
export async function stems(doc: Doc, sectionNames: string[]) {
  const levels: string[] = []
  for (let t = 1; t <= 13; t++) {
    const solo: Doc = structuredClone(doc)
    for (const p of Object.values(solo.entities.patterns)) {
      p.trackIds.forEach((tid, i) => {
        if (i + 1 !== t) solo.entities.tracks[tid].cells = solo.entities.tracks[tid].cells.map((c) => ({ ...c, note: null, hold: false }))
      })
    }
    const { rms } = await renderSections(solo, sectionNames, null)
    levels.push(`${t}:${rms.toFixed(1)}`)
  }
  console.log(`stems ${sectionNames.join(',')}  ${levels.join('  ')}`)
}

/** Plays `sectionNames` in order (each section's patterns once) and writes the audio */
export async function renderSections(doc: Doc, sectionNames: string[], base: string | null): Promise<{ rms: number; cpu: number }> {
  const items: { patternId: string; startRow: number }[] = []
  const marks: { name: string; row: number }[] = []
  let row = 0
  for (const name of sectionNames) {
    const sec = Object.values(doc.entities.sections).find((s) => s.name === name)
    if (!sec) throw new Error(`no section ${name}`)
    marks.push({ name, row })
    for (const pid of sec.patternIds) {
      items.push({ patternId: pid, startRow: row })
      row += doc.entities.patterns[pid].length
    }
  }
  const rowsPerSec = (doc.tempo.bpm / 60) * doc.tempo.linesPerBeat
  const data = buildPlaybackData(doc, items)
  const core = new OfflineRenderer()
  await core.initialize({ numInputChannels: 0, numOutputChannels: 2, sampleRate: SR, blockSize: BLOCK, virtualFileSystem: { seq: buildTxSeqData(data) } })
  const txSeq = createNode('txseq', {
    key: 'txseq',
    cmd: { type: 'play', sessionId: 1, rowsPerSec, startRow: 0, totalRows: data.totalRows, dataPath: 'seq' },
    dataPath: 'seq',
  }, [])
  const stereo = compileGraph(doc, { rowHz: rowsPerSec, playing: 1, startRow: 0, playEpoch: 1, txSeq: txSeq as never, liveVoiceInstIds: [], ensureSlotInstId: null })
  await core.render(stereo.left, stereo.right)

  const seconds = data.totalRows / rowsPerSec + 2
  const blocks = Math.ceil((seconds * SR) / BLOCK)
  const L = new Float32Array(blocks * BLOCK)
  const R = new Float32Array(blocks * BLOCK)
  const bl = new Float32Array(BLOCK)
  const br = new Float32Array(BLOCK)
  const t0 = performance.now()
  for (let b = 0; b < blocks; b++) {
    core.process([], [bl, br])
    L.set(bl, b * BLOCK)
    R.set(br, b * BLOCK)
  }
  const cpu = (performance.now() - t0) / 1000
  const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity)
  if (base === null) {
    let sum = 0
    for (let s = 0; s < L.length; s++) sum += L[s] * L[s] + R[s] * R[s]
    return { rms: db(Math.sqrt(sum / (2 * L.length))), cpu: cpu / seconds }
  }
  writeFileSync(`${base}.wav`, Buffer.from(encodeWav([L, R], SR)))
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${base}.wav`, '-codec:a', 'libmp3lame', '-qscale:a', '4', `${base}.mp3`])
  } catch { /* no ffmpeg: the WAV will do */ }

  console.log(`\n${base}: ${seconds.toFixed(0)} s rendered in ${cpu.toFixed(1)} s (${((cpu / seconds) * 100).toFixed(0)}% of real time)`)
  for (let i = 0; i < marks.length; i++) {
    const a = Math.floor((marks[i].row / rowsPerSec) * SR)
    const b = Math.floor(((marks[i + 1]?.row ?? data.totalRows) / rowsPerSec) * SR)
    let sum = 0
    let peak = 0
    for (let s = a; s < b; s++) {
      sum += L[s] * L[s] + R[s] * R[s]
      peak = Math.max(peak, Math.abs(L[s]), Math.abs(R[s]))
    }
    console.log(`  ${marks[i].name.padEnd(22)} rms ${db(Math.sqrt(sum / (2 * (b - a)))).toFixed(1).padStart(6)} dB   peak ${db(peak).toFixed(1).padStart(6)} dB`)
  }
  let all = 0
  for (let s = 0; s < L.length; s++) all += L[s] * L[s] + R[s] * R[s]
  return { rms: db(Math.sqrt(all / (2 * L.length))), cpu: cpu / seconds }
}
