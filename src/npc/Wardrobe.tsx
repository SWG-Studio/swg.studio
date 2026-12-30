import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Plus, Search, Shirt, X } from 'lucide-react'
import { inspectGeometry } from './appearance'
import { isGarment } from './kinds'
import { readOutfit } from './outfit'
import type { NpcDemo, TreLibrary } from './treLibrary'
import './wardrobe.css'

type Props = {
  library: TreLibrary, base: NpcDemo, close: () => void, open: (extra: string[]) => void,
  busy?: boolean | string, error?: string
}
type Geometry = Awaited<ReturnType<typeof inspectGeometry>>
type Garment = { item: NpcDemo, generators: string[], missingShaders: number }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const groups = ['All', 'Clothing', 'Armor', 'Accessories', 'Hair'] as const
const groupFor = (name: string) => /(?:^|_)(hair|beard|bangs)_/.test(name) ? 'Hair'
  : /(?:^|_)(armor|arm_band|bicep|helmet|bracer|pauldron|shoulder_pad)(?:_|$)/.test(name) ? 'Armor'
  : /(?:^|_)(backpack|bag|bandolier|belt|bracelet|earrings?|goggles|hat|headdress|hood|mask|necklace|rank)(?:_|$)/.test(name) ? 'Accessories'
  : 'Clothing'

async function initialOutfit(library: TreLibrary, base: NpcDemo) {
  // Check fit against the bare skeleton so removed pieces can be added back.
  const body = base.sat ? library.search(base.sat, 1)[0] : base
  if (!body || body.kind !== 'sat') throw Error('Missing the base appearance for ' + base.name + '.')
  const rig = await inspectGeometry(library, body)
  const rows: Garment[] = []
  if (base.cdf) {
    for (const path of new Set(await readOutfit(library, base.cdf))) {
      const mesh = library.search(path, 1)[0]
      if (!mesh || mesh.path !== path) throw Error('Missing outfit mesh ' + path + '.')
      // The catalog usually shows an SAT instead of its underlying LMG.
      // Only link an equivalent single-generator SAT to the selected row.
      const alias = path.replace('appearance/mesh/', 'appearance/').replace(/\.(lmg|mgn)$/, '.sat')
      const sat = library.has(alias) && library.search(alias, 1, 'outfits')[0]
      const info = sat && await inspectGeometry(library, sat).catch(() => undefined)
      const item = sat && info && info.generators.length === 1 && info.generators[0] === path ? sat : mesh
      const geometry = item === sat && info ? info : await inspectGeometry(library, mesh)
      rows.push({ item, generators: [path], missingShaders: geometry.missingShaders })
    }
  }
  return { rig, rows }
}

