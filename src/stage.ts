import * as T from 'three/webgpu'
import { abs, attribute, color, fract, fwidth, length, max, mix, positionWorld, screenUV, smoothstep, uniform, vec2 } from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { applyBindings } from './rig'
import { Cel, hullGeometry } from './cel'
import { expressionTargets, type Portrait } from './portrait'
import { sampleMotion } from './avatar/motion'
import { secondaryDefaults } from './springs'
import { forget, updateCharacter } from './character/edit'
import { Looks, physical, unitOf, wrap, wrapping } from './material/looks'
import { openPanorama } from './material/panorama'
import { shade } from './material/preview'
import type { Pictures, Surface } from './material/surface'
import { cutPlane, drawLabels, labelled, spread } from './present'
import { seekEntry, lookOf, pose, sample, transform, type Item, type Project, type Model, type Pass, type View, type Entry, type Transform, type Vec } from './project'
import { syncRigMaterials } from './rigMaterials'
import { rigTimeline } from './rigTimeline'
import type {GLBExportOptions} from './glbExport'
export type {GLBExportOptions,PhysicsMode} from './glbExport'
import { Illustration } from './live/illustration'
import { ElbowDynamics } from './live/elbow'

export type Tool = 'select' | 'translate' | 'rotate' | 'scale' | 'pan'
export const home: View = { target: [0, 1.9, 0], eye: [6.92, 4.2, 7.67], fov: 28 }

// A neutral photo studio. Large luminous panels produce broad highlights and black flags
// separate adjacent reflective parts. The environment itself stays out of the camera view.
function softboxes(renderer: T.WebGPURenderer) {
  const room = new T.Scene()
  room.background = new T.Color(.095, .105, .13)
  const plane = new T.PlaneGeometry()
  const panels: T.MeshBasicMaterial[] = []
  function panel(x: number, y: number, z: number, w: number, h: number, power: number, tint = 0xffffff) {
    const material = new T.MeshBasicMaterial({ color: new T.Color(tint).multiplyScalar(power) })
    panels.push(material)
    const mesh = new T.Mesh(plane, material)
    mesh.scale.set(w, h, 1)
    mesh.position.set(x, y, z)
    mesh.lookAt(0, 0, 0)
    room.add(mesh)
  }
  panel(-4, 4, 2, 5, 7, 5)
  panel(0, 6, -1, 7, 3, 2.5)
  panel(5, 3, 1, 2, 5, 2.7, 0xe9eeff)
  panel(-1, 0, 5, 5, 5, .55)
  panel(2, 1, -5, 5, 4, 4, 0xd1ceff)
  panel(0, -4, 0, 12, 12, .16)
  const generator = new T.PMREMGenerator(renderer)
  const map = generator.fromScene(room, .025, .1, 30, { size: 128 })
  generator.dispose()
  panels.forEach(m => m.dispose())
  plane.dispose()
  return map
}

function floorGrid() {
  const mat = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, toneMapped: false })
  const p = positionWorld.xz.mul(2)
  const width = max(fwidth(p), vec2(.001))
  const edges = abs(fract(p.add(.5)).sub(.5)).div(width)
  const lines = smoothstep(1.05, 0, edges.x.min(edges.y))
  const axes = smoothstep(1.3, 0, abs(p).div(width))
  const fade = smoothstep(11, 2, length(positionWorld.xz))
  mat.colorNode = mix(mix(color(0xa6acbb), color(0x687edc), axes.x), color(0xc4616d), axes.y)
  mat.opacityNode = max(lines.mul(.095), max(axes.x, axes.y).mul(.38)).mul(fade)
  const mesh = new T.Mesh(new T.PlaneGeometry(24, 24), mat)
  mesh.rotation.x = -Math.PI / 2
  mesh.renderOrder = -5
  return mesh
}

// Evaluate edges on the visible triangles only. A conventional line pass shows
// the back and inside of dense meshes, obscuring the surface topology.
function wireMaterial() {
  const material = new T.MeshStandardNodeMaterial({ side:T.DoubleSide, roughness:.8 })
  const bary = attribute('barycentric','vec3')
  const distance = bary.div(max(fwidth(bary), .0001))
  const line = smoothstep(0, .58, distance.x.min(distance.y).min(distance.z))
  material.colorNode = mix(color(0x9e91f7), color(0x18192b), line)
  return material
}

