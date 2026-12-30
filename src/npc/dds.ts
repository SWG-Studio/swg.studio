/** Expand the top mip to RGBA for GLB. SWG uses the other mips on the client. */
export function decodeDds(data: Uint8Array, maxPixels = 4_194_304) {
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const u32 = (i: number) => view.getUint32(i, true)
  if (data.length < 128 || u32(0) !== 0x20534444 || u32(4) !== 124 || u32(76) !== 32)
    throw Error('Invalid DDS header.')
  const width = u32(16), height = u32(12)
  if (!width || !height || width > 4096 || height > 4096 || width * height > maxPixels || (u32(112) & 0x200))
    throw Error('Oversized DDS or unsupported cube map.')
  const rgba = new Uint8Array(width * height * 4)
  if (!(u32(80) & 4)) {
    const stride = u32(88) / 8, pitch = (u32(8) & 8) ? u32(20) : width * stride
    if ((stride !== 3 && stride !== 4) || pitch < width * stride || 128 + pitch * height > data.length)
      throw Error('Unsupported or truncated uncompressed DDS.')
    const byte = (mask: number) => [255, 65280, 16711680, 4278190080].indexOf(mask)
    const channels = [byte(u32(92)), byte(u32(96)), byte(u32(100)), byte(u32(104))]
    if (channels.slice(0, 3).some(n => n < 0 || n >= stride)) throw Error('Unsupported DDS color masks.')
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = 128 + y * pitch + x * stride
      for (let k = 0; k < 4; k++)
        rgba[4 * (y * width + x) + k] = channels[k] < 0 || channels[k] >= stride ? 255 : data[i + channels[k]]
    }
    return { rgba, width, height }
  }

  const type = String.fromCharCode(...data.subarray(84, 88))
  if (!['DXT1', 'DXT3', 'DXT5'].includes(type)) throw Error('Unsupported DDS compression.')
  const size = type === 'DXT1' ? 8 : 16
  if (128 + Math.ceil(width / 4) * Math.ceil(height / 4) * size > data.length) throw Error('Truncated DDS blocks.')
  const colors = new Uint8Array(12), alpha = new Uint8Array(8)
  const rgb565 = (word: number, i: number) => {
    colors[i] = Math.round((word >>> 11) * 255 / 31)
    colors[i + 1] = Math.round(((word >>> 5) & 63) * 255 / 63)
    colors[i + 2] = Math.round((word & 31) * 255 / 31)
  }
  let start = 128
  for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4, start += size) {
    const rgb = start + size - 8, a = view.getUint16(rgb, true), b = view.getUint16(rgb + 2, true)
    rgb565(a, 0)
    rgb565(b, 3)
    const transparent = size === 8 && a <= b
    for (let k = 0; k < 3; k++) {
      const c = colors[k], d = colors[k + 3]
      colors[k + 6] = transparent ? (c + d) / 2 : (2 * c + d) / 3
      colors[k + 9] = transparent ? 0 : (c + 2 * d) / 3
    }
    if (type === 'DXT5') {
      const p = alpha[0] = data[start], q = alpha[1] = data[start + 1]
      const steps = p > q ? 7 : 5
      alpha[6] = 0
      alpha[7] = 255
      for (let i = 1; i < steps; i++) alpha[i + 1] = (p * (steps - i) + q * i) / steps
    }
    const indices = u32(rgb + 4)
    for (let i = 0; i < 16; i++) {
      const px = x + (i & 3), py = y + (i >> 2)
      if (px >= width || py >= height) continue
      const at = 4 * (py * width + px), color = (indices >>> (2 * i)) & 3
      for (let k = 0; k < 3; k++) rgba[at + k] = colors[color * 3 + k]
      if (type === 'DXT5') {
        const byte = start + 2 + ((3 * i) >> 3), shift = (3 * i) & 7
        rgba[at + 3] = alpha[(view.getUint16(byte, true) >>> shift) & 7]
      } else if (type === 'DXT3') rgba[at + 3] = 17 * ((data[start + (i >> 1)] >>> ((i & 1) * 4)) & 15)
      else rgba[at + 3] = transparent && color === 3 ? 0 : 255
    }
  }
  return { rgba, width, height }
}
