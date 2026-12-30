// Runs the relay and live sessions on their own. The web container puts them behind Nginx.
import { createServer } from 'node:http'
import { createLive } from './live.mjs'

const live = createLive()
const server = createServer((request, response) => {
  if (!live(request, response)) response.writeHead(404).end()
})
server.on('upgrade', (request, socket, head) => {
  if (!live.upgrade(request, socket, head)) socket.destroy()
})
// A poll can outlast the default request timeout on a slow link. Nginx limits request time.
server.requestTimeout = 0
server.listen(Number(process.env.SWG_AGENT_PORT || 47831), '127.0.0.1')
