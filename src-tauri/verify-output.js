// Only used by the native smoke build. Check the actual second canvas.
;(() => {
  const channel = new BroadcastChannel('studio-output')
  channel.onmessage = event => {
    if (!(event.data instanceof ImageData)) return
    setTimeout(() => {
      const canvas = document.querySelector('canvas')
      const rgba = canvas?.getContext('2d').getImageData(0, 0, 1, 1).data
      if (rgba?.join(',') === '121,21,223,255') channel.postMessage('painted')
    }, 10)
  }
})()
