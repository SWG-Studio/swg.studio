const range=(n:number)=>Array.from({length:n},(_,i)=>i)

// Coordinates follow the original banner. Leave the circular landscape in front of the grid.
export function HeroMotion(){
  return <svg className="hero-motion" viewBox="0 0 1983 793" aria-hidden="true">
    <defs>
      <clipPath id="floor"><path d="M0 646H171Q281 755 432 755Q583 755 694 646H1983V793H0Z"/></clipPath>
      <clipPath id="projection"><circle cx="588" cy="394" r="102"/><path d="M468 457H699L601 574H565Z"/></clipPath>
      <linearGradient id="beam" x2="0" y2="1">
        <stop stopColor="#54ffff" stopOpacity=".05"/><stop offset="1" stopColor="#54ffff" stopOpacity=".55"/>
      </linearGradient>
    </defs>
    <g clipPath="url(#floor)">
      <rect y="646" width="1983" height="147" fill="#070e1c"/>
      <g stroke="#35dfd0" strokeWidth="1.75" opacity=".82">
        {range(33).map(i=><path key={i} d={`M${1004+(i-16)*65} 646L${1004+(i-16)*160} 793`}/>)}
        <path d="M0 647H1983"/>
        <g className="rows">
          {range(12).map(i=><path key={i} d={`M0 ${646+2*1.45**i}H1983`}/>)}
        </g>
      </g>
    </g>
    <g className="hologram">
      <g clipPath="url(#projection)">
        <rect x="458" y="270" width="250" height="306" fill="url(#beam)"/>
        <rect className="scan" x="458" y="576" width="250" height="32" fill="url(#beam)"/>
      </g>
    </g>
  </svg>
}

function Grid(){
  return <g stroke="currentColor" strokeWidth=".65" opacity=".5">
    {range(31).map(i=><path key={i} d={`M${70+9*i} 100 L${-250+i*30} 170`}/>)}
    {[100,104,110,119,132,151,177].map(y=><path key={y} d={`M0 ${y}H400`}/>)}
  </g>
}

function World(){
  return <>
    <circle className="sun" cx="146" cy="70" r="48" fill="#ff8434"/><circle className="moon" cx="216" cy="49" r="15" fill="#ffac56"/>
    <g className="flyby">
      <path d="M-72 1H0M-38 4H1" stroke="#ffe4be" opacity=".72" strokeWidth="1.3"/>
      <path d="M-6-6 5-2 21 2 6 4-4 8 0 3-7 2Z" fill="#18172b"/>
      <path d="M-4 0 10 1-3 3Z" fill="#fff2b4"/>
    </g>
    <path fill="#965261" d="M0 42l55 23 16 20 55 8 14-8 33-4 6-11 24 1 4 10 45 11 38-17 110-10v95H0Z"/>
    <path fill="#452e46" d="M0 31l43 10 5 29 40 9 6 13 65 13 81-14 29-19 14-42 48-3 9 26 60-20v127H0Z"/>
    <path fill="#df7950" d="M240 91l29-19 14-42 48-3-40 8-3 28-3-20-8 33zM25 40l18 1 5 29 40 9-46-5z"/>
    <path fill="#101528" d="M0 57l48 26 46 14 55 8 81-7 64-20 15-20 23 1 11 12 57-27v116H0Z"/>
    <Grid/>
    <g fill="none" stroke="#ffc886"><path d="M216 98V67m-56 42v-9m8 9v-5m-16 5v-6"/><ellipse className="signal" cx="216" cy="99" rx="16" ry="3"/><circle cx="216" cy="66" r="4" fill="#ff8533"/></g>
  </>
}

function Cube(){
  return <>
    <Grid/>
    <ellipse cx="200" cy="129" rx="83" ry="13" fill="none" stroke="#42ffe4" opacity=".5"/>
    <ellipse className="signal" cx="200" cy="129" rx="54" ry="8" stroke="#68ffe9" fill="none"/>
  </>
}

function Scene(){
  return <>
    <g className="bounds" stroke="currentColor" strokeDasharray="4 4" fill="none" opacity=".55">
      <path d="M80 89V26L200-22l120 48v63M80 26l120 50 120-50M200 76v64"/>
    </g>
    <g className="diorama">
    <path fill="#a95444" d="M80 84v14l120 51 120-51V84Z"/><path fill="#713947" d="M200 149V98l120-14v14Z"/>
    <path fill="#f7ae61" d="M80 84l120-49 120 49-120 51Z"/>
    <path fill="#c37147" d="M113 83l41-16 102-1 40 17-78 30-26-4Z"/>
    {[[150,80,.72],[208,75,1.15],[250,91,.63],[190,105,.55]].map(([x,y,s])=>
      <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
        <ellipse cx="12" cy="3" rx="40" ry="7" fill="#864442"/>
        <path fill="#ffe3a4" d="M-29 0v-15h4a25 22 0 0 1 50 0h4V0Q0 12-29 0"/>
        <path fill="#d8804b" d="M-5-37Q8-31 7-14l22-1V0Q16 5 4 5V-9l-31-4 50-4Q22-37-5-37"/>
        <path fill="#44263a" d="M10 4v-11l9-1V2ZM-22-5h6v3h-6Z"/>
      </g>)}
    {[[171,69],[247,64],[264,76],[135,91]].map(([x,y],i)=><g key={x} transform={`translate(${x} ${y}) scale(${i%2?.65:1})`} fill="#563043">
      <path d="M-4 0l2-33h4L4 0zm3-32v-36h2v36zm-4-12v-4H5v4z"/><circle cy="-68" r="2" fill="#ffae6d"/></g>)}
    </g>
  </>
}
export function Art({id}:{id:string}){
  // Independent coordinates, stable across re-renders and different for each card.
  let seed=Array.from(id).reduce((n,c)=>Math.imul(n,31)+c.charCodeAt(0),17)
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
  return <div className="card-art" aria-hidden="true">
    <svg className={'art a'+id} viewBox="0 0 400 160" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
    {range(92).map(i=><circle key={i} cx={random()*400} cy={random()*129} r={.4+random()**3*.85} fill="#ffe4bb" opacity=".7"/>)}
    {id==='world'?<World/>:id==='3d'?<Cube/>:id==='add'?<>
      <Grid/>
      <g fill="none" stroke="currentColor" transform="translate(200 74)">
        <circle className="orbit" r="62" strokeDasharray="6 6"/>
        <path d="M0-55 48-28V28L0 55-48 28V-28Z" fill="#143348" strokeWidth="3"/>
        <g className="satellites" fill="#dbf6ff">
          <circle cx="62" r="4"/><circle cx="-62" r="4"/>
        </g>
        <path className="plus" d="M-24 0H24M0-24V24" strokeWidth="10" strokeLinecap="round"/>
      </g>
    </>:<Scene/>}
    </svg>
    {id==='3d'&&<div className="cube-stage"><div className="mesh-cube">
      {range(6).map(i=><span key={i} style={{transform:(i<4?'rotateY('+i*90:'rotateX('+(i===4?90:-90))+'deg) translateZ(0.5em)'}}/>)}
    </div></div>}
  </div>
}
