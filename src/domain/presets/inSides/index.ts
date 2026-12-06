/** The "In Sides" game song set: four songs and their shared cues in one project */
import { buildSet, type SongSpec } from './set'
import { SHARED } from './shared'
import { CABINET } from './songs/cabinet'
import { DEEPWATER } from './songs/deepwater'
import { OCTANE } from './songs/octane'
import { SUNHEAD } from './songs/sunhead'

/** In play order: the game starts with the first; each may hand over to the next */
export const IN_SIDES_SONGS: SongSpec[] = [SUNHEAD, CABINET, OCTANE, DEEPWATER]

export const IN_SIDES_TITLE = 'In Sides — game set'

export function buildInSides() {
  return buildSet(IN_SIDES_SONGS, SHARED)
}
