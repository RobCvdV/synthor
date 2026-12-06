/**
 * "In Sides" — four game songs in one project, after the moods of Orbital's
 * album of that name (no melodies taken: feel, rhythm and atmosphere). They
 * share Zwap's score contract (124 BPM, 4 rows per beat, A as home, the 13
 * track roles, the Stinger instrument on track 13, the mood and fill cue names)
 * so a game conducts them like its own score, and the game settings chain
 * them: each song's chorus may hand over to the next song's arrival.
 */
import { createMasterChannel, createMixChannel, makeId, newSection } from '../../factory'
import type { DjRules, GameMusic, GameSection } from '../../gameMusic'
import type { ChannelEffect, Doc, EffectLaneDef, Instrument, MixChannel, Pattern, Section, Track } from '../../types'
import { defaultParams } from '../../moduleDefs'
import { INST, INSTRUMENTS, type Bus, type InstKey } from './instruments'
import { toCells, type Part } from './notation'

export const TEMPO = { bpm: 124, linesPerBeat: 4 }
export const TRACKS = 13

/** Track numbers (1-based), the contract's roles */
export const T = { kick: 1, snare: 2, hats: 3, perc: 4, bass: 5, chord1: 6, chord2: 7, chord3: 8, chord4: 9, arp: 10, lead: 11, tension: 12, stinger: 13 } as const

/** A pattern: parts by track number; `lanes` adds effect-lane values per row (a track's named inlet) */
export interface PatternSpec {
  name: string
  length: number
  parts: Partial<Record<number, Part>>
  lanes?: Partial<Record<number, { type: string; values: (number | null)[] }>>
}

/** The parts of a song the game moves between */
export type Role = 'arrive' | 'calm' | 'stage1' | 'interlude' | 'fill-in' | 'chorus' | 'break'
export const ROLES: Role[] = ['arrive', 'calm', 'stage1', 'interlude', 'fill-in', 'chorus', 'break']

export interface SongSpec {
  /** Prefix of its section names: `<id> calm` */
  id: string
  title: string
  /** What the album track lends it, for the docs */
  after: string
  /** The song's own instruments on the bass and arp tracks */
  insts: { bass: InstKey; arp: InstKey }
  sections: Record<Role, PatternSpec[]>
  /** Energy per role, when it differs from the set's */
  energy?: Partial<Record<Role, number>>
}

/** Cues shared by every song: moods and fills (patterns of their own) */
export interface SharedSpec {
  /** Moods and other arranged sections: name → patterns */
  sections: Record<string, PatternSpec[]>
  /** Fills and hits, played as patterns */
  patterns: PatternSpec[]
  /** The instruments on the bass and arp tracks in the shared cues */
  insts: { bass: InstKey; arp: InstKey }
}

const DEFAULT_ENERGY: Record<Role, number> = { arrive: 1.5, calm: 1.8, stage1: 2.8, interlude: 2.5, 'fill-in': 3, chorus: 5, break: 1.3 }
const BARS: Record<Role, number> = { arrive: 4, calm: 8, stage1: 16, interlude: 8, 'fill-in': 4, chorus: 8, break: 4 }
const TOYS: Partial<Record<Role, string[]>> = {
  arrive: ['chords', 'tension'],
  calm: ['drums', 'hats', 'chords'],
  stage1: ['drums', 'hats', 'perc', 'arp'],
  interlude: ['drums', 'hats', 'perc', 'chords', 'arp', 'lead'],
  chorus: ['drums', 'hats', 'perc', 'chords', 'arp', 'lead'],
  break: ['chords', 'arp', 'tension'],
}

/** The cue of a song's section */
export const cueOf = (song: SongSpec | string, role: Role) => `${typeof song === 'string' ? song : song.id} ${role}`

/**
 * A song's grammar: it wanders between its own sections; its way into the peak
 * is its own fill-in; after the chorus (or a break) it may hand over to the
 * next song's arrival, about as likely as staying.
 */
