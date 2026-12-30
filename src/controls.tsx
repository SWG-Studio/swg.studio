import './physics.css'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Check, type LucideIcon } from 'lucide-react'
import type { PhysicsMode } from './stage'

export function Icon({ icon: Glyph, title, active, action, disabled, size = 16 }: {
  icon: LucideIcon; title: string; active?: boolean; action: () => void; disabled?: boolean; size?: number
}) {
  return <button className={'icon' + (active ? ' active' : '')} onClick={action} disabled={disabled}
    title={title} aria-label={title} aria-pressed={active}><Glyph size={size} /></button>
}

function enabledOptions(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>('.option:enabled, input[type=checkbox]:enabled, select:enabled')].filter(control => control.getClientRects().length)
}

export function Menu({ label, title, children, align = '', className = '' }: {
  label: ReactNode; title: string; children: ReactNode; align?: string; className?: string
}) {
  const [open,set] = useState<'first' | 'last' | null>(null)
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!open) return
    const button = trigger.current!, panel = popup.current!
    // The top layer avoids clipping inside scrollable panels and the viewport.
    panel.showPopover?.()
    const place = () => {
      if (!button.getClientRects().length) return set(null)
      const rect = button.getBoundingClientRect()
      const edge = 6, gap = 5
      const above = rect.top - gap - edge, below = innerHeight - rect.bottom - gap - edge
      const flip = below < panel.scrollHeight + 2 && above > below
      panel.style.maxHeight = `min(450px, ${flip ? above : below}px)`
      const left = align === 'right' ? rect.right - panel.offsetWidth : rect.left
      panel.style.left = Math.max(edge, Math.min(left, innerWidth - panel.offsetWidth - edge)) + 'px'
      panel.style.top = (flip ? rect.top - gap - panel.offsetHeight : rect.bottom + gap) + 'px'
    }
    place()
    const options = enabledOptions(panel)
    options.at(open === 'first' ? 0 : -1)?.focus()
    const dismiss = (e: Event) => { if (!ref.current?.contains(e.target as Node)) set(null) }
    const observer = new ResizeObserver(place)
    observer.observe(button)
    observer.observe(panel)
    document.addEventListener('pointerdown', dismiss)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  },[open,align])
  function close() {
    set(null)
    trigger.current?.focus({preventScroll:true})
  }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (!open) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      e.preventDefault()
      return set(e.key === 'ArrowUp' ? 'last' : 'first')
    }
    // Escape, frame stepping and editor shortcuts must not also affect the scene.
    e.stopPropagation()
    // Let the native format picker handle arrow keys. Tab and Shift+Tab move
    // between the picker and its neighbours without dismissing the popup.
    if (e.target instanceof HTMLSelectElement && e.key.startsWith('Arrow')) return
    if (e.key === 'Tab') {
      const options=enabledOptions(popup.current!)
      const index=options.indexOf(document.activeElement as HTMLElement)
      const next=options[index+(e.shiftKey?-1:1)]
      if(next && (next instanceof HTMLSelectElement || e.target instanceof HTMLSelectElement)){
        e.preventDefault()
        return next.focus()
      }
    }
    if (e.key === 'Tab' || e.key === 'Escape') {
      if (e.key === 'Escape') e.preventDefault()
      return close()
    }
    if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return
    e.preventDefault()
    const options = enabledOptions(popup.current!)
    if (!options.length) return
    const index = options.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? -1 :
      e.key === 'ArrowUp' ? Math.max(0,index)-1 : (index+1) % options.length
    options.at(next)?.focus()
  }
  return <div className={'menu ' + className} ref={ref} onKeyDown={navigate}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) set(null) }}>
    <button type="button" ref={trigger} title={title} aria-label={title} aria-expanded={!!open}
      aria-controls={open ? id : undefined} onClick={() => set(open ? null : 'first')}>{label}</button>
    {open && <div className={'popup ' + align} id={id} ref={popup} role="group" aria-label={title} tabIndex={-1}
      popover="manual" style={{position:'fixed',inset:'auto',margin:0}}
      onClick={e => { if ((e.target as Element).closest('.option:enabled')) close() }}>{children}</div>}
  </div>
}

export function Option({ children, action, shortcut, checked, disabled, icon: Glyph }: {
  children: ReactNode; action: () => void; shortcut?: string; checked?: boolean; disabled?: boolean; icon?: LucideIcon
}) {
  return <button type="button" className="option" tabIndex={-1} aria-pressed={checked} onClick={action} disabled={disabled}>
    {Glyph && <Glyph size={15} />}{children}
    {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}{checked && <Check size={14} className="push"/>}
  </button>
}

