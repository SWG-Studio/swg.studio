import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import './start.css'

export type Command = { name: string, group: string, words?: string, shortcut?: string, disabled?: boolean, run: () => void }

/** Ranks names that start with the text first, then word starts, then matches anywhere. */
export function find(commands: Command[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return commands
  const scored = commands.flatMap((command, order) => {
    const name = command.name.toLowerCase(), rest = `${command.group} ${command.words ?? ''}`.toLowerCase()
    let score = 0
    for (const word of words) {
      if (name.startsWith(word)) score += 4
      else if (name.includes(' ' + word)) score += 3
      else if (name.includes(word)) score += 2
      else if (rest.includes(word)) score += 1
      else return []
    }
    return [{ command, score, order }]
  })
  return scored.sort((a, b) => b.score - a.score || a.order - b.order).map(s => s.command)
}

export function Commands({ commands, close }: { commands: Command[], close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), list = useRef<HTMLDivElement>(null)
  const [query, type] = useState(''), [active, move] = useState(0)
  useEffect(() => { ref.current?.showModal() }, [])
  const found = useMemo(() => find(commands.filter(c => !c.disabled), query).slice(0, 60), [commands, query])
  const at = Math.min(active, found.length - 1)
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [at, found])
  const run = (command?: Command) => { if (command) { close(); command.run() } }
  return <dialog ref={ref} className="commands" onCancel={close} aria-label="Search actions" onClick={e => { if (e.target === ref.current) close() }}>
    <label><Search size={17}/><input autoFocus role="combobox" aria-expanded="true" aria-controls="command-list" aria-activedescendant={found[at] && 'command-' + at}
      aria-label="Search actions" placeholder="What do you want to do?" value={query} onChange={e => { type(e.target.value); move(0) }}
      onKeyDown={e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move((at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % Math.max(1, found.length)) }
        if (e.key === 'Enter') { e.preventDefault(); run(found[at]) }
      }}/></label>
    <div id="command-list" role="listbox" aria-label="Actions" ref={list}>
      {found.map((command, i) => <div key={command.group + command.name}>
        {(i === 0 || found[i - 1].group !== command.group) && !query && <h4>{command.group}</h4>}
        <button id={'command-' + i} role="option" aria-selected={i === at} tabIndex={-1} onPointerMove={() => move(i)} onClick={() => run(command)}>
          <span>{command.name}</span>{query && <small>{command.group}</small>}{command.shortcut && <kbd>{command.shortcut}</kbd>}</button></div>)}
      {!found.length && <p>Nothing matches “{query}”. Try a word like “walk”, “export” or “hair”.</p>}
    </div>
  </dialog>
}
