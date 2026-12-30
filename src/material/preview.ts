// Draws a material on a ball, away from the scene.
import * as T from 'three/webgpu'

let set: { scene: T.Scene, ball: T.Mesh, camera: T.PerspectiveCamera, paper: T.MeshBasicMaterial } | undefined
function studio() {
  if (set) return set
  const scene = new T.Scene(), ball = new T.Mesh(new T.SphereGeometry(1, 96, 64)), camera = new T.PerspectiveCamera(24, 1, .1, 50)
  scene.background = new T.Color(0x24252d)
  camera.position.set(0, .7, 5.35)
  camera.lookAt(0, 0, 0)
  ball.rotation.set(.25, -.6, 0)
  // A sphere's layout is twice as wide as it is high. Even squares show patterns without stretching.
  const uv = ball.geometry.attributes.uv
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 2)
  ball.geometry.computeTangents()
  const key = new T.DirectionalLight(0xfff5e9, 1.8), rim = new T.DirectionalLight(0xc9cdff, 2)
  key.position.set(-3, 5, 5)
  rim.position.set(3, 3, -4)
  // Squares behind the ball show how clear and how strongly bent glass is.
  const paper = new T.Mesh(new T.PlaneGeometry(9, 9), new T.MeshBasicMaterial())
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
  canvas.width = canvas.height = 256
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { ctx.fillStyle = (x + y) % 2 ? '#9a9ca6' : '#ffffff'; ctx.fillRect(x * 16, y * 16, 16, 16) }
  const map = new T.CanvasTexture(canvas)
  map.colorSpace = T.SRGBColorSpace
  paper.material.map = map
  paper.position.z = -2.5
  scene.add(ball, key, rim, paper)
  return set = { scene, ball, camera, paper: paper.material }
}

// The same curve as the viewport, for pixels that never pass through its screen output.
function film(r: number, g: number, b: number) {
  const k = 1 / .6
  const curve = (v: number) => (v * (v + .0245786) - .000090537) / (v * (.983729 * v + .432951) + .238081)
  const x = curve((.59719 * r + .35458 * g + .04823 * b) * k), y = curve((.076 * r + .90834 * g + .01566 * b) * k), z = curve((.0284 * r + .13383 * g + .83777 * b) * k)
  return [1.60475 * x - .53108 * y - .07367 * z, -.10208 * x + 1.10813 * y - .00605 * z, -.00327 * x - .07276 * y + 1.07602 * z]
    .map(v => { const c = Math.min(1, Math.max(0, v)); return 255 * (c <= .0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - .055) })
}

let turn = Promise.resolve<unknown>(undefined)
/** One at a time, because they share the ball. */
export function shade(renderer: T.WebGPURenderer, material: T.Material, light: T.Texture | null, size: number): Promise<string> {
  const next = turn.then(async () => {
    const { scene, ball, camera, paper } = studio(), target = new T.RenderTarget(size, size, { type: T.HalfFloatType, samples: 4 }), before = renderer.getRenderTarget()
    scene.environment = light
    ball.material = material
    // Small pictures are cut out as a circle, so the ball fills them.
    camera.zoom = size < 256 ? 1.1 : 1
    camera.updateProjectionMatrix()
    paper.color.set((material as T.MeshPhysicalMaterial).transmission ? 0x8d92a4 : 0x34363f)
    try {
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      renderer.setRenderTarget(before)
      const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size) as Uint16Array
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!, picture = ctx.createImageData(size, size)
      canvas.width = canvas.height = size
      // WebGL starts at the bottom row. WebGPU starts at the top.
      const flip = !(renderer.backend instanceof T.WebGPUBackend), half = T.DataUtils.fromHalfFloat, stride = data.length / size
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const from = (flip ? size - 1 - y : y) * stride + x * 4, to = (y * size + x) * 4
        picture.data.set([...film(half(data[from]), half(data[from + 1]), half(data[from + 2])), 255], to)
      }
      ctx.putImageData(picture, 0, 0)
      return canvas.toDataURL('image/webp', .9)
    } finally {
      renderer.setRenderTarget(before)
      target.dispose()
    }
  })
  turn = next.catch(() => {})
  return next
}
