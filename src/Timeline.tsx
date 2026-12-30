import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import {
  Box, ChartGantt, ChevronDown, ChevronLeft, ChevronRight, ChevronUp,
  Diamond, DiamondPlus, Move, Pause, Play, Repeat2, RotateCw, Scaling,
  SkipBack, SkipForward,
} from 'lucide-react'
import './timeline.css'

interface TimelineProps {
  frame: number
  duration: number
  fps: number
  playing: boolean
  loop: boolean
  collapsed: boolean
  tracks: { id: string; name: string; keys: number[] }[]
  onSeek: (frame: number) => void
  onTogglePlay: () => void
  onToggleLoop: () => void
  onFps: (fps: number) => void
  onToggleKey: (id: string, frame: number) => void
  onMoveKey: (id: string, from: number, to: number) => void
  onCollapse: () => void
}

const icons = { position: Move, rotation: RotateCw, scale: Scaling }
const rates = [24, 25, 30, 48, 50, 60]

// Favor whole seconds for labels and whole frames for minor ticks.
function ruler(width: number, duration: number, fps: number) {
  const target = Math.max(1, duration * 48 / width)
  const major = target > fps
    ? Math.ceil(target / fps) * fps
    : Array.from({ length: fps }, (_, i) => i + 1).find(n => n >= target && fps % n === 0) ?? fps
  const divisions = [10, 8, 6, 5, 4, 3, 2, 1].find(n => major % n === 0 && major * width >= 6 * n * duration) ?? 1
  const minor = major / divisions
  return Array.from({ length: Math.floor(duration / minor) + 1 }, (_, i) => (
    <span key={i} className={i % divisions ? 'tl-tick' : 'tl-tick tl-major'}
      style={{ left: `${100 * i * minor / duration}%` }}>
      {i % divisions === 0 && <span>{i * minor}</span>}
    </span>
  ))
}

interface Drag {
  pointer: number
  frame: number
  key?: { id: string; from: number; startX: number }
}

