import * as T from 'three'
import type { Human, Part } from './human'
import { loadHuman } from './human'
import { faceShapes, shapeGroups, type Recipe } from './recipe'
import { normals, Tailor, type Piece, type Vec } from './garments'
import { Stylist } from './hair'
import { Locks } from './locks'
import { Anime, slender, type Fit } from './anime'
import { paintEye, paintFace, paintIris, paintLashes, paintSkin, paintStrands } from './paint'
import { rebase } from '../material/looks'

/** Mesh order is part of the project format. Saved items refer to meshes by position. */
const slots = ['Skin', 'Eyes', 'Teeth', 'Lashes', 'Hair', 'Base layer', 'Top', 'Bottom', 'Shoes', 'Soles'] as const
export type Slot = typeof slots[number]
export const colors: Record<Slot, [color: string, roughness: number]> = {
  Skin: ['#dba284', .55], Eyes: ['#ffffff', .12], Teeth: ['#ffffff', .3], Lashes: ['#1c1413', .8], Hair: ['#4a2f22', .5],
  'Base layer': ['#3b3d47', .8], Top: ['#e9e6df', .88], Bottom: ['#39465e', .85], Shoes: ['#f0efec', .6], Soles: ['#d9d6cf', .7],
}

/** The dark tones of an anime character under toon shading, as shares of each color: light and rosy on skin, deeper on hair, cool on cloth. */
export const shades = { skin: [.93, .74, .72], hair: [.8, .66, .72], cloth: [.76, .7, .82] }

type Tools = { human: Human, tailor: Tailor, stylist: Stylist, locks: Locks, anime: Anime, strands: HTMLCanvasElement }
let tools: Tools | undefined
export async function loadCharacters() {
  if (!tools) {
    const human = await loadHuman()
    const stylist = new Stylist(human)
    tools ??= { human, tailor: new Tailor(human), stylist, locks: new Locks(human, stylist), anime: new Anime(human), strands: paintStrands() }
  }
  return tools
}

/** Sliders that move only the face, so clothes and sometimes hair can stay as they are. */
const keys = (...groups: string[]) => groups.flatMap(name => shapeGroups[name].map(c => c.key))
const features = new Set(keys('Eyes', 'Nose', 'Mouth')), above = new Set([...features, ...keys('Head', 'Ears'), ...faceShapes.map(c => c.key)])

export class Character {
  readonly root = new T.Group()
  readonly bones: T.Bone[]
  recipe!: Recipe
  /** Local bone positions in the rest pose. */
  joints: Vec[] = []
  /** Called after a mesh gets new geometry, so cached render variants can be dropped. */
  changed?: (mesh: T.Mesh) => void
  /** The material a part was made with. A look can draw the part with another one, and a change of style belongs on its own. */
  surface?: (mesh: T.Mesh) => T.Material | T.Material[] | undefined
  private meshes: Record<Slot, T.SkinnedMesh<T.BufferGeometry, T.MeshStandardMaterial>>
  private skeleton: T.Skeleton
  private skin = new T.CanvasTexture(document.createElement('canvas'))
  private iris = new T.CanvasTexture(document.createElement('canvas'))
  /** Per part: the corners it draws, its triangles, and where each vertex of the base mesh ended up. */
  private lashSheet: T.CanvasTexture
  private strandSheet: T.CanvasTexture
  private corners = new Map<Part, { ids: Uint32Array, index: Uint32Array, places: Map<number, number[]> }>()
  private bodyIndex: Uint32Array

  static async create(recipe: Recipe) { return new Character(await loadCharacters(), recipe) }

