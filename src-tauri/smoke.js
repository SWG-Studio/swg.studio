// Included only when the desktop-smoke Cargo feature is enabled.
;(() => {
  if (window !== window.top) return
  const invoke = (...args) => window.__TAURI_INTERNALS__.invoke(...args)
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const notes = []
  const check = (value, label) => { if (!value) throw Error(label); notes.push(label) }
  async function until(get, name) {
    for (let i = 0; i < 150; ++i) {
      const value = get()
      if (value) return value
      await delay(100)
    }
    throw Error('Waiting for ' + name + ' (' + document.body.innerText.slice(0, 180) + ')')
  }
  const button = label => until(() => [...document.querySelectorAll('button')].find(
    b => b.textContent.trim() === label && !b.disabled), label)
  const click = async label => (await button(label)).click()
  const finish = (success, reason = '') => invoke('smoke_result', { success, report: [...notes, reason].join(' | ') })

  // Each run starts from the welcome screen in the separate test profile.
  localStorage.clear()
  window.addEventListener('load', async () => {
    try {
      check(!window.require && !window.process && !window.__TAURI__, 'webview isolation')
      check((await window.appUpdate.get()).state === 'none', 'update state')
      check(!window.studioCamera && !window.kinect && !window.studioOutput, 'SWG desktop APIs')
      await window.studioSave('test.glb', new Blob([new Uint8Array([0, 255, 10])]))
      notes.push('binary export')
      await click('Open empty editor')
      await button('TRE library')
      await button('Model from parts')
      check(document.querySelector('canvas')?.width, 'SWG viewport')
      const agent = await window.agentHost.start()
      check(agent.base === 'http://127.0.0.1:47831/agent/', agent.error || 'agent relay')
      await finish(true)
    } catch (error) {
      await finish(false, String(error))
    }
  }, { once: true })
})()