function geometryForPass(model:Model, mesh:T.Mesh, pass:Pass, cel:boolean, project:Project) {
  const slots = [model.original.get(mesh)!].flat().map(m => slotOf(model, m)).filter(id => id !== undefined)
  const wrapped = model.wraps.get(mesh), raw = rawOf(model, mesh)
  const mode = wrapping(raw, slots.map(id => project.materials[id]), project.images)
  if (mode !== wrapped?.mode) {
    forget(model, mesh)
    if (mode) model.wraps.set(mesh, { raw, mode, wrapped: mesh.geometry = wrap(raw, unitOf(mesh, model.root), mode === 'bumpy') })
  }
  let pair = model.wires.get(mesh)
  const solid = model.wraps.get(mesh)?.wrapped ?? pair?.solid ?? model.hulls.get(mesh)?.solid ?? mesh.geometry
  if (pass === 'final' && cel) {
    let hull = model.hulls.get(mesh)
    if (!hull) model.hulls.set(mesh, hull = { solid, hull:hullGeometry(solid, model.wraps.has(mesh)) })
    return hull.hull
  }
  if (pass !== 'wire') return solid
  if (!pair) {
    const wire = solid.index ? solid.toNonIndexed() : solid.clone()
    const count = wire.attributes.position.count
    const values = new Uint8Array(count*3)
    for (let i=0;i<count;i++) values[i*3 + i%3]=1
    wire.setAttribute('barycentric',new T.Uint8BufferAttribute(values,3))
    pair = {solid,wire}
    model.wires.set(mesh,pair)
  }
  return pair.wire
}

/** The shape the model came with, whatever is on screen now. */
const rawOf = (model:Model, mesh:T.Mesh) => model.wraps.get(mesh)?.raw ?? model.hulls.get(mesh)?.solid ?? model.wires.get(mesh)?.solid ?? mesh.geometry

const slotIds = new WeakMap<Model, Map<T.Material, string>>()
function slotOf(model:Model, material:T.Material) {
  let ids = slotIds.get(model)
  if (!ids) slotIds.set(model, ids = new Map([...model.slots].map(([id, m]) => [m, id])))
  return ids.get(material)
}

function shadowMap() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createRadialGradient(64,64,0,64,64,64)
  for (const [stop, alpha] of [[0,.94],[.24,.8],[.48,.42],[.72,.12],[1,0]]) {
    gradient.addColorStop(stop, 'rgba(0,0,0,' + alpha + ')')
  }
  ctx.fillStyle = gradient
  ctx.fillRect(0,0,128,128)
  return new T.CanvasTexture(canvas)
}

export class Stage {
  private illustration?: Illustration
  renderer: T.WebGPURenderer
  scene = new T.Scene()
  world = new T.ClippingGroup()
  camera = new T.PerspectiveCamera(28, 1, .01, 2000)
  orbit: OrbitControls
  gizmo: TransformControls
  grid = floorGrid()
  helpers = new T.Group()
  shadows = new T.Group()
  shadowTexture = shadowMap()
  skeleton?: T.SkeletonHelper
  portrait?: Portrait
  ratio = uniform(1)
  tint = uniform(new T.Color(0x515361))
  clay = new T.MeshStandardMaterial({ color: 0xb5b4bc, roughness: .72, side: T.DoubleSide })
  wire = wireMaterial()
  cel: Cel
  looks = new Looks(() => this.refresh())
  private samples = new Looks(() => {})
  private studio?: T.Texture
  private panorama?: { data: string, map?: T.RenderTarget }
  private white = new T.MeshBasicMaterial({ color: 0xffffff, side: T.DoubleSide })
  private black = color(0x000000)
  models = new Map<string, Model>()
  entries = new Map<string, Entry>()
  pass: Pass = 'final'
  tool: Tool = 'select'
  selected = ''
  frame = 0
  project!: Project
  private lined = false
  showGrid = true
  showRig = false
  clean = false
  exporting = false
  /** The canvas has another size for a moment. */
  busy = false
  /** Draw only the model, in white on black. */
  only?: 'mask'
  baking = false
  ready = false
  observer: ResizeObserver
  cameraChange?: () => void
  select?: (id: string) => void
  /** Called after every frame, for labels that follow things in the scene. */
  drawn = new Set<() => void>()
  /** What other people in a live session have selected. */
  marks: { id: string, color: string }[] = []
  private outlines = new T.Group()
  /** Fills the cut faces of a cutaway. The back of a solid seen through the cut is where its inside starts. */
  private caps = new T.ClippingGroup()
  private capped: { cap: T.Mesh, mesh: T.Mesh }[] = []
  private capColors = new Map<string, T.MeshBasicMaterial>()
  /** How far an exploded view has moved each piece. */
  private moves = new Map<string, T.Vector3>()
  private composite?: HTMLCanvasElement
  private filming = false
  edit?: (end: boolean) => void
  private settled = new Map<string, { items: Project['items'], time: number }>()
  private sceneAssets?: Project['assets']
  private pending = 0
  private fitted = new Map<string,ElbowDynamics>()
  private timelines = new Map<string,NonNullable<ReturnType<typeof rigTimeline>>>()
  private shadowTargets: { mesh: T.Mesh<T.PlaneGeometry,T.MeshBasicMaterial>, object: T.Object3D, offset: T.Vector3, radius: number, opacity: number }[] = []