export function BakeOption({mode,change,take=false,menu=false,disabled=false}:{
  mode:PhysicsMode; change:(value:PhysicsMode)=>void; take?:boolean; menu?:boolean; disabled?:boolean
}) {
  const note=useId()
  return <div className="bake-option" onMouseDown={e=>{
    // Let label clicks reach their controls before the menu loses focus.
    if(menu && !(e.target as Element).closest('input,select'))e.preventDefault()
  }}>
    <label>
      <input type="checkbox" checked={!!mode} disabled={disabled} tabIndex={menu?-1:undefined}
        aria-describedby={note} onChange={e=>change(e.target.checked)}/>
      Bake physics and collisions
    </label>
    {mode&&<label className="bake-format">Physics format
      <select aria-label="Physics format" aria-describedby={note} disabled={disabled} tabIndex={menu?-1:undefined}
        value={mode===true?'morph':mode} onChange={e=>{
          const value=e.target.value
          change(value==='bones'||value==='rotations'?value:true)
        }}>
        <option value="morph">Morph targets</option>
        <option value="bones">Bones only</option>
        <option value="rotations">Rotations only</option>
      </select>
    </label>}
    <p id={note}>{!mode?<>Include physics or convert facial motion to bones in the {take?'take':'timeline'} GLB. Files may be larger.</>:
      mode==='rotations'?'For apps that skip bone translations. Keep all pivot bones and rest offsets to replay facial motion and physics.':
      mode==='bones'?'Helper bones approximate physics and existing expressions, gaze, blinks and lip sync. Keep their translation tracks.':
      'Preserves detailed motion in a larger GLB. The player must support animated morph targets.'}</p>
  </div>
}

export function Section({ id, name, icon: Glyph, actions, children }: {
  id?: string; name: string; icon: LucideIcon; actions?: ReactNode; children: ReactNode
}) {
  const [open,set] = useState(true)
  return <section className="section" id={id} tabIndex={id?-1:undefined}
    onFocus={e=>{if (e.target===e.currentTarget) set(true)}}>
    <div className="section-head">
      <button onClick={() => set(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}<Glyph size={15}/>{name}
      </button>{actions}
    </div>
    {open && <div className="section-body">{children}</div>}
  </section>
}

export function Field({ name, value, set, digits = 2, min = -10000, max = 10000 }: {
  name:string; value:number; set:(n:number)=>void; digits?:number; min?:number; max?:number
}) {
  const [draft,write] = useState<string>()
  const skip = useRef(false)
  return <input className="field" type="text" inputMode="decimal" aria-label={name}
    value={draft ?? (Math.abs(value) < .00001 ? 0 : value).toFixed(digits)}
    onFocus={e => e.currentTarget.select()} onChange={e => write(e.currentTarget.value)}
    onKeyDown={e => {
      if (e.key === 'Escape') { skip.current = true; e.currentTarget.blur() }
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        write(String(Number(((Number(draft ?? value) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 1 : digits ? .1 : 1)).toFixed(3))))
      }
    }}
    onBlur={() => {
      const number = Number(draft)
      if (!skip.current && draft?.trim() && Number.isFinite(number)) set(Math.max(min,Math.min(max,number)))
      skip.current = false
      write(undefined)
    }} />
}

export function Slider({name, value, max=1, min=0, set, finish, digits=2}: {
  name:string; value:number; max?:number; min?:number; set:(n:number,live:boolean)=>void; finish:()=>void; digits?:number
}) {
  return <div className="prop">
    <span>{name}</span>
    <input type="range" min={min} max={max} step={digits ? .01 : 1} value={value}
      aria-label={name + ' slider'} style={{backgroundSize: (value-min)*100/(max-min)+'% 100%'}}
      onChange={e => set(Number(e.target.value),true)} onPointerUp={finish} onKeyUp={finish} onBlur={finish}/>
    <Field name={name} value={value} min={min} max={max} digits={digits} set={n => set(n,false)}/>
  </div>
}

export function Color({name,value,set,finish}: {
  name:string;value:string;set:(c:string,live:boolean)=>void;finish:()=>void
}) {
  const [draft,write] = useState<string>()
  return <div className="prop"><span>{name}</span>
    <div className="color-control">
      <input type="color" aria-label={name} value={value} onChange={e => set(e.target.value,true)} onBlur={finish}/>
      <input aria-label={name+' hex'} value={draft ?? value.toUpperCase()} onChange={e => write(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
        onBlur={() => { if (draft && /^#?[\da-f]{6}$/i.test(draft)) set('#'+draft.replace('#',''),false); write(undefined) }}/>
    </div>
  </div>
}