export function Wardrobe({ library, base, open, close, busy, error }: Props) {
  const [query, search] = useState(''), [limit, show] = useState(40)
  const [group, selectGroup] = useState<typeof groups[number]>('All')
  const [outfit, setOutfit] = useState<Garment[]>([])
  const [rig, setRig] = useState<Geometry>()
  const [checking, check] = useState(''), [issue, fail] = useState('')
  useEffect(() => {
    let active = true
    setRig(undefined); setOutfit([]); fail('')
    void initialOutfit(library, base).then(({ rig, rows }) => {
      if (active) { setRig(rig); setOutfit(rows) }
    }).catch(e => { if (active) fail(message(e)) })
    return () => { active = false }
  }, [library, base])
  const results = useMemo(() => library.search(query.trim(), library.counts.outfits, 'outfits')
    .filter(item => isGarment(item.path) && (group === 'All' || groupFor(item.path.split('/').pop()!) === group)),
  [library, query, group])
  const selected = new Set(outfit.map(row => row.item.path))
  const extra = [...new Set(outfit.flatMap(row => row.generators))]
  const missing = outfit.some(row => row.missingShaders > 0)
  const locked = !!busy || !!checking
  const remove = (path: string) => { setOutfit(list => list.filter(row => row.item.path !== path)); fail('') }

  async function add(item: NpcDemo) {
    if (!rig || locked || selected.has(item.path)) return
    check(item.name); fail('')
    try {
      const info = await inspectGeometry(library, item)
      const incompatible = info.skeletonPaths.find(path => !rig.skeletonPaths.includes(path))
      if (incompatible) throw Error('This piece requires ' + incompatible.split('/').pop() + '. Choose a piece that uses the same skeleton as ' + base.name + '.')
      const generators = info.generators.filter(path => !rig.generators.includes(path) && !extra.includes(path))
      if (!generators.length) throw Error('This model already includes those meshes.')
      if (new Set([...extra, ...generators]).size > 32) throw Error('Remove a piece first. An outfit can include up to 32 meshes.')
      setOutfit(list => [...list, { item, generators, missingShaders: info.missingShaders }])
    } catch (e) { fail(item.name + ' · ' + message(e)) }
    finally { check('') }
  }
  return <section className="npc-body npc-wardrobe" aria-label={base.cdf ? 'Edit outfit' : 'Build an outfit'}>
    <div className="npc-intro">
      <button className="ward-back" disabled={locked} onClick={close}><ArrowLeft size={15}/>Back to models</button>
      <h1>Dress {base.name}</h1>
      {base.cdf ? <p>Add or remove pieces to create a new outfit. It keeps the selected meshes. Original dye and effect overrides are left out.</p>
        : <p>Combine pieces that share a skeleton. Check the fit on your new model in the editor.</p>}
    </div>
    <div className="npc-categories" role="group" aria-label="Clothing categories">
      {groups.map(g => <button key={g} aria-pressed={group === g} disabled={!!busy}
        onClick={() => { selectGroup(g); show(40) }}>{g}</button>)}
    </div>
    <label className="npc-query"><Search size={17}/><input type="search" aria-label="Search wardrobe"
      placeholder="Search by name or file, e.g. shirt" value={query} disabled={!!busy}
      onChange={e => { search(e.target.value); show(40) }}/><small>{results.length.toLocaleString()} {results.length === 1 ? 'piece' : 'pieces'}</small>
    </label>
    <div className="ward-columns">
      <div role="group" aria-label="Available pieces" className="ward-list">
        {results.slice(0, limit).map(item => {
          const on = selected.has(item.path)
          return <button key={item.path} className="ward-piece" title={item.path} aria-pressed={on}
            disabled={locked || !rig} onClick={() => on ? remove(item.path) : void add(item)}>
            <span><strong>{item.name}</strong><small>{item.path}</small></span>
            {on ? <Check size={17}/> : <Plus size={17}/>}
          </button>
        })}
        {results.length > limit && <button className="ward-more" onClick={() => show(limit + 40)}>Show more pieces</button>}
        {!results.length && <p className="ward-empty">{query || group !== 'All' ? 'No matches. Try a different search or category.' : 'No clothing found. Add the TRE archives for clothing and mesh definitions.'}</p>}
      </div>
      <div className="ward-selection">
        <h2><Shirt size={17}/>Your outfit <span>{outfit.length}</span></h2>
        <div className="ward-list" role="group" aria-label="Selected pieces">
          {!outfit.length && <p className="ward-empty">{!rig && !issue ? 'Loading outfit…' : 'Choose a piece to add it here. You can combine clothing, armor and accessories.'}</p>}
          {outfit.map(({ item }) => <button key={item.path} className="ward-piece" disabled={locked}
            title={item.path} aria-label={'Remove ' + item.name} onClick={() => remove(item.path)}>
            <span>{item.name}</span><X size={15}/>
          </button>)}
        </div>
      </div>
    </div>
    {missing && <p className="ward-warning">Some shaders are missing. Add the matching art archives to see all materials.</p>}
    {(issue || error) && <p role="alert">{issue || error}</p>}
    <div className="npc-choice">
      <span role="status">{checking ? 'Checking ' + checking + '…' : !rig ? issue ? 'Base model unavailable.' : 'Checking the base model…' :
        extra.length ? extra.length + ' of 32 outfit meshes' : 'Choose at least one piece.'}</span>
      <button className="primary" disabled={!extra.length || locked || !rig} onClick={() => open(extra)}>
        {busy ? 'Opening…' : 'Open dressed model'}<ArrowRight size={16}/>
      </button>
    </div>
  </section>
}
