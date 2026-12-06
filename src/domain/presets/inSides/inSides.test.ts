import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import OfflineRenderer from '@elemaudio/offline-renderer'
import { createNode } from '@elemaudio/core'
import { buildInSides, IN_SIDES_SONGS } from '.'
import { INST } from './instruments'
import { n, rng } from './notation'
import { cueOf, ROLES, T, TRACKS } from './set'
import { cueNamed } from '../../gameMusic'
import { deserializeSong, makeSongFile, serializeSong } from '../../../persist/serialize'
import { GameConductor, type ConductedPlayer } from '../../../headless/GameConductor'
import { compileGraph } from '../../../engine/compile'
import { buildPlaybackData } from '../../../player/playbackData'
import { buildTxSeqData } from '../../../player/txSeqData'
import type { CueStep } from '../../../player/cues'
import type { Doc } from '../../types'

let doc: Doc
beforeAll(() => { doc = buildInSides() })

const sectionNamed = (name: string) => Object.values(doc.entities.sections).find((s) => s.name === name)
const instName = (trackId: string) => doc.entities.instruments[doc.entities.tracks[trackId].instrumentId].name

describe('In Sides — the score contract', () => {
  it('plays at 124 BPM, 4 rows a beat', () => {
    expect(doc.tempo).toEqual({ bpm: 124, linesPerBeat: 4 })
  })

  it('gives every pattern the 13 track roles, the stingers on an empty track 13', () => {
    const roles: Record<number, string[]> = {
      [T.kick]: [INST.kick], [T.snare]: [INST.snare], [T.hats]: [INST.hats], [T.perc]: [INST.perc],
      [T.bass]: [INST.warmBass, INST.acidBass, INST.deepBass],
      [T.chord1]: [INST.pad], [T.chord2]: [INST.pad], [T.chord3]: [INST.pad], [T.chord4]: [INST.pad],
      [T.arp]: [INST.pluck, INST.harpsi], [T.lead]: [INST.lead], [T.tension]: [INST.tension], [T.stinger]: [INST.stinger],
    }
    for (const p of Object.values(doc.entities.patterns)) {
      expect(p.trackIds, p.name).toHaveLength(TRACKS)
      p.trackIds.forEach((tid, i) => expect(roles[i + 1], `${p.name} track ${i + 1}`).toContain(instName(tid)))
      expect(doc.entities.tracks[p.trackIds[T.stinger - 1]].cells.every((c) => c.note === null)).toBe(true)
    }
  })

  it('has the cues Zwap names, and every song its sections', () => {
    for (const cue of ['menu', 'intro', 'danger', 'lastMove', 'gameover', 'fill-cascade', 'fill-soft', 'fill-down', 'to-stage2', 'blast']) {
      expect(cueNamed(doc, cue), cue).toBeDefined()
    }
    for (const song of IN_SIDES_SONGS) for (const role of ROLES) expect(sectionNamed(cueOf(song, role)), cueOf(song, role)).toBeDefined()
  })

  it('loads as the app loads it, its game settings whole', () => {
    const file = deserializeSong(serializeSong(makeSongFile(doc, { name: 'x', createdAt: '', modifiedAt: '' })))
    expect(file.doc.game).toEqual(doc.game)
  })

  it('chains the songs: each chorus may hand over to the next song, which starts at its arrival', () => {
    const sections = doc.game!.song.sections
    IN_SIDES_SONGS.forEach((song, i) => {
      const next = IN_SIDES_SONGS[(i + 1) % IN_SIDES_SONGS.length]
      const chorus = sections.find((s) => s.cue === cueOf(song, 'chorus'))!
      expect(chorus.next).toContain(cueOf(next, 'arrive'))
      // Every way out of a song leads to the next one's arrival, never into another song's middle.
      for (const s of sections.filter((x) => x.cue.startsWith(`${song.id} `))) {
        for (const to of s.next ?? []) expect(to.startsWith(`${song.id} `) || to === cueOf(next, 'arrive')).toBe(true)
      }
      // Each song heads for its own chorus near a level's end.
      for (const role of ['calm', 'stage1', 'interlude', 'break'] as const) {
        expect(sections.find((s) => s.cue === cueOf(song, role))!.peak).toBe(cueOf(song, 'fill-in'))
      }
    })
  })
})

describe('In Sides — what the songs play', () => {
  // Pitch classes per song (A = 9): its mode plus the chromatic colours it is written with.
  const pcs = (names: string) => new Set(names.split(' ').map((x) => n(`${x}4`) % 12))
  const KEYS: Record<string, Set<number>> = {
    sunhead: pcs('A B C D E F# G'),
    cabinet: pcs('A B C D D# E F F# G G#'),
    octane: pcs('A Bb B C D E F G G#'),
    deepwater: pcs('A Bb B C D E F G G#'),
  }

  it('keeps each song in its key (the drums aside)', () => {
    for (const song of IN_SIDES_SONGS) {
      for (const role of ROLES) {
        for (const pid of sectionNamed(cueOf(song, role))!.patternIds) {
          const p = doc.entities.patterns[pid]
          p.trackIds.slice(T.perc - 1).forEach((tid, i) => {
            for (const c of doc.entities.tracks[tid].cells) {
              if (c.note !== null) expect(KEYS[song.id].has(c.note % 12), `${p.name} track ${i + T.perc}: ${c.note}`).toBe(true)
            }
          })
        }
      }
    }
  })

  it('fills every pattern: drums, bass and harmony where a section calls for them', () => {
    const hasNotes = (pid: string, track: number) => doc.entities.tracks[doc.entities.patterns[pid].trackIds[track - 1]].cells.some((c) => c.note !== null)
    for (const song of IN_SIDES_SONGS) {
      for (const pid of sectionNamed(cueOf(song, 'chorus'))!.patternIds) {
        for (const track of [T.kick, T.snare, T.hats, T.bass, T.chord1, T.arp, T.lead]) expect(hasNotes(pid, track), `${song.id} chorus track ${track}`).toBe(true)
      }
      for (const pid of sectionNamed(cueOf(song, 'stage1'))!.patternIds) expect(hasNotes(pid, T.bass)).toBe(true)
    }
  })

  it('renders each chorus at the score\'s loudness, without clipping', async () => {
    for (const song of IN_SIDES_SONGS) {
      const pid = sectionNamed(cueOf(song, 'chorus'))!.patternIds[0]
      const { rms, peak } = await render(doc, [pid])
      expect(rms, song.id).toBeGreaterThan(-23)
      expect(rms, song.id).toBeLessThan(-15)
      expect(peak, song.id).toBeLessThan(-0.5)
    }
  }, 60000)
})