export function Timeline({
  frame, duration, fps, playing, loop, tracks, collapsed, onSeek, onTogglePlay,
  onToggleLoop, onFps, onToggleKey, onMoveKey, onCollapse,
}: TimelineProps) {
  const scale = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(700)
  const [draft, setDraft] = useState<string>()
  const [drag, setDrag] = useState<Drag>()
  const current = Math.round(frame)
  const clamp = (n: number) => Math.max(0, Math.min(duration, Math.round(n)))
  const position = (n: number) => `${100 * n / duration}%`
  let previous = 0, next = duration
  for (const track of tracks) for (const key of track.keys) {
    if (key < current && key > previous) previous = key
    if (key > current && key < next) next = key
  }
  const ticks = useMemo(() => ruler(width, duration, Math.round(fps)), [width, duration, fps])

  useEffect(() => {
    if (!scale.current) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(1, entry.contentRect.width)))
    observer.observe(scale.current)
    return () => observer.disconnect()
  }, [collapsed])

  function clickedFrame(e: PointerEvent) {
    const bounds = scale.current!.getBoundingClientRect()
    return clamp((e.clientX - bounds.left) / bounds.width * duration)
  }

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || drag) return
    const marker = (e.target as Element).closest<HTMLButtonElement>('[data-keyframe]')
    const start = marker ? Number(marker.dataset.keyframe) : clickedFrame(e)
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({
      pointer: e.pointerId, frame: start,
      key: marker ? { id: marker.dataset.track!, from: start, startX: e.clientX } : undefined,
    })
    onSeek(start)
  }

  // Preview during pointer movement. A drop produces just one edit in history.
  function move(e: PointerEvent<HTMLDivElement>) {
    if (drag?.pointer !== e.pointerId) return
    const key = drag.key
    const to = key ? clamp(key.from + (e.clientX - key.startX) * duration / width) : clickedFrame(e)
    if (to === drag.frame) return
    if (key && to !== key.from && tracks.find(t => t.id === key.id)?.keys.includes(to)) return
    setDrag({ ...drag, frame: to })
    onSeek(to)
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    if (drag?.pointer !== e.pointerId) return
    if (drag.key && drag.key.from !== drag.frame) {
      if (e.type === 'pointerup') onMoveKey(drag.key.id, drag.key.from, drag.frame)
      else onSeek(drag.key.from)
    }
    setDrag(undefined)
  }

  const collapse = collapsed ? 'Expand timeline' : 'Collapse timeline'
  const play = playing ? 'Pause' : 'Play'
  return <section className="studio-timeline" aria-label="Animation timeline">
    <div className="tl-bar">
      <button className="tl-title" onClick={onCollapse} aria-expanded={!collapsed} aria-label={collapse} title={collapse}>
        <ChartGantt size={16} /><span>Timeline</span>
        {collapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
      <div className="tl-transport">
        <button onClick={() => onSeek(0)} title="First frame" aria-label="First frame"><SkipBack size={14} fill="currentColor" /></button>
        <button onClick={() => onSeek(previous)} title="Previous keyframe" aria-label="Previous keyframe">
          <ChevronLeft size={14} /><Diamond size={8} fill="currentColor" />
        </button>
        <button className="tl-play" onClick={onTogglePlay} title={play + ' (Space)'} aria-label={play}>
          {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
        </button>
        <button onClick={() => onSeek(next)} title="Next keyframe" aria-label="Next keyframe">
          <Diamond size={8} fill="currentColor" /><ChevronRight size={14} />
        </button>
        <button onClick={() => onSeek(duration)} title="Last frame" aria-label="Last frame"><SkipForward size={14} fill="currentColor" /></button>
        <button className="tl-loop" onClick={onToggleLoop} aria-pressed={loop} title="Loop playback" aria-label="Loop playback"><Repeat2 size={16} /></button>
      </div>
      <div className="tl-readout">
        <input aria-label="Current frame" title="Current frame" type="number" min={0} max={duration} value={draft ?? current}
          onFocus={e => e.currentTarget.select()}
          onChange={e => setDraft(e.target.value)}
          onBlur={() => {
            if (draft) onSeek(clamp(Number(draft)))
            setDraft(undefined)
          }}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setDraft(undefined)
          }} />
        <span>/</span>{duration}
        <label>
          <select aria-label="Frames per second" value={fps} onChange={e => onFps(Number(e.target.value))}>
            {!rates.includes(fps) && <option value={fps}>{fps} fps</option>}
            {rates.map(rate => <option key={rate} value={rate}>{rate} fps</option>)}
          </select>
          <ChevronDown size={12} />
        </label>
      </div>
    </div>
    {!collapsed && <div className="tl-body">
      <div className="tl-channels">
        <div className="tl-caption">Channels</div>
        {tracks.map(({ id, name, keys }) => {
          const Icon = icons[name.toLowerCase() as keyof typeof icons] ?? Box
          const keyed = keys.includes(current)
          const action = `${keyed ? 'Remove' : 'Add'} ${name.toLowerCase()} keyframe at frame ${current}`
          return <div className="tl-channel" key={id}>
            <Icon size={14} /><span>{name}</span>
            <button title={action} aria-label={action} aria-pressed={keyed} onClick={() => onToggleKey(id, current)}>
              {keyed ? <Diamond size={12} fill="currentColor" /> : <DiamondPlus size={14} />}
            </button>
          </div>
        })}
      </div>
      <div className="tl-plot" onPointerDown={begin} onPointerMove={move}
        onPointerUp={finish} onLostPointerCapture={finish} onPointerCancel={finish}>
        <div className="tl-scale" ref={scale}>
          {ticks}
          <div className="tl-ruler" role="slider" aria-label="Playhead" tabIndex={0}
            aria-valuemin={0} aria-valuemax={duration} aria-valuenow={current}
            onKeyDown={e => {
              const step = e.shiftKey ? fps : 1
              const target = { ArrowLeft: current - step, ArrowRight: current + step, Home: 0, End: duration }
              if (e.key in target) {
                e.preventDefault()
                e.stopPropagation()
                onSeek(clamp(target[e.key as keyof typeof target]))
              }
            }} />
          {tracks.map(({ id, name, keys }) => {
            const times = keys.map(n => drag?.key?.id === id && drag.key.from === n ? drag.frame : n)
            return <div key={id} className="tl-lane">
              {times.length > 1 && <div className="tl-span"
                style={{ left: position(Math.min(...times)), width: position(Math.max(...times) - Math.min(...times)) }} />}
              {times.map((time, i) => {
                const label = `${name} keyframe at frame ${time}`
                return <button key={keys[i]} className="tl-key" aria-label={label} title={label + ' · Drag to move'}
                  data-keyframe={time} data-track={id} aria-current={current === time} style={{ left: position(time) }}
                  onKeyDown={e => {
                    if (e.key === 'Delete' || e.key === 'Backspace') {
                      e.preventDefault()
                      e.stopPropagation()
                      onToggleKey(id, time)
                    }
                  }}
                  onClick={e => { if (e.detail === 0) onSeek(time) }} />
              })}
            </div>
          })}
          <div className="tl-playhead" style={{ left: position(frame) }} />
        </div>
      </div>
    </div>}
  </section>
}
