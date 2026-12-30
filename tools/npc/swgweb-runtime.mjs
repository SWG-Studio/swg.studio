// Loaded by the offline Webclient and its archive worker. The normal Webclient
// owns validation, archive ordering, world construction and actor rendering.
export const templatePath = /^object\/mobile\/shared_[a-z0-9_-]{1,120}\.iff$/
export const maxArchive = 128 * 1024 * 1024

// Studio names its own motion files differently from stock creature clips.
// Resolve those names only for the generated skeleton and animation table.
export function studioGaits(path, body, table) {
  if (!templatePath.test(path)) return
  const stem = path.slice('object/mobile/shared_'.length, -4)
  if (body !== 'appearance/skeleton/' + stem + '.skt' || table !== 'appearance/lat/' + stem + '.lat') return
  return ['idle', 'walk', 'run'].map(id => 'appearance/animation/' + stem + '_' + id + '.ans')
}

export function appendArchive(base, file) {
  if (base.files.length >= 128) throw Error('Choose a profile with at most 127 active game archives.')
  if (base.files.some(other => other.name.toLowerCase() === file.name.toLowerCase())) {
    throw Error('Select a game folder without a duplicate of this NPC archive.')
  }
  const files = [...base.files, file]
  // Discovery must remain discovery. A single configure() call would disable
  // every implicit base archive. The reader checks the winner after indexing.
  const rows = base.rows.length
    ? [...base.rows, { id: base.files.length, kind: 'tre', sku: 0, priority: 64, order: 65535 }]
    : []
  return { files, rows, policy: base.policy + ' + SWG Studio' }
}

export function placeResident(controller, display, npc) {
  const { position: [x, y, z], yaw, parentId } = controller.pose
  if (!controller.active || parentId || !templatePath.test(npc.path)) throw Error('Start outdoors to preview the NPC.')
  // The controller works in mirrored Bevy coordinates. receive() accepts
  // native SWG east, altitude, north in the same format as other residents.
  const east = x + Math.sin(yaw) * 3
  const north = z + Math.cos(yaw) * 3
  const ground = controller.map.groundHeight(east, north)
  const id = 0x100000001n
  controller.receive({ id, npc: true, position: [-east, Number.isFinite(ground) ? ground : y, north],
    parentId: 0n, yaw: Math.PI - yaw, speed: 0 })
  if (!controller.creatures.has(id)) throw Error('The client could not place the NPC at this arrival point.')
  // The custom shared template is new, so it has no entry in the stock CRC
  // table. The offline adapter resolves its validated path directly instead.
  display.appearance({ id, npc: true, templateCrc: 0, npcStudioPath: npc.path, name: npc.name, height: 1, equipment: [] })
}

export function connectStudio() {
  const token = /^#swg-studio=([a-f0-9]{32})$/.exec(location.hash)?.[1]
  if (!token || document.documentElement.hasAttribute('data-gateway')) return null
  history.replaceState(null, '', location.pathname)
  const channel = new BroadcastChannel('swg-studio-' + token)
  const note = document.getElementById('offline-note')
  const button = document.getElementById('offline')
  let npc, closed = false
  function report(state, message) {
    if (closed) return
    note.textContent = message
    channel.postMessage({ state, message })
  }
  button.disabled = true
  channel.onmessage = ({ data }) => {
    if (npc || data?.state !== 'attach') return
    if (!(data.archive instanceof Blob) || data.archive.size < 36 || data.archive.size > maxArchive ||
        typeof data.path !== 'string' || !templatePath.test(data.path) || typeof data.name !== 'string') {
      report('failed', 'Invalid NPC package. Rebuild the TRE in SWG Studio.')
      return
    }
    const file = new File([data.archive], 'swg-studio-' + token + '.tre')
    npc = { file, path: data.path, name: data.name.slice(0, 80) }
    report('attached', npc.name + ' received. Choose your SWG game folder to mount the NPC.')
  }
  addEventListener('pagehide', () => {
    closed = true
    channel.postMessage({ state: 'closed' })
    channel.close()
  }, { once: true })
  addEventListener('swg-studio-render', ({ detail }) => {
    if (detail?.path !== npc?.path) return
    if (detail.error) {
      report('failed', 'NPC appearance failed. ' + detail.error)
      document.getElementById('fallback').textContent = note.textContent
    } else {
      report('rendered', npc.name + ' loaded in the offline scene.')
    }
  })
  report('ready', 'Waiting for your SWG Studio package…')
  return {
    async mount(reader, files, profile) {
      button.disabled = true
      if (!npc) throw Error('Return to SWG Studio and launch the playtest again.')
      const result = await reader.mount(files, { npcArchive: npc.file, profile }, { game: true })
      if (result.cancelled) return result
      try {
        if (result.error) throw Error(result.error)
        const check = await reader.lookup(npc.path, { op: 'resolve' })
        if (check.cancelled) return check
        if (check.results?.[0]?.file !== npc.file.name) {
          throw Error('The new shared NPC template did not resolve from the generated TRE.')
        }
        button.disabled = false
        report('mounted', npc.name + ' mounted. Choose Play offline, then enter a planet with a temporary player.')
        return result
      } catch (error) {
        report('failed', 'Check the game archives. ' + error.message)
        throw error
      }
    },
    enter(controller, display, signal) {
      try {
        report('loading', 'Loading ' + npc.name + ' near your starting position…')
        placeResident(controller, display, npc)
        signal.addEventListener('abort', () => report('mounted', 'Offline scene closed. Choose Play offline to try again.'), { once: true })
      } catch (error) {
        report('failed', error.message)
        display.tip(error.message)
      }
    }
  }
}
