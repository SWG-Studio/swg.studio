import { zipSync } from 'three/addons/libs/fflate.module.js'
import { buildTre, md5, readTre, treCrc, treFile } from '../tre'
import { registerTemplate, registryPath, validateNpc, type NpcFiles } from './validation'
import { installer } from './installer'

export { validateNpc, registryPath }
const encode = (text: string) => new TextEncoder().encode(text.replace(/\r?\n/g, '\r\n'))
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, i) => value === b[i])

/** Read our own output before handing it off. Verify the indexed path, stored
 * digest and decompressed bytes, including the optional merged CRC table. */
async function verify(tre: Blob, files: NpcFiles) {
  const opened = await readTre(tre)
  if (opened.entries.length !== Object.keys(files).length) throw Error('Incorrect NPC TRE file count.')
  let last = -1
  for (const entry of opened.entries) {
    const data = files[entry.path]
    const stored = new Uint8Array(await tre.slice(entry.offset, entry.offset + entry.stored).arrayBuffer())
    if (!data || entry.crc <= last || entry.crc !== treCrc(entry.path) || !entry.md5 ||
        !equal(md5(stored), entry.md5) || !equal(await treFile(opened, entry), data))
      throw Error('Could not verify the TRE entry for ' + entry.path)
    last = entry.crc
  }
}

export async function npcPackage(stem: string, title: string, files: NpcFiles, { crcTable }: { crcTable?: Uint8Array } = {}) {
  const detail = validateNpc(stem, files)
  const template = 'object/mobile/shared_' + stem + '.iff', treName = 'studio_' + stem + '.tre'
  const payload = crcTable ? { ...files, [registryPath]: registerTemplate(crcTable, template) } : files
  const { blob: tre, total } = await buildTre(payload)
  await verify(tre, payload)
  const registration = crcTable
    ? 'Merged one path into the provided client template registry. Source table: ' + crcTable.length + ' bytes, MD5 ' +
      Array.from(md5(crcTable), b => b.toString(16).padStart(2, '0')).join('') +
      '. Compare it with the active table before installation. The installer cannot verify your selected client build. Rebuild after an update. Do not stack registry patches.'
    : 'No registry included. Ask the server operator to merge the shared template into the active client template registry before a network spawn.'
  const report = ['SWG Studio validation', title, detail, registration,
    'Verified ' + total + ' TRE 0005 entries, CRC order, stored checksums and decompressed contents.',
    'Offline checks only. Test rendering, animations and server spawning on a matching staging client.',
    '', 'Archive contents', ...Object.keys(payload).sort()].join('\n')
  const readme = [
    'SWG Studio | PRE-CU client installation', '',
    'Use a test client. Close the client and launcher. Extract the entire ZIP into a separate folder.',
    'Read VALIDATION.txt and review Install-Npc.ps1 first. Never install a bundle from an untrusted source.',
    registration, '',
    'In PowerShell, open the extracted folder and substitute your client directory.',
    '.\\Install-Npc.ps1 -ClientFolder "C:\\Games\\PreCU-Client" -WhatIf',
    '.\\Install-Npc.ps1 -ClientFolder "C:\\Games\\PreCU-Client"',
    'To undo, run .\\Install-Npc.ps1 -ClientFolder "C:\\Games\\PreCU-Client" -Remove',
    'Keep this folder for removal. The script only supports the PRE-CU client.cfg that includes precu_live.cfg and user.cfg.',
    '', 'Manual setup for a matching client with maxSearchPriority=50 and an unused priority 49',
    'Back up user.cfg, copy ' + treName + ' next to client.cfg and append these two lines to user.cfg.',
    '[SharedFile]', 'searchTree_00_49=' + treName, '',
    'To undo, remove only the added lines and this TRE. Keep other client files unchanged.',
    'For a different configuration, ask the operator for an unused priority above the base assets and at or below maxSearchPriority.',
    '', 'Server operator',
    'Client shared template: ' + template,
    'Create a server creature template such as object/mobile/' + stem + '.iff using this client shared template.',
    'Build and register the templates and CRC tables for your server revision. Assign AI, stats, faction, loot and spawn rules on the server.',
    'Deliver matching client assets and registry, then test in staging. Installing this ZIP alone does not create a server NPC.',
  ].join('\n')
  const archive = zipSync({
    [treName]: [new Uint8Array(await tre.arrayBuffer()), { level: 0 }],
    'VALIDATION.txt': encode(report), 'README.txt': encode(readme), 'Install-Npc.ps1': encode(installer(treName)),
  })
  return { name: stem + '-npc.zip', archive, tre, treName, template, report }
}