  private constructor(private tools: Tools, recipe: Recipe) {
    const { human } = tools
    this.bones = human.bones.map(([name]) => Object.assign(new T.Bone(), { name }))
    human.bones.forEach(([, parent], i) => (parent < 0 ? this.root : this.bones[parent]).add(this.bones[i]))
    this.skeleton = new T.Skeleton(this.bones, this.bones.map(() => new T.Matrix4()))
    for (const texture of [this.skin, this.iris]) texture.colorSpace = T.SRGBColorSpace
    this.skin.anisotropy = 8
    this.skin.wrapS = T.RepeatWrapping
    const strands = this.strandSheet = new T.CanvasTexture(tools.strands)
    strands.colorSpace = T.SRGBColorSpace
    strands.anisotropy = 4
    // glTF images start at the top. The strand sheet does too, so roots stay solid after export.
    strands.flipY = false
    const lashes = this.lashSheet = new T.CanvasTexture(paintLashes())
    lashes.colorSpace = T.SRGBColorSpace
    this.meshes = Object.fromEntries(slots.map(name => {
      const [color, roughness] = colors[name]
      const material = new T.MeshStandardMaterial({ name, color, roughness, metalness: 0 })
      if (name === 'Skin') material.map = this.skin
      if (name === 'Eyes') material.map = this.iris
      if (name === 'Teeth') material.vertexColors = true
      if (name === 'Lashes') Object.assign(material, { map: lashes, alphaTest: .4 })
      if (name === 'Hair') Object.assign(material, { map: strands, vertexColors: true, alphaTest: .45, side: T.DoubleSide })
      if (['Base layer', 'Top', 'Bottom', 'Lashes'].includes(name)) material.side = T.DoubleSide
      material.userData.slot = name
      const mesh = new T.SkinnedMesh(blank(), material)
      mesh.name = name
      mesh.frustumCulled = false
      mesh.bind(this.skeleton, new T.Matrix4())
      this.root.add(mesh)
      return [name, mesh]
    })) as typeof this.meshes
    for (const part of ['body', 'teeth', 'lashes'] as const) {
      const triangles = human.triangles(part), local = new Map<number, number>(), ids: number[] = []
      const index = Uint32Array.from(triangles, corner => {
        if (!local.has(corner)) { local.set(corner, ids.length); ids.push(corner) }
        return local.get(corner)!
      })
      const places = new Map<number, number[]>()
      ids.forEach((corner, i) => { const v = human.vertex[corner]; if (!places.has(v)) places.set(v, []); places.get(v)!.push(i) })
      this.corners.set(part, { ids: Uint32Array.from(ids), index, places })
    }
    this.bodyIndex = Uint32Array.from((['body', 'suit'] as Part[]).flatMap(part => Array.from(human.triangles(part), corner => human.vertex[corner])))
    for (const [name, part] of [['Skin', 'body'], ['Teeth', 'teeth'], ['Lashes', 'lashes']] as const) this.fixed(name, part)
    this.apply(recipe)
  }