export function songSections(song: SongSpec, next: SongSpec): GameSection[] {
  const c = (r: Role) => cueOf(song, r)
  const grammar: Record<Role, string[]> = {
    arrive: [c('calm')],
    calm: [c('stage1'), c('interlude'), c('break'), c('fill-in')],
    stage1: [c('fill-in'), c('interlude'), c('calm'), c('break')],
    interlude: [c('stage1'), c('fill-in'), c('calm'), c('break')],
    'fill-in': [c('chorus')],
    chorus: [c('break'), c('calm'), cueOf(next, 'arrive')],
    break: [c('calm'), c('stage1'), c('interlude'), c('fill-in'), cueOf(next, 'arrive')],
  }
  return ROLES.map((role) => {
    const s: GameSection = { cue: c(role), energy: song.energy?.[role] ?? DEFAULT_ENERGY[role], bars: BARS[role], next: grammar[role] }
    if (TOYS[role]) s.toys = TOYS[role]
    if (role === 'arrive' || role === 'fill-in') s.transition = true
    if (role !== 'fill-in' && role !== 'chorus' && role !== 'arrive') s.peak = c('fill-in')
    return s
  })
}

export const DJ: DjRules = {
  groups: { drums: [T.kick, T.snare], hats: [T.hats], perc: [T.perc], chords: [T.chord1, T.chord2, T.chord3, T.chord4], arp: [T.arp], lead: [T.lead], tension: [T.tension] },
  phraseBars: 4,
  fadeBars: 2,
  // Shorter visits than Zwap's score (4–8×): with four songs to tell, each wanders through more of its sections in a level.
  stays: [2, 3, 3, 4],
}

/** The game settings: Zwap's moods, fills, drops and stingers, the songs chained */
export function gameMusic(songs: SongSpec[]): GameMusic {
  const sections = songs.flatMap((song, i) => songSections(song, songs[(i + 1) % songs.length]))
  return {
    bar: 16,
    intro: 'intro',
    song: { start: cueOf(songs[0], 'calm'), sections, peak: { cue: cueOf(songs[0], 'fill-in'), from: 0.85 } },
    dj: DJ,
    moods: {
      menu: { cue: 'menu' },
      danger: { cue: 'danger', returns: true },
      lastMove: { cue: 'lastMove', returns: true },
      blast: { cue: 'gameover', hit: 'blast' },
      gameOver: { cue: 'gameover' },
    },
    fill: { cue: 'fill-cascade', minCascade: 3, minBarsApart: 8, minEnergy: 2 },
    levelUp: { cue: 'to-stage2' },
    fills: [
      { cue: 'fill-cascade', goes: 'level', minEnergy: 2 },
      { cue: 'fill-soft', goes: 'level', maxEnergy: 2 },
      { cue: 'to-stage2', goes: 'up' },
      { cue: 'fill-down', goes: 'down' },
    ],
    drops: { penalty: [T.kick, T.snare, T.hats, T.perc], dangerMove: [T.kick, T.snare, T.bass] },
    stops: { tracks: [T.kick, T.snare], everyBars: 4, chance: 0.2, minEnergy: 2 },
    // A minor pentatonic: in key in every song (all four are at home on A).
    stingers: {
      cascade: { instrument: INST.stinger, notes: [69, 72, 74, 76, 79, 81, 84, 86, 88], at: 'row', rows: 2 },
      keys: { instrument: INST.stinger, notes: [81, 84, 86, 88, 91, 93, 96], at: 'row', rows: 2 },
      levelUp: { instrument: INST.stinger, notes: [69, 72, 76, 81, 84], at: 'beat', rows: 2 },
      unlock: { instrument: INST.stinger, notes: [76, 81], at: 'row', rows: 2 },
      achievement: { instrument: INST.stinger, notes: [69, 72, 76, 81], at: 'beat', rows: 2 },
    },
  }
}

const BUSES: Record<Exclude<Bus, 'master'>, { name: string; volume: number; effects: [string, Record<string, number>][] }> = {
  drums: { name: 'Drums', volume: 1.6, effects: [] },
  pads: { name: 'Pads', volume: 1, effects: [['reverb', { roomSize: 0.85, feedback: 0.55, damping: 0.45, stereoWidth: 0.8, mix: 0.38 }]] },
  space: { name: 'Space', volume: 1, effects: [['echoS', { time: 3, feedback: 0.42, mix: 0.26, pingpong: 0.7 }], ['reverb', { roomSize: 0.7, feedback: 0.5, damping: 0.5, stereoWidth: 0.7, mix: 0.28 }]] },
}

