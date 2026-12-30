import type {Axis,Values} from '../keyforms'

export type Paint = {
  name:string; id:string; folders:string[]
  left:number; top:number; width:number; height:number
  opacity:number; hidden:boolean; pixels:Uint8ClampedArray
}
export type Feature = {
  axes:Axis[]
  move:(x:number,y:number,p:Values)=>[number,number]
  opacity?:(p:Values)=>number
  mask?:string; skip?:boolean
  kind:'eye'|'brow'|'mouth'; side?:'R'|'L'; iris?:boolean
}
export type Recipe = {
  yaw:number;pitch:number;roll:number;detail:number
  hair:number;fabric:number;tail:number;ornaments:number;ears:number;breath:number
  blink:boolean;gaze:boolean;speech:boolean;smile:boolean
  warnings:string[];summary:string
}
