import * as T from 'three/webgpu'
import { attribute, cameraPosition, cameraProjectionMatrix, float, fwidth, materialColor, max, mix, modelViewMatrix, normalLocal, normalWorld, positionLocal, positionWorld, shadow, smoothstep, step, tangentLocal, texture, uniform, uv, vec2, vec3, vec4, vertexColor } from 'three/tsl'
import { celDefaults, type Project } from './project'

type Surface = T.MeshStandardMaterial | T.MeshBasicMaterial
type Role = { hair: number, skin: number, line: number }

/** Models can paint hair, skin and line weight per vertex in `_CEL`. Others go by material name. */
export function named(name: string): Role {
  return { hair: Number(/hair|lock|fringe|braid/i.test(name)), skin: Number(/skin|face|body|toe|hand/i.test(name)), line: 1 }
}
/** The dark tone of each kind of surface, as shares of its color. Dark tones keep their hue: cloth shifts to violet, hair to wine and skin to rose. */
export const darks = { cloth: [.60, .52, .70], hair: [.60, .42, .52], skin: [.80, .54, .52] } as const

// Outlines need one direction per corner. Split normals at UV seams and hard edges
// would tear the hull open, so average the faces around each position.
export function hullGeometry(source: T.BufferGeometry, wrapped = false) {
  const { position, normal } = source.attributes
  const geometry = new T.BufferGeometry()
  geometry.index = source.index
  Object.assign(geometry.attributes, source.attributes)
  Object.assign(geometry.morphAttributes, source.morphAttributes)
  geometry.morphTargetsRelative = source.morphTargetsRelative
  geometry.groups = source.groups
  geometry.boundingBox = source.boundingBox
  geometry.boundingSphere = source.boundingSphere
  // Directions made for a wrapped texture say nothing about the outline.
  if (!position || !normal || source.attributes.tangent && !wrapped) return geometry
  const corners = new Map<string, number>()
  const slot = new Uint32Array(position.count)
  for (let i = 0; i < position.count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map(v => Math.round(v * 1e5)).join()
    if (!corners.has(key)) corners.set(key, corners.size)
    slot[i] = corners.get(key)!
  }
  const sums = new Float32Array(corners.size * 3)
  const p = [new T.Vector3(), new T.Vector3(), new T.Vector3()]
  const a = new T.Vector3(), b = new T.Vector3(), face = new T.Vector3()
  const count = source.index?.count ?? position.count
  for (let i = 0; i < count; i += 3) {
    const at = [0, 1, 2].map(k => source.index ? source.index.getX(i + k) : i + k)
    at.forEach((v, k) => p[k].fromBufferAttribute(position, v))
    face.subVectors(p[1], p[0]).cross(a.subVectors(p[2], p[0])).normalize()
    for (let k = 0; k < 3; k++) {
      a.subVectors(p[(k + 1) % 3], p[k]); b.subVectors(p[(k + 2) % 3], p[k])
      const angle = a.angleTo(b) || 0
      for (let c = 0; c < 3; c++) sums[slot[at[k]] * 3 + c] += face.getComponent(c) * angle
    }
  }
  const hull = new Float32Array(position.count * 4)
  for (let i = 0; i < position.count; i++) {
    face.fromArray(sums, slot[i] * 3)
    if (face.lengthSq() < 1e-12) face.fromBufferAttribute(normal, i)
    face.normalize().toArray(hull, i * 4)
    hull[i * 4 + 3] = 1
  }
  // Skinning rotates tangents with the surface, which a custom attribute would not get.
  geometry.setAttribute('tangent', new T.BufferAttribute(hull, 4))
  return geometry
}

/**
 * Two flat tones, ink outlines, a hard rim and cut-out highlights.
 * The first light in the project sets the shadow direction and the second sets the rim.
 */
export class Cel {
  private key = new T.DirectionalLight()
  private keyDirection = uniform(new T.Vector3(0, 1, 0))
  private keyColor = uniform(new T.Color())
  private rimDirection = uniform(new T.Vector3(0, 0, -1))
  private rimColor = uniform(new T.Color())
  private ambient = uniform(new T.Color())
  private edge = uniform(0)
  private rim = uniform(1)
  private shine = uniform(1)
  private width = uniform(1)
  private aspect = uniform(1)
  private cast = shadow(this.key, this.key.shadow)
  private materials = new Map<T.Material, { fill: T.MeshBasicNodeMaterial, ink?: T.MeshBasicNodeMaterial, mark: string }>()

  constructor(private renderer: T.WebGPURenderer) {
    const { shadow: map } = this.key
    map.mapSize.set(2048, 2048)
    map.radius = 1.5
    this.key.castShadow = true
  }

  configure(project: Project, lights: T.DirectionalLight[]) {
    const settings = { ...celDefaults, ...project.environment.cel }
    this.edge.value = settings.shadow
    this.rim.value = settings.rim
    this.shine.value = settings.shine
    this.width.value = settings.outline
    const { preset, exposure } = project.environment
    this.ambient.value.set(preset === 'Golden Hour' ? 0xffd9b8 : preset === 'Moonlight' ? 0x9db4ff : 0xffffff)
    this.lights = lights
    this.exposure = exposure
  }
  private lights: T.DirectionalLight[] = []
  private exposure = 1

