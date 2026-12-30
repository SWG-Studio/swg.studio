import test from 'node:test'
import assert from 'node:assert/strict'
import { fitGloveCuff } from './glove-cuff.mjs'

// A four-sided synthetic wrist in MGN coordinates, with a translated,
// wider forearm row. Use both SWG triangle encodings and no client data.
function fixture(side, occluded = false, separation = 0) {
  const prefix = side > 0 ? 'l' : 'r'
  const names = [prefix + 'ulna', prefix + 'wrist', prefix + 'forearm']
  const ring = [[.02, 0], [0, .026], [-.02, 0], [0, -.026]]
  const wrist = ring.map(([x, z]) => [-side * (.4 + x), 1, z])
  const elbow = ring.map(([x, z]) => [-side * (.34 + 1.3*x), 1.08, 1.3*z])

  const triangles = []
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4
    triangles.push([i, i+4, next], [next, i+4, next+4])
  }
  const stride = occluded ? 14 : 12
  const list = new DataView(new ArrayBuffer(4 + stride * triangles.length))
  list.setInt32(0, triangles.length, true)
  triangles.forEach((tri, i) => tri.forEach((id, k) =>
    list.setInt32(4 + stride*i + (occluded ? 2 : 0) + 4*k, id, true)))

  const mesh = (points, isArm) => {
    const skin = points.flatMap((_, i) => i < 4 ? [[0, .8], [1, .2]] : [[2, 1]])
    const chunks = {
      XFNM: { text: () => names.join('\0') },
      POSN: { float: i => points.flat()[i/4] },
      TWHD: { data: { length: points.length*4 }, int: i => i < 16 ? 2 : 1 },
      TWDT: { int: i => skin[i/8][0], float: i => skin[(i-4)/8][1] },
      PIDX: { int: i => i/4 - 1 },
      PRIM: { all: tag => tag === (occluded ? 'OITL' : 'ITL ') ? [{ int: i => list.getInt32(i, true) }] : [] }
    }
    return { one: key => chunks[key], all: tag => tag === 'PSDT' && isArm ? [{ one: key => chunks[key] }] : [] }
  }
  return [mesh(wrist.map(([x, y, z]) => [x, y+separation, z]), false), mesh([...wrist, ...elbow], true)]
}

for (const side of [-1, 1]) {
  test('cuff follows the native ' + (side > 0 ? 'left' : 'right') + ' wrist and ulna', () => {
    const { columns, stud } = fitGloveCuff(...fixture(side, side > 0), side)
    assert.equal(columns.length, 4)
    assert.ok(columns[stud](0, 0).point.z > 0)
    const prefix = side > 0 ? 'l' : 'r'
    for (const column of columns) {
      const base = column(0, 0), upper = column(.04, .006)
      assert.equal(base.point.y, 1)
      assert.deepEqual(base.skin, [[prefix+'ulna', .8], [prefix+'wrist', .2]])
      assert.ok(upper.point.y > base.point.y)
      assert.ok(Math.abs(upper.point.x) < Math.abs(base.point.x))
      assert.ok(Math.abs(new Map(upper.skin).get(prefix+'forearm') - .4) < 1e-6)
      assert.ok(Math.abs(upper.skin.reduce((sum, [, w]) => sum+w, 0) - 1) < 1e-6)
    }
  })
}

test('accepts donor rounding but rejects missing, wrong-sided and misaligned seams', () => {
  assert.equal(fitGloveCuff(...fixture(1, false, .001), 1).columns.length, 4)
  assert.throws(() => fitGloveCuff(...fixture(1, false, .003), 1), /matching wrist seam/)
  assert.throws(() => fitGloveCuff(...fixture(1), -1), /matching wrist seam/)
  assert.throws(() => fitGloveCuff(...fixture(1), 0), /Expected/)
})
