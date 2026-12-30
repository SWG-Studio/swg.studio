import {
  BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Vector3,
} from 'three'

type Point = [number, number, number]
export type Profile = [number, number][]

/** Stitch vertex normals across the texture seams of closed parametric surfaces. */
export function surface(
  segments: number, rows: number,
  sample: (u: number, v: number, row: number) => Point,
  wrapU = true, wrapV = false,
) {
  const positions: number[] = []
  const coords: number[] = []
  const faces: number[] = []
  const stride = segments + 1
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= segments; x++) {
      const u = x / segments, v = y / rows
      positions.push(...sample(u, v, y))
      coords.push(u, v)
      if (x < segments && y < rows) {
        const i = y * stride + x
        faces.push(i, i + 1, i + stride, i + 1, i + 1 + stride, i + stride)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setIndex(faces)
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new Float32BufferAttribute(coords, 2))
  geometry.computeVertexNormals()
  const n = geometry.getAttribute('normal')
  const a = new Vector3(), b = new Vector3()
  function join(i: number, j: number) {
    a.fromBufferAttribute(n, i).add(b.fromBufferAttribute(n, j)).normalize()
    n.setXYZ(i, a.x, a.y, a.z)
    n.setXYZ(j, a.x, a.y, a.z)
  }
  if (wrapU) for (let y = 0; y <= rows; y++) join(y * stride, y * stride + segments)
  if (wrapV) for (let x = 0; x <= segments; x++) join(x, rows * stride + x)
  return geometry
}

/** Turn a radial profile around local X. The profile travels from the back to the face. */
export function turn(profile: Profile, segments = 96, height = 1) {
  return surface(segments, profile.length - 1, (u, _v, row) => {
    const [x, radius] = profile[row]!
    const angle = u * Math.PI * 2
    return [x, radius * Math.cos(angle) * height, radius * Math.sin(angle)]
  })
}

/** A continuously rounded profile with flatter sides than a circle at exponent < 1. */
export function rounded(t: number, exponent: number) {
  return Math.sign(t) * Math.abs(t) ** exponent
}

export function part(parent: Group, name: string, geometry: BufferGeometry,
  material: MeshStandardMaterial, x = 0, y = 0, z = 0) {
  const mesh = new Mesh(geometry, material)
  mesh.name = name
  mesh.position.set(x, y, z)
  parent.add(mesh)
  return mesh
}