  /** Follow keyed lights and fit the shadow map around the visible scene. */
  update(bounds: T.Box3, aspect: number) {
    const [key, rim] = this.lights.filter(l => l.visible)
    const direction = this.keyDirection.value
    if (key) direction.copy(key.getWorldPosition(new T.Vector3())).sub(key.target.getWorldPosition(new T.Vector3())).normalize()
    if (!key || !direction.lengthSq()) direction.set(-.36, .72, .6).normalize()
    // The starter key light at 1.65 leaves the painted colors unchanged.
    this.keyColor.value.set(key?.color ?? 0xffffff).multiplyScalar(this.exposure * (key?.intensity ?? 1.65) / 1.65)
    if (rim) this.rimDirection.value.copy(rim.getWorldPosition(new T.Vector3())).normalize()
    this.rimColor.value.set(rim?.color ?? 0xffffff).multiplyScalar(rim ? Math.min(1.5, rim.intensity / 2.4) : 0)
    this.aspect.value = aspect
    const sphere = bounds.getBoundingSphere(new T.Sphere())
    const radius = Math.max(.01, sphere.radius)
    this.key.target.position.copy(sphere.center)
    this.key.position.copy(direction).multiplyScalar(radius * 2).add(sphere.center)
    this.key.updateMatrixWorld()
    this.key.target.updateMatrixWorld()
    const { camera, normalBias } = this.key.shadow
    Object.assign(camera, { left: -radius, right: radius, top: radius, bottom: -radius, near: radius * .5, far: radius * 3.5 })
    camera.updateProjectionMatrix()
    if (normalBias !== radius * .008) this.key.shadow.normalBias = radius * .008
    this.key.shadow.bias = -.0006
  }

  fill(source: T.Material, geometry: T.BufferGeometry) { return this.materialsFor(source, geometry)?.fill }

  private materialsFor(source: T.Material, geometry: T.BufferGeometry) {
    if (!(source instanceof T.MeshStandardMaterial)) return
    let pair = this.materials.get(source)
    // A material that got other textures or became see-through needs new shaders.
    const mark = [source.map, source.metalnessMap, source.roughnessMap].map(t => t?.uuid).join() + source.transparent + source.vertexColors + source.opacity + source.alphaTest + source.side + JSON.stringify([source.userData.shade, source.userData.near, source.userData.calm, source.userData.flat, source.userData.profile, !!geometry.attributes._cel])
    if (pair && pair.mark !== mark) { pair.fill.dispose(); pair.ink?.dispose(); pair = undefined }
    if (!pair) {
      if (!this.materials.has(source)) source.addEventListener('dispose', () => {
        const last = this.materials.get(source)
        last?.fill.dispose(); last?.ink?.dispose()
        this.materials.delete(source)
      })
      pair = { ...this.build(source, geometry), mark }
      this.materials.set(source, pair)
    }
    pair.fill.color.copy(source.color)
    pair.ink?.color.copy(source.color)
    pair.fill.userData.metalness.value = source.metalness
    pair.fill.userData.roughness.value = source.roughness
    return pair
  }

