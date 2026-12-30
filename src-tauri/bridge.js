;(() => {
  if (window !== window.top) return
  const call = (...args) => window.__TAURI_INTERNALS__.invoke(...args)
  window.studioSave = async (name, content) => {
    if (typeof content === 'string' && !/^(data|blob):/.test(content)) throw Error('Unsupported download.')
    const data = typeof content === 'string' ? await (await fetch(content)).blob() : content
    const file = new Blob([name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_'), '\n', data])
    await call('save_file', await file.arrayBuffer())
  }
  const updates = new Set()
  let last = ''
  window.appUpdate = Object.freeze({
    get: () => call('get_update'),
    install: () => call('install_update'),
    watch: tell => { updates.add(tell) },
  })
  setInterval(async () => {
    const info = await call('get_update')
    if (last === JSON.stringify(info)) return
    last = JSON.stringify(info)
    for (const tell of updates) tell(info)
  }, 15000)
})()
