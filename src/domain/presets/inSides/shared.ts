/**
 * Cues every song shares: the game's moods (menu, intro, danger, the last move,
 * the blast and game over) and the fills. They stay on A with little harmony,
 * so they fit whichever song is playing when the game calls them.
 */
import { arp, bassline, chordVoices, dyn, grid, line, merge, n, ns, riser, roll as rollOn, shift, type Part } from './notation'
import { T, type PatternSpec, type SharedSpec } from './set'

const P = 64
const KICK = n('C2')
const SNARE = n('C4')
const HAT = n('C4')

const roll = (length: number, from = 0.35, to = 1, offset = 0): Part => rollOn(SNARE, length, from, to, offset)

const menuChords = [ns('A3 C4 E4 B4'), ns('A3 C4 F4 E4'), ns('G3 C4 E4 B4'), ns('G3 B3 D4 E4')]

function menu(variant: 0 | 1): PatternSpec {
  const chords = variant === 0 ? menuChords.slice(0, 2) : menuChords.slice(2)
  const voices = chordVoices(chords, 32, P, { vol: 0.42 })
  return {
    name: `menu ${'AB'[variant]}`,
    length: P,
    parts: {
      [T.bass]: bassline(variant === 0 ? [n('A2'), n('A2'), n('F2'), n('F2')] : [n('C3'), n('C3'), n('G2'), n('G2')], 'R = = = = = = = = = = = - - - -', P, { vol: 0.45 }),
      [T.chord1]: voices[0], [T.chord2]: voices[1], [T.chord3]: voices[2], [T.chord4]: voices[3],
      [T.arp]: arp(chords.map((c) => c.map((x) => x + 12)), 32, P, { order: [0, 2, 3, 1, -1, 2, 4, -1], stepRows: 2, accents: [0.7, 0.45, 0.55], vol: 0.55 }),
      [T.tension]: variant === 1 ? [{ row: 0, note: n('E5'), len: 64, vol: 0.25 }] : [],
    },
  }
}

const intro: PatternSpec = {
  name: 'intro',
  length: 32,
  parts: {
    [T.kick]: dyn(grid('X---X---X---X---', KICK, 32), 0.6, 1, 32),
    [T.hats]: grid('-'.repeat(24) + 'g-o-g-x-', HAT, 32),
    [T.snare]: shift(roll(8, 0.3, 0.8), 24),
    [T.bass]: shift(bassline([n('A2')], "R - R' - O' - R - R - R' - O - 5'", 16), 16),
    [T.tension]: riser(ns('A3 C4 D4 E4 G4 A4 C5 D5'), 4, 0.2, 0.6),
  },
}

function danger(variant: 0 | 1): PatternSpec {
  // Phrygian dark: A minor against B flat; a heartbeat kick and a ticking clock.
  const chords = variant === 0 ? [ns('A3 C4 E4 A4'), ns('A3 C4 E4 A4')] : [ns('Bb3 D4 F4 A4'), ns('A3 C4 E4 G4')]
  const voices = chordVoices(chords, 32, P, { vol: 0.4 })
  return {
    name: `danger ${'AB'[variant]}`,
    length: P,
    parts: {
      [T.kick]: grid('X--x------------', KICK, P, 0.9),
      [T.hats]: grid('o-g-x-g-o-g-x-g-', HAT, P),
      [T.perc]: grid('------x-------x-', n('E6'), P, 0.6),
      [T.bass]: bassline(variant === 0 ? [n('A2')] : [n('Bb2'), n('Bb2'), n('A2'), n('A2')], "R! - R' - R - R' - R! - R' - O - R' -", P, { rowsPerRoot: 16, vol: 0.85 }),
      [T.chord1]: voices[0], [T.chord2]: voices[1], [T.chord3]: voices[2], [T.chord4]: voices[3],
      [T.tension]: [{ row: 0, note: variant === 0 ? n('E5') : n('F5'), len: 32, vol: 0.5 }, { row: 32, note: n('E5'), len: 32, vol: 0.55 }],
    },
  }
}

const lastMove: PatternSpec = {
  // A build-up on E: the bass pedal speeds up, the snare rolls, everything rises.
  name: 'last-move',
  length: 32,
  parts: {
    [T.kick]: grid('X---X---X---X---', KICK, 32),
    [T.snare]: roll(32, 0.25, 1),
    [T.hats]: grid('x-g-x-g-xgxgxgxg', HAT, 32),
    [T.bass]: dyn(bassline([n('E2')], 'R - R - R - R - R R R R R R R R', 32), 0.6, 1, 32),
    [T.chord1]: [{ row: 0, note: n('E3'), len: 32, vol: 0.45 }],
    [T.chord2]: [{ row: 0, note: n('B3'), len: 32, vol: 0.45 }],
    [T.chord3]: [{ row: 0, note: n('E4'), len: 32, vol: 0.4 }],
    [T.tension]: riser(ns('E4 G4 A4 B4 D5 E5 G5 A5'), 4, 0.35, 0.9),
  },
}

