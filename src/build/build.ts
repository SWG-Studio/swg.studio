import * as T from 'three'
import type { ManifoldToplevel } from 'manifold-3d/manifold.js'
import address from 'manifold-3d/manifold.wasm?url'
import type { Build, Finish } from './recipe'
import { originOf, solve, type PartReport } from './solid'

let library: Promise<ManifoldToplevel> | undefined
function geometry() {
  return library ??= (async () => {
    const [{ default: load }, response] = await Promise.all([import('manifold-3d/manifold.js'), fetch(new URL(address, document.baseURI))])
    if (!response.ok && response.status !== 0) throw new Error('The modeling tools could not be loaded. Reload the studio and try again.')
    const wasm = await load({ wasmBinary: await response.arrayBuffer() } as unknown as Parameters<typeof load>[0])
    wasm.setup()
    return wasm
  })().catch(error => { library = undefined; throw error })
}

const defaults = { color: '#c9ccd6', metalness: .1, roughness: .45 }
/** Parts that look the same share one material, so changing it changes them all. */
const lookOf = ({ name, color, metalness, roughness, opacity, glow }: Finish = {}) => JSON.stringify([name, color?.toLowerCase(), metalness, roughness, opacity, glow])

export async function makeBuild(build: Build): Promise<T.Group> {
  const solids = solve(await geometry(), build), root = new T.Group(), meshes = new Map<string, T.Mesh>(), looks = new Map<string, T.MeshStandardMaterial>()
  for (const { part, mesh: { positions, normals, index } } of solids) {
    const shape = new T.BufferGeometry()
    // Each model owns its numbers, because the viewport disposes of them with the model.
    shape.setAttribute('position', new T.BufferAttribute(positions.slice(), 3))
    shape.setAttribute('normal', new T.BufferAttribute(normals.slice(), 3))
    shape.setIndex(new T.BufferAttribute(index.slice(), 1))
    const look = lookOf(part.material)
    let material = looks.get(look)
    if (!material) {
      const { name = 'Plain', color = defaults.color, metalness = defaults.metalness, roughness = defaults.roughness, opacity = 1, glow = 0 } = part.material ?? {}
      looks.set(look, material = new T.MeshStandardMaterial({ color, metalness, roughness }))
      material.name = name
      material.userData.look = look
      if (opacity < 1) Object.assign(material, { transparent: true, opacity, depthWrite: false })
      if (glow) { material.emissive.set(color); material.emissiveIntensity = glow; material.userData.glow = true }
    }
    const mesh = new T.Mesh(shape, material)
    mesh.name = part.name
    mesh.position.fromArray(originOf(part))
    mesh.rotation.set(...(part.turn ?? [0, 0, 0]).map(T.MathUtils.degToRad) as [number, number, number])
    meshes.set(part.name, mesh)
  }
  for (const { part } of solids) (part.parent === undefined ? root : meshes.get(part.parent)!).add(meshes.get(part.name)!)
  root.userData.parts = solids.map(s => s.report)
  return root
}
export const reportOf = (root: T.Object3D) => root.userData.parts as PartReport[] | undefined
