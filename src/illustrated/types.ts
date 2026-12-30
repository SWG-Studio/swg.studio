import type {RigMaterial} from '../rigMaterials'

export type Part = {
  rigMaterial?:RigMaterial
  name: string
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  uv?: Float32Array
  colors?: Float32Array
  materialName: string
}

export type BoneSpec = {
  name: string
  parent: string | null
  position: [number, number, number]
  secondary?: 'ear' | 'hair' | 'tail' | 'jewelry' | 'fabric' | 'silk'
  elbowFraction?: number
}

export type Skin = { joints: Uint16Array; weights: Float32Array }
export type PaintMap = { data:Uint8ClampedArray; width:number; height:number }
export type Surface = Part & {
  material?: number
  ink: boolean
  color: number[]
  doubleSided?: boolean
}
export type Look = { width:number; depth:number; hair:number; ink:number; lighting:number }
export const painted: Look = { width:1, depth:1, hair:1, ink:1, lighting:0 }
export type Request = { source:ArrayBuffer; surfaces:Surface[]; look:Look; rig?:RigOptions }
export type Result = {
  glb:ArrayBuffer; bones:number; shapes:number; triangles:number; secondary:number; ink:number
  repairs:{ hands:number; authoredHands:number; eyes:number; lining:number; fringe?:number }
}
export type RigOptions = {
  seams?: boolean
  fringe?: boolean
  repairHands?: boolean
  articulateEyes?: boolean
  fingers: boolean
  secondary: boolean
  face: boolean
  stance: 'auto' | 'A' | 'T'
  shoulder: number
  elbow: number
  wrist: number
  hip: number
  knee: number
  chin: number
  eyeY: number
  mouthY: number
  eyeSpacing: number
}

export const defaultRig: RigOptions = {
  fingers: true, secondary: true, seams: true, fringe:true, face: true, stance: 'auto',
  repairHands: true, articulateEyes: true,
  shoulder: 0, elbow: 0, wrist: 0, hip: 0, knee: 0, chin: 0,
  eyeY: 0, mouthY: 0, eyeSpacing: 0,
}