const blast: PatternSpec = {
  // The hit: everything at once on A, then the room rings out.
  name: 'blast',
  length: 32,
  parts: {
    [T.kick]: [{ row: 0, note: KICK, len: 1 }, { row: 2, note: n('A1'), len: 1, vol: 0.7 }],
    [T.snare]: [{ row: 0, note: SNARE, len: 1 }],
    [T.hats]: [{ row: 0, note: HAT, len: 12, vol: 0.8 }],
    [T.perc]: line('A3 - E3 - C3 - A2', 8, { vol: 0.8 }),
    [T.bass]: [{ row: 0, note: n('A1'), len: 24 }],
    [T.chord1]: [{ row: 0, note: n('A2'), len: 28, vol: 0.6 }],
    [T.chord2]: [{ row: 0, note: n('E3'), len: 28, vol: 0.55 }],
    [T.chord3]: [{ row: 0, note: n('Bb3'), len: 28, vol: 0.45 }],
    [T.chord4]: [{ row: 0, note: n('C4'), len: 28, vol: 0.45 }],
    [T.tension]: [{ row: 0, note: n('A4'), len: 28, vol: 0.8 }],
  },
}

function gameover(variant: 0 | 1): PatternSpec {
  const chords = variant === 0 ? [ns('A3 C4 E4 G4'), ns('F3 A3 C4 E4')] : [ns('G3 C4 E4 G4'), ns('G#3 B3 E4 E4')]
  const voices = chordVoices(chords, 32, P, { vol: 0.4 })
  return {
    name: `gameover ${'AB'[variant]}`,
    length: P,
    parts: {
      [T.bass]: bassline(variant === 0 ? [n('A2'), n('A2'), n('F2'), n('F2')] : [n('C3'), n('C3'), n('E2'), n('E2')], 'R = = = = = = = = = = = = - - -', P, { vol: 0.5 }),
      [T.chord1]: voices[0], [T.chord2]: voices[1], [T.chord3]: voices[2], [T.chord4]: voices[3],
      [T.arp]: arp(chords.map((c) => c.map((x) => x + 12)), 32, P, { order: [0, -1, 2, -1, 3, -1, 1, -1, 4, -1, 2, -1], stepRows: 2, accents: [0.6, 0.4], vol: 0.5 }),
      [T.lead]: variant === 0
        ? line('- - - - E5 = = = = = D5 = C5 = = = = = = = = = = = - - - - - - - -', P, { stepRows: 2, vol: 0.45 })
        : line('- - - - C5 = = = = = B4 = = = = = = = = = = = = = - - - - - - - -', P, { stepRows: 2, vol: 0.45 }),
    },
  }
}

const fillCascade: PatternSpec = {
  name: 'fill-cascade',
  length: 16,
  parts: {
    [T.kick]: grid('X-------X-------', KICK, 16),
    [T.snare]: merge(grid('----x-------', SNARE, 12, 0.8), roll(8, 0.4, 1, 8)),
    [T.hats]: grid('xgxgxgxg--------', HAT, 16),
    [T.perc]: line('- - - - - - - - A4! - E4 - C4 - A3 -', 16, { vol: 0.85 }),
  },
}

const fillSoft: PatternSpec = {
  name: 'fill-soft',
  length: 16,
  parts: {
    [T.hats]: grid('g-g-o-g-g-o-x-o-', HAT, 16),
    [T.perc]: line("E5' - A5' - - E5' - D5 - - A4' - C5 - E5' -", 16, { vol: 0.6 }),
  },
}

const toStage2: PatternSpec = {
  name: 'to-stage2',
  length: 16,
  parts: {
    [T.kick]: grid('X---X---X---X---', KICK, 16),
    [T.snare]: roll(16, 0.35, 1),
    [T.hats]: dyn(grid('xgxgxgxgxxxxxxxx', HAT, 16), 0.5, 1, 16),
    [T.tension]: riser(ns('A4 C5 D5 E5'), 4, 0.4, 0.9),
  },
}

const fillDown: PatternSpec = {
  name: 'fill-down',
  length: 32,
  parts: {
    [T.kick]: [{ row: 0, note: KICK, len: 1 }, { row: 16, note: KICK, len: 1, vol: 0.6 }],
    [T.hats]: dyn(grid('x-g-o-g-', HAT, 32), 1, 0.2, 32),
    [T.perc]: line('A4 - - - E4 - - - C4 - - - A3', 16, { vol: 0.6 }),
    [T.tension]: [
      { row: 0, note: n('A5'), len: 8, vol: 0.6 }, { row: 8, note: n('E5'), len: 8, vol: 0.5 },
      { row: 16, note: n('C5'), len: 8, vol: 0.4 }, { row: 24, note: n('A4'), len: 8, vol: 0.3 },
    ],
  },
}

export const SHARED: SharedSpec = {
  insts: { bass: 'warmBass', arp: 'pluck' },
  sections: {
    menu: [menu(0), menu(1)],
    intro: [intro],
    danger: [danger(0), danger(1)],
    lastMove: [lastMove],
    gameover: [gameover(0), gameover(1)],
  },
  patterns: [blast, fillCascade, fillSoft, toStage2, fillDown],
}
