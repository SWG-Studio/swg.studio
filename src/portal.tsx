import {lazy, Suspense,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {ArrowRight,ArrowUpRight,BookOpen,FolderOpen} from 'lucide-react'
import '@fontsource-variable/inter'
import './portal.css'
import banner from '../branding/swg-studio.png'
import logo from '../branding/swg-studio-avatar.png'
import {Art} from './Art'
import {repo,renderer,guide,studioUrl} from './links'

const SceneBuilder=lazy(()=>import('./Viewer'))
const tool=location.hostname.split('.')[0]
const cards=[
  {id:'world',title:'World Builder',status:'Planned',description:'Build and edit SWG snapshots in your browser and connect to live servers.'},
  {id:'3d',title:'3D Studio',status:'Available',description:'Explore TRE archives, edit models, rig characters and export game assets.'},
  {id:'scene',title:'Scene Builder',status:'Preview',description:'Load a region from your TREs, place objects and render a miniature 3D scene.'},
  {id:'add',title:'Add your tool',status:'Contributor guide',description:'Share a kit item, propose a feature or submit a new tool for SWG Studio.'}
]
const PortalAgent=lazy(()=>import('./PortalAgent'))
function AgentButton(){
  const [requested,start]=useState(false)
  return requested?<Suspense fallback={<span>Connecting…</span>}><PortalAgent/></Suspense>:
    <button className="outline" onClick={()=>start(true)}>Connect Agent</button>
}
function Home(){
  return <main>
    <h1><img src={banner} alt="SWG Studio"/></h1>
    <p className="intro">Open-source, fan-made tools for <strong>Star Wars Galaxies</strong>.</p>
    <div className="divider">Choose your workspace</div>
    <div className="cards">{cards.map(({id,title,status,description})=>
      <a className={'card '+id} key={id} href={id==='add'?repo+'/tree/live/tools/addons':studioUrl(id)}>
        <Art id={id}/>
        <div className="copy">
          <h2>{title}</h2><p>{description}</p>
          <div className="launch"><span><i/>{status}</span><ArrowRight size={21}/></div>
        </div>
      </a>)}</div>
    <section className="community">
      <div><h2>Built by fans, open to everyone.</h2>
        <p>Our <a href={repo+'/blob/live/LICENSE'}>public-domain license</a> lets you use the code however you wish.<br/>Creators and artists, share your tools and ideas. Pull requests are welcome.</p></div>
      <a className="outline" href={repo+'/pulls'}>Contribute on GitHub <ArrowUpRight size={16}/></a>
    </section>
  </main>
}
function World(){
  return <main className="roadmap"><Art id="world"/><div className="divider">Planned</div>
    <h1>World Builder</h1>
    <p>Inspired by SWB and Webclient, this browser editor will let you create and edit SWG snapshots, sculpt terrain, and place and transform objects.</p>
    <p>Live connections to Core3, SWG Source and Bevy servers are planned.</p>
    <a className="outline" href={repo+'/issues'}>Share an idea <ArrowUpRight size={16}/></a>
  </main>
}
const active=cards.find(c=>c.id===tool)
if(active)document.title=active.title+' · SWG Studio'
createRoot(document.getElementById('root')!).render(<div className="portal">
  <header><nav>
    <a className="wordmark" href={studioUrl()}><img src={logo} alt=""/>SWG Studio</a>
    <a href={studioUrl('3d')} title="Choose a game folder or TRE archives in 3D Studio"><FolderOpen size={17}/>Asset packs</a>
    <AgentButton/>
    <a href={guide}><BookOpen size={17}/>Agent guide</a>
    <a className="outline" href={repo}>GitHub <ArrowUpRight size={16}/></a>
  </nav></header>
  {tool==='world'?<World/>:tool==='scene'?<Suspense fallback={<main>Loading Scene Builder…</main>}><SceneBuilder/></Suspense>:<Home/>}
  <footer><span>SWG Studio · Independent fan project</span><a href={renderer}>HD texture renderer <ArrowUpRight size={14}/></a></footer>
</div>)