  constructor(public canvas: HTMLCanvasElement) {
    // The studio backdrop is opaque. Keyed live output composites its solid
    // color behind a transparent avatar after the renderer's tone mapping.
    this.renderer = new T.WebGPURenderer({ canvas, antialias: true, alpha: true,
      forceWebGL: new URLSearchParams(location.search).has('webgl') })
    this.renderer.toneMapping = T.ACESFilmicToneMapping
    this.cel = new Cel(this.renderer)
    this.orbit = new OrbitControls(this.camera, canvas)
    this.orbit.minDistance = .06
    this.orbit.maxDistance = 500
    this.orbit.addEventListener('change', () => { if (!this.filming) this.cameraChange?.(); this.request() })
    this.gizmo = new TransformControls(this.camera, canvas)
    this.gizmo.size = .76
    this.gizmo.addEventListener('dragging-changed', event => { this.orbit.enabled = !event.value })
    this.gizmo.addEventListener('objectChange', () => this.edit?.(false))
    this.gizmo.addEventListener('mouseUp', () => this.edit?.(true))
    this.gizmo.addEventListener('change', () => this.request())
    this.helpers.add(this.gizmo.getHelper(), this.grid, this.outlines)
    this.world.enabled = this.caps.enabled = false
    this.scene.add(this.world, this.helpers, this.caps, this.shadows)
    const xy = screenUV.sub(vec2(.5,.45)).mul(vec2(this.ratio,.94))
    this.scene.backgroundNode = mix(this.tint, color(0x20222b), smoothstep(.02, .92, length(xy)))
    this.setView(home)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(canvas)
    let start: [number,number] | undefined
    canvas.addEventListener('pointerdown', e => {
      start = e.button === 0 && this.tool !== 'pan' && !this.gizmo.dragging ? [e.clientX,e.clientY] : undefined
    })
    canvas.addEventListener('pointerup', e => {
      if (start && Math.hypot(start[0] - e.clientX, start[1] - e.clientY) < 4) this.pick(e.clientX,e.clientY)
      start = undefined
    })
    canvas.addEventListener('dblclick', () => this.focus())
  }

  async init() {
    await this.renderer.init()
    this.scene.environment = this.studio = softboxes(this.renderer).texture
    this.ready = true
    this.resize()
  }

  /** Shows what finished loading since the last change. */
  private refresh() { if (this.project) this.configure(this.project, this.selected, this.pass, this.tool, this.showRig) }
  private loading?: Promise<void>
  /** Waits for textures and lighting that are still being made. */
  async settle() { await this.looks.ready(); await this.loading }
  private light(data?: string) {
    if (data === this.panorama?.data) return
    this.panorama?.map?.dispose()
    this.panorama = undefined
    this.scene.environment = this.studio ?? null
    if (!data) return
    const panorama: NonNullable<Stage['panorama']> = this.panorama = { data }
    this.loading = openPanorama(data).then(texture => {
      const generator = new T.PMREMGenerator(this.renderer), map = generator.fromEquirectangular(texture)
      generator.dispose()
      texture.dispose()
      if (this.panorama !== panorama) return map.dispose()
      panorama.map = map
      this.scene.environment = map.texture
      this.request()
    }).catch(error => console.error('The panorama could not be shown', error))
  }
  /** A picture of a material on a ball, in the light of the scene. */
  async swatch(surface: Surface, pictures?: Pictures, size = 256) {
    const material = physical(new T.MeshStandardMaterial())
    try {
      // The textures come after the first pass.
      this.samples.begin()
      this.samples.apply(material, surface, pictures, true)
      this.samples.end()
      await this.samples.ready()
      this.samples.apply(material, surface, pictures, true)
      return await shade(this.renderer, material, this.scene.environment, size)
    } finally {
      for (const map of new Set(Object.values(material))) if (map instanceof T.Texture) map.dispose()
      material.dispose()
    }
  }