  /** Meshes that keep their topology. Only their positions change afterwards. */
  private fixed(name: Slot, part: Part) {
    const { human } = this.tools, { ids, index } = this.corners.get(part)!, count = ids.length
    const geometry = new T.BufferGeometry(), uv = new Float32Array(count * 2), bone = new Uint16Array(count * 4), weight = new Float32Array(count * 4)
    const total = human.uv.length / 2
    ids.forEach((corner, i) => {
      const v = human.vertex[corner]
      uv[i * 2] = human.uv[corner]; uv[i * 2 + 1] = human.uv[total + corner]
      for (let k = 0; k < 4; k++) { bone[i * 4 + k] = human.bone[v * 4 + k]; weight[i * 4 + k] = human.weight[v * 4 + k] / 255 }
    })
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(count * 3), 3))
    geometry.setAttribute('normal', new T.BufferAttribute(new Float32Array(count * 3), 3))
    geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
    geometry.setAttribute('skinIndex', new T.BufferAttribute(bone, 4))
    geometry.setAttribute('skinWeight', new T.BufferAttribute(weight, 4))
    if (part === 'teeth') geometry.setAttribute('color', new T.BufferAttribute(new Float32Array(count * 3), 3))
    geometry.morphTargetsRelative = true
    geometry.morphAttributes.position = [...human.faces.keys()].map(name => {
      const attribute = new T.BufferAttribute(new Float32Array(count * 3), 3)
      attribute.name = name
      return attribute
    })
    geometry.setIndex(new T.BufferAttribute(index.slice(), 1))
    this.swap(name, geometry)
    this.morphs(name)
  }
  /** Fills in the face shapes. On an anime head each one goes through the same reshaping as the skin it moves. */
  private expressions(fit?: Fit) {
    const { human } = this.tools, raw = this.raw!
    for (const [name, part] of [['Skin', 'body'], ['Teeth', 'teeth'], ['Lashes', 'lashes']] as const) {
      // Anime lashes are made anew for each shape.
      if (fit && part === 'lashes') continue
      const { places } = this.corners.get(part)!, { geometry } = this.meshes[name]
      ;[...human.faces.values()].forEach((delta, t) => {
        const values = geometry.morphAttributes.position![t].array
        delta.ids.forEach((v, i) => {
          const corners = places.get(v)
          if (!corners) return
          let d = human.reach(delta, i)
          if (fit) d = fit.carry(v, raw, d)
          for (const corner of corners) values.set(d, corner * 3)
        })
      })
      // The renderer packs shapes once per geometry, so changed shapes need a new one.
      this.swap(name, renewed(geometry))
    }
  }
  private morphs(name: Slot) {
    const mesh = this.meshes[name]
    mesh.updateMorphTargets()
  }

  private eyes() {
    const { human } = this.tools, head = human.bones.findIndex(([name]) => name === 'head')
    const sphere = new T.SphereGeometry(1, 28, 20).rotateX(Math.PI / 2), count = sphere.attributes.position.count
    const geometry = new T.BufferGeometry(), at = sphere.attributes.position
    const uv = new Float32Array(count * 4), bone = new Uint16Array(count * 8), weight = new Float32Array(count * 8)
    for (let i = 0; i < count * 2; i++) {
      const k = i % count, x = at.getX(k), y = at.getY(k), z = at.getZ(k)
      // Polar projection from the front, so the iris stays round.
      const reach = Math.acos(Math.min(1, Math.max(-1, z))) / Math.PI, flat = Math.hypot(x, y) || 1
      uv[i * 2] = .5 + x / flat * reach; uv[i * 2 + 1] = .5 + y / flat * reach
      bone[i * 4] = head; weight[i * 4] = 1
    }
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(count * 6), 3))
    geometry.setAttribute('normal', new T.BufferAttribute(Float32Array.from([...sphere.attributes.normal.array, ...sphere.attributes.normal.array]), 3))
    geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
    geometry.setAttribute('skinIndex', new T.BufferAttribute(bone, 4))
    geometry.setAttribute('skinWeight', new T.BufferAttribute(weight, 4))
    geometry.setIndex([...sphere.index!.array, ...Array.from(sphere.index!.array, i => i + count)])
    geometry.morphTargetsRelative = true
    const names = ['Left', 'Right'].flatMap(side => ['Up', 'Down', 'In', 'Out'].map(way => ({ side, way })))
    geometry.morphAttributes.position = names.map(({ side, way }) => {
      const attribute = new T.BufferAttribute(new Float32Array(count * 6), 3)
      attribute.name = 'eyeLook' + way + side
      return attribute
    })
    this.swap('Eyes', geometry)
    this.morphs('Eyes')
    this.ball = Float32Array.from(at.array)
    sphere.dispose()
  }
  private ball!: Float32Array

  private swap(name: Slot, geometry: T.BufferGeometry) {
    const mesh = this.meshes[name]
    this.changed?.(mesh)
    if (mesh.geometry !== geometry) mesh.geometry.dispose()
    mesh.geometry = geometry
    // Three measures them again when they are null.
    for (const holder of [mesh, geometry]) Object.assign(holder, { boundingBox: null, boundingSphere: null })
  }

  /** Rebuilds only what differs from the current recipe. */
  apply(recipe: Recipe) {
    const old = this.recipe as Recipe | undefined, { human, tailor, stylist, locks } = this.tools
    if (old === recipe) return
    this.recipe = recipe
    const { outfit, paint } = recipe, anime = recipe.style === 'anime', restyled = !old || (old.style === 'anime') !== anime
    if (restyled) this.restyle(anime)
    if (old?.paint !== paint || restyled) {
      if (anime) paintFace(human, paint, this.skin.image as HTMLCanvasElement, this.tools.anime.marks)
      else paintSkin(human, paint, this.skin.image as HTMLCanvasElement)
      if (restyled || old?.paint.eyes !== paint.eyes) (anime ? paintIris : paintEye)(paint.eyes, this.iris.image as HTMLCanvasElement)
      this.skin.needsUpdate = this.iris.needsUpdate = true
    }
    const reshaped = restyled || old?.body !== recipe.body || old?.shape !== recipe.shape || old?.outfit.shoes !== outfit.shoes
    if (reshaped) this.reshape(recipe)
    const moved = Object.keys({ ...old?.shape, ...recipe.shape }).filter(key => old?.shape[key] !== recipe.shape[key])
    // An anime body is slimmer and its head larger, so nothing made for the other style fits.
    const local = !!old && !restyled && old.body === recipe.body && old.outfit.shoes === outfit.shoes
    const refit = reshaped && !(local && moved.every(key => above.has(key))), regrow = reshaped && !(local && moved.every(key => features.has(key)))
    const body = this.positions!, normal = this.normals!
    if (refit || old?.outfit !== outfit) {
      const same = (keys: (keyof typeof outfit)[]) => !refit && keys.every(key => old?.outfit[key] === outfit[key])
      if (refit) this.dress('Base layer', tailor.make('base', outfit, body, normal))
      if (!same(['top', 'sleeve', 'topLength', 'topEase', 'neckline'])) this.dress('Top', tailor.make(outfit.top, outfit, body, normal))
      if (!same(['bottom', 'bottomLength', 'bottomEase', 'flare'])) this.dress('Bottom', tailor.make(outfit.bottom, outfit, body, normal))
      if (!same(['shoes'])) {
        const shoes = tailor.make(outfit.shoes, outfit, body, normal)
        this.dress('Shoes', shoes)
        this.dress('Soles', tailor.soles(outfit.shoes, outfit, shoes, body))
      }
      this.conceal(recipe)
    }
    if (regrow || old?.hair !== recipe.hair) this.dress('Hair', (anime ? locks : stylist).make(recipe.hair, body, normal))
  }
  /** Lifelike and anime characters use different eyes, lashes and hair. */
  /**
   * The front of the face in the skin picture, from the brows to under the mouth. Only what is a hand's width away shades it,
   * so the nose throws no blot on the cheek, while the chin still shades the neck and the hair still shades the forehead.
   */
  private calm() {
    const { rims, lips, nose } = this.tools.anime.marks, lids = rims.flatMap(rim => [...rim.upper, ...rim.lower])
    const mean = (points: [number, number][]) => points.reduce((sum, p) => sum + p[1], 0) / points.length
    const eyes = mean(lids), mouth = mean(lips), wide = Math.max(...lids.map(p => Math.abs(p[0] - nose[0])))
    return { at: [nose[0], (eyes + mouth) / 2], reach: [wide * 1.9, Math.abs(eyes - mouth) * .8], depth: .08 }
  }
  private restyle(anime: boolean) {
    const of = (slot: Slot) => [this.surface?.(this.meshes[slot]) ?? this.meshes[slot].material].flat()[0]
    const [Eyes, Lashes, Hair, Skin, Teeth] = (['Eyes', 'Lashes', 'Hair', 'Skin', 'Teeth'] as const).map(of)
    for (const slot of slots) if (slot !== 'Eyes' && slot !== 'Lashes' && slot !== 'Teeth')
      of(slot).userData.shade = anime ? shades[slot === 'Skin' ? 'skin' : slot === 'Hair' ? 'hair' : 'cloth'] : undefined
    Eyes.userData.flat = Lashes.userData.flat = Teeth.userData.flat = anime || undefined
    this.tint(anime)
    // Lashes and the hair's edge lie on the skin. Only what is further away than this shades it.
    Skin.userData.near = anime ? .006 : undefined
    Skin.userData.calm = anime ? this.calm() : undefined
    Skin.userData.profile = anime || undefined
    rebase(Lashes, { map: anime ? null : this.lashSheet, alphaTest: anime ? 0 : .4 })
    // Lifelike hair is thin strips with strands painted on them. Anime locks are solid shapes in one color.
    rebase(Hair, { map: anime ? null : this.strandSheet, alphaTest: anime ? 0 : .45, side: anime ? T.FrontSide : T.DoubleSide })
    if (anime) return
    this.eyes()
    this.fixed('Lashes', 'lashes')
  }
  /**
   * The tongue sits behind the teeth in one mesh. Color tells them apart. Lifelike teeth are dim, as the inside of a mouth is.
   * Anime ones are drawn as they are, wherever the light is.
   */
  private tint(anime: boolean) {
    const { ids } = this.corners.get('teeth')!, { color } = this.meshes.Teeth.geometry.attributes, [, tongue] = split(this.tools.human, ids)
    const [teeth, red] = anime ? [[1, .97, .95], [.86, .36, .38]] : [[.4, .36, .3], [.55, .13, .14]]
    ids.forEach((_, i) => (color.array as Float32Array).set(tongue.has(i) ? red : teeth, i * 3))
    color.needsUpdate = true
  }
  private positions?: Float32Array
  private normals?: Float32Array
  /** The lifelike body an anime one was made from. Face shapes are measured on it. */
  private raw?: Float32Array
  /** Which head the face shapes were last made for. */
  private shaped?: boolean

  private reshape(recipe: Recipe) {
    const { human, anime } = this.tools, stylized = recipe.style === 'anime'
    const body = stylized ? human.shape(...slender(recipe.body, recipe.shape)) : human.shape(recipe.body, recipe.shape)
    const fit = stylized ? anime.fit(body) : undefined
    if (fit) {
      this.raw = body.slice()
      for (let i = 0; i < body.length; i += 3) body.set(fit.move(body[i], body[i + 1], body[i + 2]), i)
      fit.tuck(body)
    }
    const lift = { none: 0, sneakers: .024, boots: .024 }[recipe.outfit.shoes]
    let ground = Infinity
    for (const v of this.bodyIndex) ground = Math.min(ground, body[v * 3 + 1])
    for (let i = 1; i < body.length; i += 3) body[i] += lift - ground
    this.positions = body
    this.normals = normals(body, this.bodyIndex)
    // Clothes and hair are fitted to the real surface. Only the skin is drawn with evened-out shading.
    const shading = fit ? fit.normals(body, this.normals) : this.normals
    // Joints sit at measured points inside the body, so the rig always fits.
    const joints = human.bones.map(([name, parent]) => parent < 0 ? [0, 0, 0] as Vec : human.point(body, name))
    human.bones.forEach(([, parent], i) => {
      const from = parent < 0 ? [0, 0, 0] : joints[parent]
      this.joints[i] = joints[i].map((v, c) => v - from[c]) as Vec
      this.bones[i].position.fromArray(this.joints[i])
      this.skeleton.boneInverses[i].makeTranslation(-joints[i][0], -joints[i][1], -joints[i][2])
    })
    for (const [name, part] of [['Skin', 'body'], ['Teeth', 'teeth'], ['Lashes', 'lashes']] as const) {
      if (fit && part === 'lashes') continue
      const { ids, index } = this.corners.get(part)!, { geometry } = this.meshes[name]
      const { position, normal } = geometry.attributes
      ids.forEach((corner, i) => { const v = human.vertex[corner] * 3; for (let c = 0; c < 3; c++) position.array[i * 3 + c] = body[v + c] - (part === 'teeth' && c === 2 ? .005 : 0) })
      if (part === 'body') {
        ids.forEach((corner, i) => { const v = human.vertex[corner] * 3; for (let c = 0; c < 3; c++) normal.array[i * 3 + c] = shading[v + c] })
        // Toon shading reads these per vertex: hair, skin, line weight, and whether the line is for profiles only.
        const lines = fit?.lines(this.normals)
        if (lines) {
          const cel = new Float32Array(ids.length * 4)
          ids.forEach((corner, i) => { const v = human.vertex[corner] * 2; cel.set([0, 1, lines[v], lines[v + 1]], i * 4) })
          geometry.setAttribute('_cel', new T.BufferAttribute(cel, 4))
        } else geometry.deleteAttribute('_cel')
      } else normal.array.set(normals(position.array as Float32Array, index))
      position.needsUpdate = normal.needsUpdate = true
      this.swap(name, geometry)
    }
    if (fit || this.shaped !== false) this.expressions(fit)
    this.shaped = !!fit
    if (fit) { this.lashes(fit); return this.irises(fit, lift - ground) }
    const { geometry } = this.meshes.Eyes, { position } = geometry.attributes, count = this.ball.length / 3
    const eyeVertices = [...new Set(Array.from(human.triangles('eyes'), corner => human.vertex[corner]))]
    ;(['l', 'r'] as const).forEach((side, k) => {
      const center = human.point(body, 'eye_' + side), own = eyeVertices.filter(v => human.rest[v * 3] * (k ? -1 : 1) > 0)
      const sizes = own.map(v => Math.hypot(...center.map((c, i) => body[v * 3 + i] - c))).sort((a, b) => a - b)
      const radius = sizes[sizes.length >> 1]
      const start = k * count, turn = new T.Matrix4(), p = new T.Vector3()
      for (let i = 0; i < this.ball.length; i++) position.array[start * 3 + i] = center[i % 3] + this.ball[i] * radius
      const moves = geometry.morphAttributes.position!.slice(k * 4, k * 4 + 4), inward = k ? 1 : -1
      ;[[-.42, 0], [.5, 0], [0, .6 * inward], [0, -.6 * inward]].forEach(([x, y], n) => {
        turn.makeRotationFromEuler(new T.Euler(x, y, 0))
        for (let i = 0; i < count; i++) {
          p.fromArray(this.ball, i * 3).applyMatrix4(turn).multiplyScalar(radius)
          for (let c = 0; c < 3; c++) moves[n].array[(start + i) * 3 + c] = p.getComponent(c) - this.ball[i * 3 + c] * radius
        }
      })
    })
    position.needsUpdate = true
    this.swap('Eyes', geometry)
  }

  /** Anime lash lines ride on the lid edges, so they take every face shape from the skin under them. */
  private lashes(fit: Fit) {
    const { human } = this.tools, head = human.bones.findIndex(([name]) => name === 'head')
    const { position, index, rides } = fit.lashes(this.positions!), count = rides.length
    const { places } = this.corners.get('body')!, geometry = new T.BufferGeometry()
    const bone = new Uint16Array(count * 4), weight = new Float32Array(count * 4), normal = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) { bone[i * 4] = head; weight[i * 4] = 1; normal[i * 3 + 2] = 1 }
    geometry.setAttribute('position', new T.BufferAttribute(position, 3))
    geometry.setAttribute('normal', new T.BufferAttribute(normal, 3))
    geometry.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2))
    geometry.setAttribute('skinIndex', new T.BufferAttribute(bone, 4))
    geometry.setAttribute('skinWeight', new T.BufferAttribute(weight, 4))
    geometry.setIndex(new T.BufferAttribute(index, 1))
    geometry.morphTargetsRelative = true
    geometry.morphAttributes.position = this.meshes.Skin.geometry.morphAttributes.position!.map(shape => {
      const values = new Float32Array(count * 3), from = shape.array
      rides.forEach(({ a, b, t }, i) => {
        const p = places.get(a)![0] * 3, q = places.get(b)![0] * 3
        for (let c = 0; c < 3; c++) values[i * 3 + c] = from[p + c] + (from[q + c] - from[p + c]) * t
      })
      const attribute = new T.BufferAttribute(values, 3)
      attribute.name = shape.name
      return attribute
    })
    this.swap('Lashes', geometry)
    this.morphs('Lashes')
  }

  /**
   * Anime eyes are two flat layers instead of a ball: the white, shaped like the front of the eyeball the lids rest on,
   * and an iris that slides over it to look around.
   */
  private irises(fit: Fit, rise: number) {
    const { human } = this.tools, head = human.bones.findIndex(([name]) => name === 'head'), { iris } = fit
    const rings = 9, around = 28, bands = 4, turns = 40, each = 1 + rings * around + 1 + bands * turns
    const position = new Float32Array(each * 6), uv = new Float32Array(each * 4), index: number[] = []
    const looks = ['Left', 'Right'].flatMap(side => ['Up', 'Down', 'In', 'Out'].map(way => {
      const attribute = new T.BufferAttribute(new Float32Array(each * 6), 3)
      attribute.name = 'eyeLook' + way + side
      return attribute
    }))
    ;[1, -1].forEach((side, k) => {
      const start = k * each
      let at = start
      const put = (p: Vec, s: number, t: number) => { position.set([p[0], p[1] + rise, p[2]], at * 3); uv.set([s, t], at * 2); return at++ }
      const fan = (center: number, first: number, count: number, steps: number) => {
        const corner = (ring: number, step: number) => first + ring * steps + step % steps
        // Mirroring the right eye turns its triangles around.
        const add = (a: number, b: number, c: number) => index.push(a, side > 0 ? b : c, side > 0 ? c : b)
        for (let step = 0; step < steps; step++) {
          add(center, corner(0, step), corner(0, step + 1))
          for (let ring = 1; ring < count; ring++) {
            add(corner(ring - 1, step), corner(ring, step), corner(ring, step + 1))
            add(corner(ring - 1, step), corner(ring, step + 1), corner(ring - 1, step + 1))
          }
        }
      }
      const white = put(fit.onBall(side, 0, 0), .25, .5)
      for (let ring = 1; ring <= rings; ring++) for (let step = 0; step < around; step++) {
        const away = ring / rings, angle = step / around * Math.PI * 2
        put(fit.onBall(side, away * 1.5, angle), .25 + side * Math.cos(angle) * away * .24, .5 + Math.sin(angle) * away * .48)
      }
      fan(white, white + 1, rings, around)
      // The iris floats a hair above the white, so the two never flicker.
      const spot = (x: number, y: number, dx = 0, dy = 0) => fit.onEye(side, iris.x + dx + x * iris.width, iris.y + dy + y * iris.height, .06)
      // How far a look to each side carries the iris, as shares of its size.
      const shifts = [[0, .28 * iris.height], [0, -.33 * iris.height], [-.51 * iris.width, 0], [.51 * iris.width, 0]], first = at
      for (let ring = 0; ring <= bands; ring++) for (let step = 0; step < (ring ? turns : 1); step++) {
        const away = ring / bands, angle = step / turns * Math.PI * 2, x = Math.cos(angle) * away, y = Math.sin(angle) * away
        const home = spot(x, y), id = put(home, .75 + side * x * .24, .5 + y * .48)
        shifts.forEach(([dx, dy], n) => { const p = spot(x, y, dx, dy); looks[k * 4 + n].array.set([p[0] - home[0], p[1] - home[1], p[2] - home[2]], id * 3) })
      }
      fan(first, first + 1, bands, turns)
    })
    const geometry = new T.BufferGeometry(), count = each * 2
    const bone = new Uint16Array(count * 4).fill(0), weight = new Float32Array(count * 4), normal = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) { bone[i * 4] = head; weight[i * 4] = 1; normal[i * 3 + 2] = 1 }
    geometry.setAttribute('position', new T.BufferAttribute(position, 3))
    geometry.setAttribute('normal', new T.BufferAttribute(normal, 3))
    geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
    geometry.setAttribute('skinIndex', new T.BufferAttribute(bone, 4))
    geometry.setAttribute('skinWeight', new T.BufferAttribute(weight, 4))
    geometry.setIndex(index)
    geometry.morphTargetsRelative = true
    geometry.morphAttributes.position = looks
    this.swap('Eyes', geometry)
    this.morphs('Eyes')
  }

  private dress(name: Slot, piece: (Piece & { uv?: Float32Array, color?: Float32Array }) | undefined) {
    if (!piece) return this.swap(name, blank())
    const geometry = new T.BufferGeometry()
    const put = (key: string, values: Float32Array | Uint16Array, size: number) => geometry.setAttribute(key, new T.BufferAttribute(values, size))
    put('position', piece.position, 3); put('normal', piece.normal, 3); put('skinIndex', piece.bone, 4); put('skinWeight', piece.weight, 4)
    if (piece.uv) put('uv', piece.uv, 2)
    if (piece.color) put('color', piece.color, 3)
    geometry.setIndex(new T.BufferAttribute(piece.index, 1))
    this.swap(name, geometry)
  }

  /** Skin under clothes would show through during movement, so its triangles are collapsed. */
  private conceal({ outfit }: Recipe) {
    const { human, tailor } = this.tools, { ids, index } = this.corners.get('body')!, { geometry } = this.meshes.Skin
    const kinds = ['base', outfit.top, outfit.bottom, outfit.shoes].filter(kind => !['none', 'skirt', 'pleated'].includes(kind))
    const covers = kinds.map(kind => tailor.covered(kind, outfit)), known = new Map<number, number>()
    const under = (i: number) => {
      const v = human.vertex[ids[i]]
      if (!known.has(v)) known.set(v, covers.reduce((bits, cover, k) => cover(v) ? bits | 1 << k : bits, 0))
      return known.get(v)!
    }
    const next = index.slice()
    for (let i = 0; i < next.length; i += 3) if (under(next[i]) & under(next[i + 1]) & under(next[i + 2])) next[i + 1] = next[i + 2] = next[i]
    const fresh = new T.BufferGeometry()
    Object.assign(fresh.attributes, geometry.attributes)
    fresh.morphAttributes.position = geometry.morphAttributes.position
    fresh.morphTargetsRelative = true
    fresh.setIndex(new T.BufferAttribute(next, 1))
    this.swap('Skin', fresh)
  }

  dispose() { this.skin.dispose(); this.iris.dispose(); this.skeleton.dispose() }
}

