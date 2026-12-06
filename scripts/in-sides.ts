/**
 * Builds the "In Sides" game song set into a `.synthor` project, and renders
 * previews: each song played through its sections in order, as WAV (and MP3
 * when ffmpeg is around), plus loudness per section.
 *   node scripts/run-ts.mjs scripts/in-sides.ts [outDir] [--no-render] [--only=<song id>]
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { buildInSides, IN_SIDES_SONGS, IN_SIDES_TITLE } from '../src/domain/presets/inSides'
import { cueOf, ROLES } from '../src/domain/presets/inSides/set'
import { deserializeSong, makeSongFile, serializeSong } from '../src/persist/serialize'
import { renderSections } from './render-song'

export async function main(args: string[]) {
  const outDir = args.find((a) => !a.startsWith('--')) ?? 'songs'
  const only = args.find((a) => a.startsWith('--only='))?.slice(7)
  mkdirSync(outDir, { recursive: true })

  const doc = buildInSides()
  const now = new Date().toISOString()
  const json = serializeSong(makeSongFile(doc, { name: IN_SIDES_TITLE, createdAt: now, modifiedAt: now }))
  // It must load as the app loads it: migrated, completed, its game settings intact.
  const loaded = deserializeSong(json)
  const lost = doc.game!.song.sections.length - (loaded.doc.game?.song.sections.length ?? 0)
  if (lost) throw new Error(`${lost} game sections did not survive loading`)
  const file = join(outDir, 'in-sides.synthor')
  writeFileSync(file, zipSync({ 'song.json': strToU8(json) }, { level: 9 }))
  console.log(`wrote ${file} (${Object.keys(doc.entities.patterns).length} patterns, ${doc.sectionIds.length} sections)`)

  if (args.includes('--no-render')) return
  for (const song of IN_SIDES_SONGS) {
    if (only && song.id !== only) continue
    const names = ROLES.filter((r) => r !== 'arrive').map((r) => cueOf(song, r))
    await renderSections(loaded.doc, names, join(outDir, `preview-${song.id}`))
  }
}

