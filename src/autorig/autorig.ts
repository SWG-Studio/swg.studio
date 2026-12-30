import { Matrix4, type Mesh } from 'three'
import type { Session } from '../session'
import type { Reply, Request } from './worker'
import type { Rig, RigOptions } from './pipeline'
import { bindModel, openModel } from './glb'

export type RigMode = 'new' | 'keep'
export type RigProgress = { step: string, done: number, detail?: string, slow?: boolean }
export type RigResult = { bones: number, fingers: boolean, person: boolean }
export { installed, removeModel } from './store'

/** Models that can be rigged: GLBs with a surface, apart from drawings with their own layers. */
export function riggable(s: Session, id = s.entry?.root) {
  const asset = s.doc.assets.find(a => a.id === id)
  return asset?.kind === 'GLB' && !s.doc.items[asset.id].deleted ? asset : undefined
}

// Add ?rig=wasm to the address to rig on the processor when a graphics driver gives trouble, or ?rig=webgpu to insist on the graphics card.
const asked = new URLSearchParams(location.search).get('rig'), device = asked === 'wasm' || asked === 'webgpu' ? asked : undefined

const steps: Record<Extract<Reply, { type: 'progress' }>['stage'], [name: string, from: number, to: number]> = {
  download: ['Downloading the rigging model', 0, 1], load: ['Getting ready', 0, .04], shape: ['Studying the shape', .04, .08],
  skeleton: ['Drawing the skeleton', .08, .55], skin: ['Attaching the skin', .55, 1],
}

export type RigState = { id?: string, name?: string, mode?: RigMode, progress?: RigProgress, result?: RigResult, error?: string }

/** Rigs one model at a time and keeps the rigging model in memory between runs. */
export class AutoRigger {
  /** What the last run is doing or how it ended. The Auto-rig window and agents both read this. */
  state: RigState = {}
  private worker?: Worker
  private stop?: (reason: unknown) => void
  private listeners = new Set<() => void>()
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  snapshot = () => this.state
  private set(state: RigState) { this.state = state; for (const listener of this.listeners) listener() }
  clear() { if (!this.busy) this.set({}) }

  private solve(request: Request, transfer: Transferable[], report: (progress: RigProgress) => void) {
    this.worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    const { worker } = this
    return new Promise<Rig>((resolve, reject) => {
      this.stop = reject
      worker.onerror = event => { this.close(); reject(new Error(event.message || 'The rigging model could not start in this browser.')) }
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data.type === 'done') return resolve(data.rig)
        if (data.type === 'failed') { this.close(); return reject(new Error(data.message)) }
        const [step, from, to] = steps[data.stage]
        report({ step, done: from + (to - from) * data.done, detail: data.detail, slow: data.device === 'wasm' })
      }
      worker.postMessage(request, transfer)
    })
  }

  /** Gives a model a skeleton and skin, or only new skin for the bones it has. One undo takes it back. */
  async run(s: Session, id: string, mode: RigMode, options: Omit<RigOptions, 'bones'> = {}): Promise<RigResult> {
    if (this.stop) throw new Error('Another model is being rigged. Wait for it to finish.')
    const asset = riggable(s, id), model = s.stage.models.get(id)
    if (!asset?.source || !model) throw new Error('Choose a GLB model to rig.')
    this.stop = () => {}
    const name = s.doc.items[id].name, report = (progress: RigProgress) => this.set({ id, name, mode, progress })
    try {
      report({ step: 'Getting ready', done: 0 })
      s.pause()
      model.root.updateWorldMatrix(true, true)
      const home = model.root.matrixWorld.clone().invert(), meshes: Mesh[] = []
      model.root.traverse(object => { if ((object as Mesh).isMesh && model.pick.has(object)) meshes.push(object as Mesh) })
      const placed = meshes.map(mesh => s.doc.items[model.pick.get(mesh)!].deleted ? undefined : new Matrix4().multiplyMatrices(home, mesh.matrixWorld))
      const opened = await openModel(await (await fetch(asset.source)).arrayBuffer(), placed)
      const { bones } = opened
      if (mode === 'keep' && !bones) throw new Error('This model has no bones yet. Choose a new skeleton.')
      const surface = { positions: opened.surface.positions.slice(), triangles: opened.surface.triangles }
      const rig = await this.solve({ surface, base: document.baseURI, device, options: { ...options, bones: mode === 'keep' ? { joints: bones!.joints, parents: bones!.parents } : undefined } },
        [surface.positions.buffer, surface.triangles.buffer], report)
      if (s.doc.assets.find(a => a.id === id) !== asset) throw new Error('The model changed while it was being rigged. Try again.')
      const next = await s.rebuild(id, new Blob([bindModel(opened, rig, mode === 'keep') as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }))
      const result = { bones: rig.joints.length, person: rig.names.includes('Hips') || mode === 'keep' && walks(s, next), fingers: rig.names.includes('LeftIndex1') }
      this.stop = undefined
      this.set({ id: next, name, mode, result })
      return result
    } catch (error) {
      this.stop = undefined
      this.set((error as Error).name === 'AbortError' ? {} : { id, name, mode, error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }
  get busy() { return !!this.stop }
  cancel() {
    const { stop } = this
    this.close()
    stop?.(new DOMException('Cancelled', 'AbortError'))
  }
  close() { this.worker?.terminate(); this.worker = undefined }
}

const walks = (s: Session, id: string) => s.stage.models.get(id)!.entries.some(e => e.type === 'bone' && /hips|pelvis/i.test(e.initial.name))

export const rigger = new AutoRigger()