/** The same data in a new geometry. */
function renewed(geometry: T.BufferGeometry) {
  const fresh = new T.BufferGeometry()
  Object.assign(fresh.attributes, geometry.attributes)
  fresh.morphAttributes.position = geometry.morphAttributes.position
  fresh.morphTargetsRelative = true
  fresh.setIndex(geometry.index)
  return fresh
}

function blank() {
  const geometry = new T.BufferGeometry()
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3], ['skinWeight', 4]] as const)
    geometry.setAttribute(name, new T.BufferAttribute(new Float32Array(3 * size), size))
  geometry.setAttribute('skinIndex', new T.BufferAttribute(new Uint16Array(12), 4))
  geometry.setIndex([0, 1, 2])
  return geometry
}

/** Separates connected surfaces in the mouth. The tongue is the largest one. */
function split(human: Human, ids: Uint32Array): [Set<number>, Set<number>] {
  const parent = new Map<number, number>()
  const find = (v: number): number => { let p = v; while (parent.get(p) !== p) p = parent.get(p)!; parent.set(v, p); return p }
  const triangles = Array.from(human.triangles('teeth'), corner => human.vertex[corner])
  for (const v of triangles) parent.set(v, v)
  for (let i = 0; i < triangles.length; i += 3) for (const k of [1, 2]) parent.set(find(triangles[i]), find(triangles[i + k]))
  const sizes = new Map<number, number>()
  for (const v of parent.keys()) sizes.set(find(v), (sizes.get(find(v)) ?? 0) + 1)
  const tongue = [...sizes].sort((a, b) => b[1] - a[1])[0][0], sets: [Set<number>, Set<number>] = [new Set(), new Set()]
  ids.forEach((corner, i) => sets[find(human.vertex[corner]) === tongue ? 1 : 0].add(i))
  return sets
}