  private build(source: T.MeshStandardMaterial, geometry: T.BufferGeometry) {
    const role = named(source.name)
    const painted = geometry.attributes._cel ? attribute('_cel', 'vec4') : vec4(role.hair, role.skin, role.line, 0)
    const [hair, skin, line] = [painted.x, painted.y, painted.z]
    // A material can ask to be drawn in its own colors wherever the light is, as the eyes and lash lines of an anime face do.
    const flat = float(source.userData.flat ? 1 : 0)
    const material = () => {
      const m = new T.MeshBasicNodeMaterial({ color: source.color, map: source.map, transparent: source.transparent,
        opacity: source.opacity, alphaTest: source.alphaTest, side: source.side, depthWrite: source.depthWrite })
      m.fog = false
      m.toneMapped = false
      return m
    }
    const paint = source.vertexColors && geometry.attributes.color ? materialColor.rgb.mul(vertexColor().rgb) : materialColor.rgb

    const fill = material()
    const metalness = uniform(source.metalness), roughness = uniform(source.roughness)
    Object.assign(fill.userData, { metalness, roughness })
    const metal = source.metalnessMap ? texture(source.metalnessMap).b.mul(metalness) : metalness
    const rough = source.roughnessMap ? texture(source.roughnessMap).g.mul(roughness) : roughness
    const n = normalWorld, v = cameraPosition.sub(positionWorld).normalize(), l = this.keyDirection
    // Anti-alias the boundary over a pixel without turning it back into a gradient.
    const cut = (value: any, at: any) => { const w = max(fwidth(value).mul(.75), .004); return smoothstep(float(at).sub(w), float(at).add(w), value) }
    // Shadows can be looked up a little way toward the light, which skips whatever is nearer than that.
    // A patch of the picture can ask for more, as an anime face does: its own nose and lips would blot the cheeks.
    const near = source.userData.near as number | undefined, calm = source.userData.calm as { at: [number, number], reach: [number, number], depth: number } | undefined
    if (near || calm) fill.receivedShadowPositionNode = positionWorld.add(l.mul(!calm ? near!
      : smoothstep(.9, 1.3, uv().sub(vec2(...calm.at)).div(vec2(...calm.reach)).length()).oneMinus().mul(calm.depth).add(near ?? 0)))
    const lit = max(cut(n.dot(l), this.edge.sub(skin.mul(.08))).mul(smoothstep(.35, .65, this.cast as any)), flat)
    // A material can bring its own dark tone, as anime skin does: its shade is light and rosy.
    const tint = source.userData.shade ? vec3(...source.userData.shade as [number, number, number])
      : mix(mix(vec3(...darks.cloth), vec3(...darks.hair), hair), vec3(...darks.skin), skin.mul(hair.oneMinus()))
    const shade = paint.mul(tint).mul(this.ambient)
    let tone: any = mix(shade, paint.mul(this.keyColor), lit)
    const half = l.add(v).normalize()
    const metallic = smoothstep(.12, .3, metal).mul(hair.oneMinus())
    const gloss = max(metallic, step(rough, .4)).mul(hair.oneMinus()).mul(skin.oneMinus()).mul(flat.oneMinus())
    tone = mix(tone, paint.mul(1.45).add(.22), cut(n.dot(half), .93).mul(gloss).mul(lit).mul(this.shine.min(1)))
    // A jagged ring around the head stays level as the camera moves.
    const around = n.x.atan(n.z)
    const jag = around.mul(9).fract().sub(.5).abs().mul(.16).add(around.mul(23).fract().sub(.5).abs().mul(.08))
    const ring = n.y.add(jag)
    const band = cut(ring, .52).mul(cut(ring, .66).oneMinus()).mul(cut(n.dot(v), .35))
    tone = mix(tone, paint.mul(1.5).add(vec3(.2, .13, .12)), band.mul(hair).mul(lit).mul(this.shine).mul(.75).min(1))
    const facing = n.dot(v).oneMinus()
    const edge = cut(facing, .68).mul(cut(n.dot(this.rimDirection), .12))
    tone = tone.add(this.rimColor.mul(edge).mul(this.rim).mul(flat.oneMinus()).mul(paint.mul(.55).add(.13)))
    // Not colorNode: the depth pass evaluates that, and it would sample the map being drawn.
    fill.outputNode = vec4(tone, source.transparent && source.map ? texture(source.map).a.mul(source.opacity) : source.opacity)
    // Flat parts are drawn onto a face, and get no line of their own.
    if (source.transparent || source.userData.flat) return { fill }

    const ink = material()
    ink.side = T.BackSide
    ink.colorNode = vec4(paint.mul(paint).mul(.34).add(paint.mul(.06)), 1)
    const place = modelViewMatrix.mul(vec4(positionLocal, 1)), out = modelViewMatrix.mul(vec4(geometry.attributes.tangent ? tangentLocal : normalLocal, 0))
    const clip = cameraProjectionMatrix.mul(place), direction = cameraProjectionMatrix.mul(out)
    const screen = direction.xy.mul(vec2(this.aspect, 1))
    const unit = screen.div(max(screen.length(), .0001)).div(vec2(this.aspect, 1))
    // A material can mark vertices in the fourth number of `_cel` that are outlined only where the surface is seen edge-on.
    // An anime face does: it has no lines beside the nose or around the lips, yet its profile needs one along them.
    const edgeOn = source.userData.profile ? painted.w.mul(smoothstep(.25, .6, out.xyz.normalize().dot(place.xyz.normalize()).abs())).oneMinus() : float(1)
    // Pixels at 1080p. Lines thin out with distance so a full figure does not clog.
    const pixels = this.width.mul(line).mul(edgeOn).mul(float(2.4).div(clip.w).clamp(.55, 1.5)).mul(2 / 1080)
    ink.vertexNode = vec4(clip.xy.add(unit.mul(pixels).mul(clip.w)), clip.z.add(clip.w.mul(.00004)), clip.w)
    return { fill, ink }
  }

  /** Draw the hull along with each surface, leaving the scene graph and exports untouched. */
  render(scene: T.Scene, camera: T.Camera) {
    const { renderer } = this
    const inks = new Map([...this.materials.values()].map(p => [p.fill as T.Material, p.ink]))
    const previous = renderer.getRenderObjectFunction()
    const enabled = renderer.shadowMap.enabled
    renderer.shadowMap.enabled = true
    renderer.setRenderObjectFunction((object: any, s: any, c: any, geometry: any, material: any, ...rest: any[]) => {
      const draw = renderer.renderObject.bind(renderer) as any
      draw(object, s, c, geometry, material, ...rest)
      const ink = inks.get(material)
      if (ink && this.width.value > 0) draw(object, s, c, geometry, ink, ...rest)
    })
    try { renderer.render(scene, camera) }
    finally {
      renderer.setRenderObjectFunction(previous as any)
      renderer.shadowMap.enabled = enabled
    }
  }
}