  get backend() { return this.renderer.backend instanceof T.WebGPUBackend ? 'WebGPU' : 'WebGL 2' }
  get view(): View {
    return { eye: this.camera.position.toArray(), target: this.orbit.target.toArray(), fov: this.camera.fov }
  }
  setView(view: View) {
    this.orbit.target.fromArray(view.target)
    this.camera.position.fromArray(view.eye)
    this.camera.fov = view.fov
    this.orbit.update()
    this.projection()
    this.request()
  }
  /** Follow the camera's own motion. It is not a change to the person's view. */
  look(view: View) {
    this.filming = true
    this.setView(view)
    this.filming = false
  }
  align(direction: Vec) {
    const eye = new T.Vector3(...direction).normalize().multiplyScalar(this.orbit.getDistance()).add(this.orbit.target)
    this.setView({ ...this.view, eye: eye.toArray() })
  }
  focus(id = this.selected) {
    const object = this.entries.get(id)?.object ?? this.world
    const box = new T.Box3().setFromObject(object, true)
    if (box.isEmpty()) return
    const center = box.getCenter(new T.Vector3())
    const size = box.getSize(new T.Vector3())
    const radius = Math.max(.2, size.y, size.x, size.z) * .66
    const dist = radius / Math.tan(T.MathUtils.degToRad(this.camera.fov / 2))
    const eye = this.camera.position.clone().sub(this.orbit.target).normalize().multiplyScalar(dist).add(center)
    this.setView({ ...this.view, eye: eye.toArray(), target: center.toArray() })
  }
  private projection() {
    // A movie sets its own framing.
    if (this.exporting) return this.camera.updateProjectionMatrix()
    this.camera.zoom = Math.min(1, this.camera.aspect / .96)
    this.ratio.value = Math.min(1.7, this.camera.aspect)
    this.camera.updateProjectionMatrix()
  }
  resize() {
    if (!this.ready || this.exporting || this.busy) return
    const w=this.canvas.clientWidth, h=this.canvas.clientHeight
    if (!w || !h) return
    this.camera.aspect = w/h
    this.projection()
    const ratio = Math.min(2, Math.max(window.devicePixelRatio, 1.5), Math.sqrt(4_000_000 / (w*h)))
    this.renderer.setPixelRatio(this.clean ? 1 : Math.max(1,ratio))
    this.renderer.setSize(w,h,false)
    this.request()
  }
  /** The surface under a point on the screen: its object and its material. */
  under(x: number, y: number) {
    const rect = this.canvas.getBoundingClientRect()
    const ray = new T.Raycaster()
    ray.setFromCamera(new T.Vector2((x-rect.left)/rect.width*2-1, 1-(y-rect.top)/rect.height*2), this.camera)
    const meshes: T.Mesh[] = []
    this.world.traverseVisible(o => { if (o instanceof T.Mesh) meshes.push(o) })
    const hit = ray.intersectObjects(meshes, false)[0]
    if (hit) for (const asset of this.project.assets) {
      const model = this.models.get(asset.id)!, id = model.pick.get(hit.object)
      if (id) return { id, material: slotOf(model, [model.original.get(hit.object as T.Mesh)!].flat()[hit.face?.materialIndex ?? 0]) }
    }
    return hit && { id: undefined, material: undefined }
  }
  private pick(x: number, y: number) {
    if (this.portrait) return
    const hit = this.under(x, y)
    if (!hit) this.select?.('')
    else if (hit.id) this.select?.(hit.id)
  }

