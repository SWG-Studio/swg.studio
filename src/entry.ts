const tool = location.hostname.split('.')[0]
if (window.agentHost || location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' ||
    tool === '3d' || location.hash.startsWith('#live=') ||
    ['capture','webgl','pass','rig'].some(key=>new URLSearchParams(location.search).has(key))) {
  void import('./main')
} else {
  void import('./portal')
}