const effect = (type: string, params: Record<string, number>): ChannelEffect =>
  ({ id: makeId('chef'), type: type as ChannelEffect['type'], params: { ...defaultParams(type as ChannelEffect['type']), ...params } })

/** The whole project: every song's patterns and sections, the shared cues, the mixer and the game settings */
export function buildSet(songs: SongSpec[], shared: SharedSpec): Doc {
  const master: MixChannel = { ...createMasterChannel(), volume: 1, effects: [effect('comp', { mode: 1, threshold: -14, ratio: 3, attack: 8, release: 150, knee: 6 })] }
  const channels: Record<string, MixChannel> = { [master.id]: master }
  const busId: Record<Bus, string> = { master: master.id, drums: '', pads: '', space: '' }
  for (const [bus, def] of Object.entries(BUSES) as [Exclude<Bus, 'master'>, (typeof BUSES)['drums']][]) {
    const ch = { ...createMixChannel(def.name), volume: def.volume, effects: def.effects.map(([t, p]) => effect(t, p)) }
    channels[ch.id] = ch
    busId[bus] = ch.id
  }

  const instruments: Record<string, Instrument> = {}
  const instId = {} as Record<InstKey, string>
  for (const [key, def] of Object.entries(INSTRUMENTS) as [InstKey, (typeof INSTRUMENTS)[InstKey]][]) {
    const inst = { ...def.build(), id: `inst_in_sides_${key}`, channelId: busId[def.bus], pan: def.pan ?? 0 }
    instruments[inst.id] = inst
    instId[key] = inst.id
  }

  const tracks: Record<string, Track> = {}
  const patterns: Record<string, Pattern> = {}
  const roleInst = (insts: { bass: InstKey; arp: InstKey }): InstKey[] =>
    ['kick', 'snare', 'hats', 'perc', insts.bass, 'pad', 'pad', 'pad', 'pad', insts.arp, 'lead', 'tension', 'stinger']
  const addPattern = (spec: PatternSpec, insts: { bass: InstKey; arp: InstKey }): string => {
    const byTrack = roleInst(insts)
    const trackIds: string[] = []
    for (let t = 1; t <= TRACKS; t++) {
      const lane = spec.lanes?.[t]
      const lanes: EffectLaneDef[] = lane ? [{ id: makeId('lane'), type: lane.type }] : []
      const cells = toCells(spec.parts[t] ?? [], spec.length)
      if (lane) cells.forEach((cell, r) => { if (lane.values[r] !== null && lane.values[r] !== undefined) cell.effectLanes[lanes[0].id] = lane.values[r] })
      const track: Track = { id: makeId('trk'), instrumentId: instId[byTrack[t - 1]], cells, effectLanes: lanes }
      tracks[track.id] = track
      trackIds.push(track.id)
    }
    const id = makeId('pat')
    patterns[id] = { id, name: spec.name, length: spec.length, trackIds }
    return id
  }

  const sections: Record<string, Section> = {}
  const sectionIds: string[] = []
  const addSection = (name: string, specs: PatternSpec[], insts: { bass: InstKey; arp: InstKey }) => {
    const sec = newSection(name)
    sec.patternIds = specs.map((p) => addPattern(p, insts))
    sections[sec.id] = sec
    sectionIds.push(sec.id)
  }

  // The arrangement reads as a set list: the menu and intro, each song in order, then the game's moods.
  const { menu, intro, ...moods } = shared.sections
  addSection('menu', menu, shared.insts)
  addSection('intro', intro, shared.insts)
  for (const song of songs) for (const role of ROLES) addSection(cueOf(song, role), song.sections[role], song.insts)
  for (const [name, specs] of Object.entries(moods)) addSection(name, specs, shared.insts)
  for (const p of shared.patterns) addPattern(p, shared.insts)

  return {
    entities: {
      instruments,
      tracks,
      patterns,
      sections,
      samples: {},
      mixChannels: channels,
      mixerInstrumentOrder: Object.values(instId),
    },
    tempo: { ...TEMPO },
    patternId: sections[sectionIds[2]].patternIds[0],
    sectionIds,
    game: gameMusic(songs),
  }
}