  private assemble(project: Project) {
    this.world.clear()
    this.fitted.clear()
    this.entries.clear()
    for (const { mesh } of this.shadowTargets) { mesh.material.dispose(); mesh.geometry.dispose() }
    this.shadowTargets = []
    this.shadows.clear()
    for (const asset of project.assets) {
      const model = this.models.get(asset.id)!
      this.world.add(model.root)
      if (model.entries.some(e=>e.object.userData.swgstudioPaint===true))
        this.fitted.set(asset.id,new ElbowDynamics(model.root))
      model.entries.forEach(entry => this.entries.set(entry.id, entry))
      if (asset.kind === 'Light' || asset.kind === 'Plane') continue
      const box = new T.Box3().setFromObject(model.root, true)
      if (box.isEmpty()) continue
      const size = box.getSize(new T.Vector3())
      const center = box.getCenter(new T.Vector3())
      const contact = (object: T.Object3D, x: number, y: number, z: number, radius: number, opacity: number) => {
        const material = new T.MeshBasicMaterial({ map: this.shadowTexture, transparent: true, depthWrite: false })
        const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material)
        mesh.rotation.x = -Math.PI/2
        this.shadows.add(mesh)
        this.shadowTargets.push({ mesh, object, offset: new T.Vector3(x,y,z), radius, opacity })
      }
      if (asset.kind === 'Headphones') {
        contact(model.root, 0, 0, 0, 2.75, .55)
        for (const part of model.entries.filter(e => e.initial.name.includes('earcup'))) {
          const s = Math.sign(part.initial.position[0])
          contact(part.object, -.39*s, -.92, 0, .95, .72)
          contact(part.object, -.39*s, -.92, 0, .48, .84)
        }
      } else if (!model.avatar) {
        center.y = box.min.y
        model.root.worldToLocal(center)
        contact(model.root, center.x,center.y,center.z, Math.max(size.x, size.z)*.86 / model.root.scale.x, .64)
      }
    }
    this.sceneAssets = project.assets
  }

  configure(project: Project, selected: string, pass: Pass, tool: Tool, showRig: boolean) {
    // Editing a character replaces its asset, but the scene keeps the same objects.
    if (project.assets.length !== this.sceneAssets?.length || project.assets.some((a,i)=>a.id!==this.sceneAssets![i].id)) this.assemble(project)
    this.sceneAssets = project.assets
    for (const asset of project.assets) if (asset.recipe) updateCharacter(this.models.get(asset.id)!,asset.recipe)
    this.project = project
    this.pass = pass
    this.selected = selected
    this.tool = tool
    this.showRig = showRig
    this.orbit.mouseButtons.LEFT = tool === 'pan' ? T.MOUSE.PAN : T.MOUSE.ROTATE
    const active = this.entries.get(selected)
    if (active && tool !== 'select' && tool !== 'pan') {
      this.gizmo.setMode(tool)
      if (this.gizmo.object !== active.object) this.gizmo.attach(active.object)
    } else if (this.gizmo.object) this.gizmo.detach()

    const skeletonRoot = showRig && active && !this.models.get(active.root)?.avatar && this.models.get(active.root)?.entries.some(e => e.type === 'bone')
      ? this.models.get(active.root)!.root : undefined
    if (skeletonRoot !== this.skeleton?.root) {
      if (this.skeleton) { this.helpers.remove(this.skeleton); this.skeleton.dispose(); this.skeleton = undefined }
      if (skeletonRoot) {
        this.skeleton = new T.SkeletonHelper(skeletonRoot)
        this.skeleton.renderOrder = 20
        this.helpers.add(this.skeleton)
      }
    }
    const env = project.environment
    // WebGPU applies ACES to the composited frame, including unlit materials.
    // Preserve the illustrator's original values for all-painted scenes.
    const visibleAssets=project.assets.filter(a=>a.kind!=='Light')
    const painted=visibleAssets.length && visibleAssets.every(a=>a.kind==='Avatar' ||
      this.models.get(a.id)?.entries.some(e=>e.object.userData.psdLayer))
    this.lined = lookOf(project) === 'cel'
    const cel = this.lined && pass === 'final'
    // The WebGPU tone operator is frame-wide. A visible illustrated character
    // takes priority even in a scene with a separate backdrop and lights.
    const direct=pass==='final' && [...this.fitted.keys()].some(id=>!project.items[id].hidden&&!project.items[id].deleted)
    this.renderer.toneMapping=painted || cel || direct ? T.NoToneMapping : T.ACESFilmicToneMapping
    this.scene.environmentIntensity = env.intensity
    this.scene.environmentRotation.y = T.MathUtils.degToRad(env.rotation)
    this.renderer.toneMappingExposure = env.exposure
    this.tint.value.set(env.preset === 'Golden Hour' ? 0x897165 : env.preset === 'Moonlight' ? 0x324169 : 0x535661)
    this.light(env.panorama && project.images?.[env.panorama]?.data)
    this.looks.begin()
    this.timelines.clear()
    for (const asset of project.assets) {
      const model = this.models.get(asset.id)!
      const direct = new Set<T.Material>()
      for (const [mesh, original] of model.original) {
        const raw = rawOf(model, mesh)
        for (const material of [original].flat()) {
          const id = slotOf(model, material)
          if (id && (raw.attributes.tangent || wrapping(raw, [project.materials[id]], project.images) === 'bumpy')) direct.add(material)
        }
      }
      for (const [id, material] of model.slots) this.looks.apply(material, project.materials[id], project.images, direct.has(material))
      applyBindings(model, project)
      syncRigMaterials(model,project.items)
      const timeline=rigTimeline(model,project.items)
      if(timeline)this.timelines.set(asset.id,timeline)
      // Share edits with the viewport, portrait preview and film renderer.
      // A mesh remains the same object even when its display name changes.
      if (model.avatar) {
        const edits = model.avatar.corrections
        edits.clear()
        for (const { id, object } of model.entries) {
          const offsets = project.items[id].corrections
          if (offsets) edits.set(object, offsets)
        }
      }
      for (const [mesh, original] of model.original) {
        if(model.avatar) {
          if(original instanceof T.MeshBasicNodeMaterial) original.wireframe=pass==='wire'
          continue
        }
        mesh.geometry = geometryForPass(model,mesh,pass,cel,project)
        mesh.castShadow = cel && ![original].flat().some(m => m.transparent)
        const fill = (material:T.Material) => this.cel.fill(material,mesh.geometry) ?? material
        mesh.material = pass === 'wire' ? this.wire : pass === 'clay' ? this.clay :
          !cel ? original : Array.isArray(original) ? original.map(fill) : fill(original)
      }
    }
    this.looks.end()
    for (const { id, object, type } of this.entries.values()) {
      const item = project.items[id]
      object.visible = !(item.hidden || item.deleted)
      if (object instanceof T.Mesh && item.morphs && object.morphTargetInfluences)
        item.morphs.forEach((v,i)=>{ object.morphTargetInfluences![i] = v })
      if (type !== 'bone') object.name = item.name
      if (object instanceof T.Light && item.light) {
        object.intensity = item.light.intensity
        object.color.set(item.light.color)
      }
    }
    if (cel) this.cel.configure(project, project.assets.filter(a=>a.kind==='Light')
      .map(a=>this.models.get(a.id)!.root as T.DirectionalLight))
    this.seek(this.frame)
    this.slice()
  }

  /** Where an object is without the exploded view. */
  transformOf(id: string): Transform {
    const { object } = this.entries.get(id)!, by = this.moves.get(id), now = transform(object)
    return by ? { ...now, position: now.position.map((v, i) => v - by.getComponent(i)) as Vec } : now
  }

  private slice() {
    const { cut } = this.project.environment, { world, caps } = this
    world.enabled = caps.enabled = !!cut
    caps.clear()
    this.capped = []
    if (!cut) return
    const bounds = new T.Box3()
    for (const { id, kind } of this.project.assets) {
      const model = this.models.get(id)!
      if (kind === 'Light' || !model.root.visible) continue
      bounds.expandByObject(model.root)
      if (this.pass === 'wire' || model.avatar) continue
      for (const mesh of model.original.keys()) {
        const material = [model.original.get(mesh)!].flat()[0]
        if (mesh instanceof T.SkinnedMesh || material.transparent || !(material instanceof T.MeshStandardMaterial)) continue
        const color = this.pass === 'clay' ? 'b5b4bc' : material.color.getHexString()
        let fill = this.capColors.get(color)
        if (!fill) this.capColors.set(color, fill = new T.MeshBasicMaterial({ color: new T.Color('#' + color).multiplyScalar(.62), side: T.BackSide }))
        const cap = new T.Mesh(mesh.geometry, fill)
        cap.matrixAutoUpdate = false
        cap.renderOrder = 1
        caps.add(cap)
        this.capped.push({ cap, mesh })
      }
    }
    if (!bounds.isEmpty()) world.clippingPlanes = caps.clippingPlanes = [cutPlane(cut, bounds)]
  }

  private silhouette() {
    const { scene } = this, { backgroundNode } = scene
    scene.backgroundNode = this.black
    scene.overrideMaterial = this.white
    this.caps.visible = false
    try { this.renderer.render(scene, this.camera) } finally {
      scene.backgroundNode = backgroundNode
      scene.overrideMaterial = null
      this.caps.visible = true
    }
  }

  /** Every view goes through here so the editor, portraits and movies share one look. */
  render(camera: T.PerspectiveCamera) {
    if (!this.lined || this.pass !== 'final') return this.renderer.render(this.scene,camera)
    const bounds = new T.Box3()
    for (const asset of this.project.assets) {
      const { root } = this.models.get(asset.id)!
      if (asset.kind !== 'Light' && root.visible) bounds.expandByObject(root)
    }
    this.cel.update(bounds,camera.aspect)
    this.cel.render(this.scene,camera)
  }

  /** The space an object takes up, or a small box around a bone or light. */
  bounds(id: string) {
    const object = this.entries.get(id)?.object
    if (!object) return
    const box = new T.Box3()
    if (!(object instanceof T.Bone)) box.setFromObject(object)
    return box.isEmpty() ? box.setFromCenterAndSize(object.getWorldPosition(new T.Vector3()), new T.Vector3(.12, .12, .12)) : box
  }
  private outline() {
    const { children } = this.outlines
    while (children.length > this.marks.length) {
      const spare = children.at(-1) as T.Box3Helper
      spare.removeFromParent()
      spare.dispose()
    }
    this.marks.forEach(({ id, color }, i) => {
      let helper = children[i] as T.Box3Helper | undefined
      if (!helper) this.outlines.add(helper = new T.Box3Helper(new T.Box3()))
      const box = this.bounds(id)
      helper.visible = !!box && !!this.entries.get(id)?.object.visible
      if (box) helper.box.copy(box)
      const material = helper.material as T.LineBasicMaterial
      material.color.set(color)
      material.toneMapped = false
    })
  }
  /** Where a point on the screen is in the scene, at the distance that the camera looks at. */
  locate(x: number, y: number): Vec {
    const rect = this.canvas.getBoundingClientRect(), ray = new T.Raycaster()
    ray.setFromCamera(new T.Vector2((x-rect.left)/rect.width*2-1, 1-(y-rect.top)/rect.height*2), this.camera)
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new T.Vector3()), this.orbit.target)
    return (ray.ray.intersectPlane(plane, new T.Vector3()) ?? this.orbit.target).toArray()
  }
  /** Where a point in the scene is on the canvas, if it is in view. */
  locus(point: Vec) {
    const p = new T.Vector3(...point).project(this.camera)
    if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || p.z > 1) return
    return [(p.x+1)/2*this.canvas.clientWidth, (1-p.y)/2*this.canvas.clientHeight] as const
  }

  private place(id: string, object: T.Object3D, time: number) {
    if (this.gizmo.dragging && object === this.gizmo.object) return
    const p = pose(this.project.items[id], time)
    object.position.fromArray(p.position)
    object.rotation.set(...p.rotation.map(T.MathUtils.degToRad) as Vec)
    object.scale.fromArray(p.scale)
  }

  /** Hair, jewelry and cloth bones follow the pose instead of their own keys. */
  springs(id: string) {
    const { springs } = this.models.get(id)!
    const settings = this.project.items[id].secondary ?? secondaryDefaults
    if (!springs || settings.off || this.project.items[id].hidden) return
    springs.movement = settings.movement
    springs.breeze = settings.breeze
    return springs
  }

  private swing(id: string, time: number) {
    const springs = this.springs(id)
    if (!springs) return
    const { fps, duration, items } = this.project
    const { entries } = this.models.get(id)!
    const loose = new Set<T.Object3D>(springs.bones)
    const moving = entries.filter(e => (e.type === 'bone' || !e.parent) && !loose.has(e.object) && Object.keys(items[e.id].keys).length)
    // A looping take settles from its end, so the first frame carries on from the last.
    const loops = moving.every(({ id }) => {
      const [a, b] = [0, duration].map(t => sample(items[id], 'rotation', t).map(T.MathUtils.degToRad) as Vec)
      return new T.Quaternion().setFromEuler(new T.Euler(...a)).angleTo(new T.Quaternion().setFromEuler(new T.Euler(...b))) < .2
    })
    const settled = this.settled.get(id)
    if (settled?.items === items && settled.time === time) return springs.hold()
    this.settled.set(id, { items, time })
    springs.loop = loops ? duration / fps : undefined
    springs.follow(time / fps, seconds => {
      const t = seconds * fps
      const frame = t >= 0 ? t : loops ? (t % duration + duration) % duration : 0
      for (const { id, object } of moving) this.place(id, object, frame)
    })
  }

  seek(time: number, preview?: {frame: number, tracks: Map<string,Item['keys']>}) {
    this.frame = time
    for (const entry of this.entries.values()) {
      const item = this.project.items[entry.id], channels = preview?.tracks.get(entry.id)
      const dragging = this.gizmo.dragging && entry.object===this.gizmo.object
      seekEntry(entry,item,time,dragging)
      if (preview && channels && !dragging) {
        const transform = pose({...item,keys:channels}, preview.frame)
        if (channels.position) entry.object.position.fromArray(transform.position)
        if (channels.rotation) entry.object.rotation.set(...transform.rotation.map(T.MathUtils.degToRad) as Vec)
      }
    }
    for(const driver of this.fitted.values())driver.update()
    this.moves.clear()
    for (const { id } of this.project.assets) {
      const { explode } = this.project.items[id]
      if (explode?.amount) for (const [part, by] of spread(this.models.get(id)!, this.project.items, explode)) {
        const { object } = this.entries.get(part)!
        this.moves.set(part, by)
        if (!(this.gizmo.dragging && object === this.gizmo.object)) object.position.add(by)
      }
    }
    for (const asset of this.project.assets) this.swing(asset.id, time)
    for (const asset of this.project.assets) {
      const {motion} = this.project.items[asset.id]
      if ((asset.kind!=='GLB' && asset.kind!=='Character') || !motion) continue
      const weights = sampleMotion(motion,time/this.project.fps,new T.Quaternion())
      for (const target of expressionTargets(this.models.get(asset.id)!.entries,this.project,weights)) target.weights[target.index]=target.value
    }
    this.request()
  }

  request = () => {
    if (!this.clean && this.ready && !this.pending) this.pending = requestAnimationFrame(() => this.draw())
  }
  private drawStyled(render:()=>void,actor?:string) {
    if(this.pass!=='final')return render()
    const visible=this.project.assets.filter(a=>a.kind!=='Light' && (!actor||a.id===actor) && this.models.get(a.id)?.root.visible)
    const models=visible.filter(a=>(a.kind==='GLB' || a.kind==='Character') && this.project.items[a.id].illustrated).map(a=>this.models.get(a.id)!)
    if(!models.length){
      this.illustration?.dispose()
      this.illustration=undefined
      return render()
    }
    this.illustration??=new Illustration()
    this.illustration.draw(this.renderer,models,models.length===visible.length,render)
  }
  draw() {
    cancelAnimationFrame(this.pending)
    this.pending = 0
    if (!this.project) return
    if (this.portrait && this.entries.has(this.portrait.head.id)) {
      this.helpers.visible = this.shadows.visible = false
      const view=this.portrait
      this.drawStyled(()=>view.render(this),view.head.root)
      return
    }
    this.helpers.visible = !this.clean
    this.grid.visible = this.showGrid
    this.shadows.visible = this.pass !== 'wire' && !this.only
    for (const { mesh, object, offset, radius, opacity } of this.shadowTargets) {
      mesh.visible = object.visible && !!object.parent?.visible
      if (!mesh.visible) continue
      object.localToWorld(mesh.position.copy(offset))
      const height = Math.max(0, mesh.position.y)
      mesh.position.y = .001
      const scale = object.getWorldScale(new T.Vector3())
      mesh.scale.set(radius * Math.abs(scale.x) + height, radius * Math.abs(scale.z) * .84 + height, 1)
      mesh.material.opacity = opacity / (1 + 3 * height)
    }
    const seconds=this.frame/this.project.fps
    for(const asset of this.project.assets) {
      if(asset.kind!=='Avatar')continue
      const rig=this.models.get(asset.id)?.avatar
      if(!rig || !rig.root.visible)continue
      const parameters=this.project.items[asset.id].parameters??{}
      rig.pose(parameters,undefined,undefined,this.timelines.has(asset.id) ? seconds : undefined)
      rig.masksFor(this.renderer,this.camera)
    }
    // The bone overlay is drawn from world matrices before the scene updates them.
    this.skeleton?.root.updateMatrixWorld(true)
    if (!this.clean) this.outline()
    if (this.capped.length) {
      this.world.updateMatrixWorld()
      for (const { cap, mesh } of this.capped) {
        cap.matrix.copy(mesh.matrixWorld)
        cap.visible = mesh.visible
        mesh.traverseAncestors(o => { if (!o.visible) cap.visible = false })
      }
    }
    try {
      for (const { model, springs, profiles } of this.timelines.values())
        if (model.root.visible) springs?.update(seconds*1000, profiles)
      if (this.only) this.silhouette()
      else this.drawStyled(() => this.render(this.camera))
    } finally {
      for (const { springs } of this.timelines.values()) springs?.restore()
    }
    if (!this.clean) this.drawn.forEach(fn => fn())
  }

  /** Draws at another size, without the grid and handles. The viewport comes back afterwards, also when the work takes a while. */
  sized<R>(width: number, height: number, act: () => R): R {
    const back = () => { this.clean = this.busy = false; this.resize(); this.draw() }
    this.clean = this.busy = true
    let later = false
    try {
      this.renderer.setPixelRatio(1)
      this.renderer.setSize(width, height, false)
      this.camera.aspect = width/height
      this.projection()
      const result = act()
      if (result instanceof Promise) { later = true; return result.finally(back) as R }
      return result
    } finally { if (!later) back() }
  }
  png(width: number, height: number) {
    return this.sized(width, height, () => { this.draw(); return this.picture().toDataURL('image/png') })
  }

  /** The frame that was just drawn, with labels if the scene has them. */
  picture() {
    if (!labelled(this.project) || this.portrait) return this.canvas
    const { width, height } = this.canvas, sheet = this.composite ??= document.createElement('canvas')
    if (sheet.width !== width || sheet.height !== height) { sheet.width = width; sheet.height = height }
    const ctx = sheet.getContext('2d')!
    ctx.drawImage(this.canvas, 0, 0)
    drawLabels(ctx, this.project, this.models, this.camera, width, height)
    return sheet
  }

  async exportBodyTake(root:string,options:GLBExportOptions={}) {
    if(!this.models.has(root)||!this.project.items[root]?.bodyTake)throw Error('Select a rig with a saved full-body take.')
    return this.writeGLB(options,root)
  }

  async exportGLB(options:GLBExportOptions={}) {
    if(this.project.assets.some(a=>a.kind==='Avatar'))throw Error('Use .swgstudio for art mesh rigs. GLB cannot preserve their clipping masks and parameter grids.')
    return this.writeGLB(options)
  }

  /** Sample authored spring rigs before cloning for offline cloth or face conversion. */
  private springFrames(signal?: AbortSignal) {
    const frames = new Map<string, number[]>()
    const targets = new Map<T.Object3D, number[]>()
    for (const { id } of this.project.assets) {
      const springs = this.springs(id)
      if (!springs) continue
      for (const bone of springs.bones) targets.set(bone, [])
      for (const { id: key, object } of this.models.get(id)!.entries) {
        const values = targets.get(object)
        if (values) frames.set(key, values)
      }
    }
    if (frames.size) {
      const { frame } = this
      try {
        for (let f = 0; f <= this.project.duration; f++) {
          signal?.throwIfAborted()
          this.seek(f)
          targets.forEach((values, bone) => values.push(...bone.quaternion.toArray()))
        }
      } finally { this.seek(frame) }
    }
    return frames
  }

  private async writeGLB(options: GLBExportOptions, root?: string) {
    if (this.baking || this.exporting) throw Error('Wait for the current export to finish.')
    this.baking = !!options.bakePhysics
    try {
      const { writeGLB } = await import('./glbExport')
      return await this.whole(() => writeGLB(this.project, this.models, this.world, options, root,
        root ? undefined : this.springFrames(options.signal)))
    } finally {
      this.baking = false
    }
  }

  /** Shows the models in one piece with their own materials while a file is written. Cel materials and exploded views only exist for drawing. */
  async whole<R>(act: () => Promise<R>): Promise<R> {
    const { project, pass } = this
    const items = Object.fromEntries(Object.entries(project.items).map(([id, item]) => [id, item.explode ? { ...item, explode: undefined } : item]))
    this.configure({...project,items,environment:{...project.environment,look:'standard'}}, this.selected, 'final', this.tool, this.showRig)
    try {
      await this.settle()
      return await act()
    } finally {
      this.configure(project, this.selected, pass, this.tool, this.showRig)
    }
  }
}