/** Plays patterns once through the full graph (the txSeq sequencer and the mixer): loudness in dB */
async function render(d: Doc, patternIds: string[]): Promise<{ rms: number; peak: number }> {
  const SR = 44100
  const BLOCK = 512
  let row = 0
  const items = patternIds.map((patternId) => {
    const item = { patternId, startRow: row }
    row += d.entities.patterns[patternId].length
    return item
  })
  const rowsPerSec = (d.tempo.bpm / 60) * d.tempo.linesPerBeat
  const data = buildPlaybackData(d, items)
  const core = new OfflineRenderer()
  await core.initialize({ numInputChannels: 0, numOutputChannels: 2, sampleRate: SR, blockSize: BLOCK, virtualFileSystem: { seq: buildTxSeqData(data) } })
  const txSeq = createNode('txseq', { key: 'txseq', cmd: { type: 'play', sessionId: 1, rowsPerSec, startRow: 0, totalRows: data.totalRows, dataPath: 'seq' }, dataPath: 'seq' }, [])
  const stereo = compileGraph(d, { rowHz: rowsPerSec, playing: 1, startRow: 0, playEpoch: 1, txSeq: txSeq as never, liveVoiceInstIds: [], ensureSlotInstId: null })
  await core.render(stereo.left, stereo.right)
  const blocks = Math.floor(((data.totalRows / rowsPerSec) * SR) / BLOCK)
  const bl = new Float32Array(BLOCK)
  const br = new Float32Array(BLOCK)
  let sum = 0
  let peak = 0
  for (let b = 0; b < blocks; b++) {
    core.process([], [bl, br])
    for (let i = 0; i < BLOCK; i++) {
      sum += bl[i] * bl[i] + br[i] * br[i]
      peak = Math.max(peak, Math.abs(bl[i]), Math.abs(br[i]))
    }
  }
  return { rms: 10 * Math.log10(sum / (2 * blocks * BLOCK)), peak: 20 * Math.log10(peak) }
}

/** A player that sounds what it's asked for one step per bar */
class SimPlayer implements ConductedPlayer {
  private rows = new Set<(e: { cue: string; row: number }) => void>()
  private cues = new Set<(cue: string) => void>()
  private pending: CueStep[] = []
  queue(steps: CueStep[]) { this.pending = [...steps]; return Promise.resolve() }
  stop() { this.pending = [] }
  setMutedTracks() {}
  setTrackLevel() {}
  trackLevel() { return 1 }
  playNote() {}
  position() { return { cue: 'x', row: 0, rowsPerSecond: 8, beat: 0, beatPhase: 0, beatInBar: 0, bar: 0, barPhase: 0 } }
  timeUntil() { return 0.5 }
  onRow(l: (e: { cue: string; row: number }) => void) { this.rows.add(l); return () => this.rows.delete(l) }
  onCue(l: (cue: string) => void) { this.cues.add(l); return () => this.cues.delete(l) }
  bar() {
    for (const row of [12, 13]) this.rows.forEach((l) => l({ cue: 'x', row }))
    const step = this.pending.shift()
    if (step) this.cues.forEach((l) => l(step.cue as string))
  }
}

describe('In Sides — conducted by a game', () => {
  afterEach(() => vi.useRealTimers())

  it('travels through all four songs in order over a long session, each reaching its chorus', () => {
    vi.useFakeTimers()
    const player = new SimPlayer()
    const random = rng(7)
    const conductor = new GameConductor(player, doc.game!, { random })
    conductor.setMood('menu')
    conductor.setMood('play')
    const heard: string[] = []
    const songOf = (section: string) => section.split(' ')[0]
    // Sixteen levels of play: progress builds, cascades now and then, a level-up at the end.
    for (let level = 1; level <= 16; level++) {
      const bars = 40 + Math.floor(random() * 24)
      for (let b = 0; b < bars; b++) {
        conductor.setProgress(level, b / bars)
        if (random() < 0.3) conductor.reaction(1 + Math.floor(random() * 4))
        player.bar()
        vi.advanceTimersByTime(1935) // a bar at 124 BPM
        heard.push(conductor.snapshot().section)
      }
      conductor.levelUp(level + 1)
    }
    conductor.dispose()

    const ids = IN_SIDES_SONGS.map((s) => s.id)
    for (const id of ids) expect(heard, `${id} chorus`).toContain(cueOf(id, 'chorus'))
    // Song changes only ever go to the next song in the set.
    const order = heard.map(songOf).filter((s, i, all) => i === 0 || s !== all[i - 1])
    order.slice(1).forEach((s, i) => expect(ids.indexOf(s), `${order[i]} → ${s}`).toBe((ids.indexOf(order[i]) + 1) % ids.length))
    expect(order.length).toBeGreaterThanOrEqual(5)
  })
})
