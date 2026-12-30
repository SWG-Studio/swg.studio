import { createEngine, pickDevice, type Device } from './engine'
import { rig, type Engine, type Rig, type RigOptions, type RigStage } from './pipeline'
import { install, installed, readModel } from './store'
import type { GraphName, Manifest } from './packing'
import type { Surface } from './surface'

export type Request = { surface: Surface, options: RigOptions, base: string, device?: Device }
export type Reply =
  | { type: 'progress', stage: 'download' | 'load' | RigStage, done: number, detail?: string, device?: Device }
  | { type: 'done', rig: Rig } | { type: 'failed', message: string }

const post = (reply: Reply, transfer: Transferable[] = []) => postMessage(reply, { transfer })
let engine: Promise<Engine> | undefined, busy: Device | undefined

async function start({ surface, options, base, device }: Request) {
  const read = async (name: string) => {
    const response = await fetch(new URL('autorig/' + name, base))
    if (!response.ok) throw new Error('The rigging files are missing from this copy of the studio.')
    return response
  }
  if (!await installed()) {
    const manifest: Manifest = await (await read('manifest.json')).json()
    let last = 0
    await install(manifest, (done, total) => {
      if (performance.now() - last < 100) return
      last = performance.now()
      post({ type: 'progress', stage: 'download', done: done / total, detail: `${Math.round(done / 1e6).toLocaleString('en-US')} of ${Math.round(total / 1e6).toLocaleString('en-US')} MB` })
    }, new AbortController().signal)
  }
  busy ??= device ?? await pickDevice()
  post({ type: 'progress', stage: 'load', done: 0, device: busy })
  engine ??= createEngine(async (name: GraphName) => ({ graph: new Uint8Array(await (await read(name + '.onnx')).arrayBuffer()), data: await readModel(name) }), busy)
  const result = await rig(await engine, surface, options, (stage, done, detail) => post({ type: 'progress', stage, done, detail, device: busy }))
  post({ type: 'done', rig: result }, [result.skin.bones.buffer, result.skin.weights.buffer])
}

// ONNX Runtime starts its own threads from this same file. Those must keep their own messages.
if (!self.name.startsWith('em-pthread')) onmessage = ({ data }: MessageEvent<Request>) => {
  start(data).catch(error => {
    console.error(error)
    engine = undefined
    post({ type: 'failed', message: error instanceof Error ? error.message : String(error) })
  })
}
