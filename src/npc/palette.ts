import type { Block } from '../swgImport'

export type SwgPalette = { variable: string, index: number, path: string, colors: string[] }

/** SIE CSHD_0001_TFAC_PAL layout. The shader names its own palette, color
 * variable, texture factor and default index. The four-byte tag is reversed. */
export function paletteReferences(file: Block) {
  const cshd = file.all('CSHD')[0]
  const records = cshd?.one('0001').all('TFAC')[0]?.all('PAL ') ?? []
  if (records.length > 16) throw Error('Too many shader palette factors.')
  return records.map(record => {
    const end = record.data.indexOf(0)
    const start = end + 6
    const last = record.data.indexOf(0, start)
    if (end <= 0 || end > 96 || last <= start || last - start > 240 || last + 5 !== record.data.length)
      throw Error('Invalid shader palette entry.')
    const variable = record.text(0, end)
    const path = record.text(start, last).replaceAll('\\', '/').toLowerCase()
    if (!/^[\w./ -]+$/.test(variable) || !/^palette\/(?:[\w-]+\/)*[\w-]+\.pal$/.test(path))
      throw Error('Invalid SWG palette reference.')
    const tag=record.text(end+2,start)
    return { variable, path, index: record.int(last + 1), main:tag==='NIAM', secondary:tag==='BEUH' }
  })
}

// Static h_color2 shaders can bake both dyes directly into TFNS instead
// of using CSHD palette variables. Each record stores a reversed tag and
// a little-endian ARGB color. MAIN.a selects HUEB at the high end.
export function fixedDyes(file: Block) {
  const shader=file.all('SSHT')[0]
  const body=shader?.all('0000')[0] ?? shader?.all('0001')[0]
  if (!body || !/^effect[\\/]h_color2(?:_\w+)?\.eft\0$/i.test(body.all('NAME')[0]?.text()??'')) return
  const records=body.all('TFNS')[0]?.all('0000')[0]
  if (!records || records.data.length%8 || records.data.length>1024) return
  const colors=new Map<string,number[]>()
  for(let i=0;i<records.data.length;i+=8) {
    colors.set(records.text(i,i+4),[records.data[i+6],records.data[i+5],records.data[i+4]])
  }
  const main=colors.get('NIAM'), hue=colors.get('BEUH')
  if(main && hue)return {main,hue}
}

export function applyDyes(rgba:Uint8Array,{main,hue}:NonNullable<ReturnType<typeof fixedDyes>>) {
  for(let p=0;p<rgba.length;p+=4) {
    const amount=rgba[p+3]/255
    for(let c=0;c<3;c++)rgba[p+c]=Math.round(rgba[p+c]*(main[c]+(hue[c]-main[c])*amount)/255)
    rgba[p+3]=255
  }
}

export function eyeFactor(file:Block,factors:ReturnType<typeof paletteReferences>) {
  const eyes=(path:string)=>/^palette\/(?:[\w-]+_paint_)?pc_eye_/.test(path)
  if (!factors.some(p=>eyes(p.path)) ||
      !factors.every(p=>eyes(p.path) || p.path==='palette/white.pal')) return
  const effect=file.one('CSHD').one('0001').one('SSHT').all('0000')[0]?.all('NAME')[0]?.text()
  if (!/^effect[\\/]h_color2_(envmask_)?specmap\.eft\0$/i.test(effect??'')) return
  return factors.find(p=>(p.main||p.secondary) && eyes(p.path))
}

/** RIFF PAL stores sRGB byte triples plus a flags byte, not an alpha channel. */
export function paletteColors(file: Block): string[] {
  const { data, view } = file
  if (data.length < 24 || file.text(0, 4) !== 'RIFF' || file.text(8, 16) !== 'PAL data' ||
      view.getUint16(20, true) !== 0x300 || view.getUint32(4, true) + 8 !== data.length)
    throw Error('Invalid RIFF palette header.')
  const count = view.getUint16(22, true)
  if (!count || count > 256 || view.getUint32(16, true) !== count * 4 + 4 || 24 + 4 * count > data.length)
    throw Error('Invalid or truncated palette colors.')
  return Array.from({ length: count }, (_, i) =>
    '#' + (view.getUint32(24 + i * 4, false) >>> 8).toString(16).padStart(6, '0'))
}
