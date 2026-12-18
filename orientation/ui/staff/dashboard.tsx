import {useEffect,useRef,useState} from 'react';
import {api,type Card} from './api';
import Board,{type BoardData} from './board';
import Channels from './channels';
import Conversation from './conversation';
const statuses=[
 {id:'all',title:'All cards',match:(_c:Card)=>true},
 {id:'practice',title:'Practicing',match:(c:Card)=>c.steps.some(s=>s.level!==3)},
 {id:'ready',title:'Sign-offs',match:(c:Card)=>!c.approved&&c.steps.length>0&&c.steps.every(s=>s.level===3)},
 {id:'fix',title:'Fix-it',match:(c:Card)=>c.steps.some(s=>s.level===1)},
];
type MessageHit={id:string;body:string;href:string};
export default function Dashboard({capabilities}:{capabilities:string[]}){
 const [board,setBoard]=useState<BoardData>(),[selected,setSelected]=useState(''),[query,setQuery]=useState('');
 const [channel,setChannel]=useState(''),[messages,setMessages]=useState<MessageHit[]>([]),[error,setError]=useState('');
 const search=useRef<HTMLInputElement>(null),root=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  let active=true;
  async function load(){
   try{
    const [data,inbox]=await Promise.all([api('channels'),api('inbox')]);
    if(active)setChannel(current=>data.channels.some((c:any)=>c.id===current)?current:data.channels[0]?.id||'');
    const results=await Promise.all([...data.channels.map(async(c:any)=>{
     const detail=await api('channel?channelId='+encodeURIComponent(c.id));
     return detail.messages.map((m:any)=>({id:m.id,body:m.body,href:'/orientation/channel?id='+c.id}));
    }),...inbox.threads.map(async(t:any)=>{
     const detail=await api('thread?assignmentId='+encodeURIComponent(t.assignmentId));
     return detail.messages.map((m:any)=>({id:m.id,body:m.body,href:'/orientation/thread?id='+t.assignmentId}));
    })]);
    if(active){setMessages(results.flat());setError('')}
   }catch(e){if(active){setMessages([]);setError((e as Error).message)}}
  }
  const refresh=()=>{if(!document.hidden)void load()};
  refresh();const timer=setInterval(refresh,15000);
  document.addEventListener('visibilitychange',refresh);
  return ()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',refresh)};
 },[]);
 useEffect(()=>{
  function key(e:KeyboardEvent){
   if(e.ctrlKey||e.metaKey||e.altKey||!(window.matchMedia('(min-width:1200px)').matches))return;
   if((e.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"]'))return;
   if(e.key==='/'){e.preventDefault();search.current?.focus();return}
   if(!['j','k','J','K'].includes(e.key))return;
   const cards=Array.from(root.current?.querySelectorAll<HTMLAnchorElement>('.board-card .card-link')||[]);
   if(!cards.length)return;
   e.preventDefault();const index=cards.indexOf(document.activeElement as HTMLAnchorElement);
   const direction=e.key.toLowerCase()==='j'?1:-1;
   cards[index<0?(direction===1?0:cards.length-1):(index+direction+cards.length)%cards.length].focus();
  }
  document.addEventListener('keydown',key);return ()=>document.removeEventListener('keydown',key);
 },[]);
 const filter=statuses.find(s=>s.id===selected)?.match;
 const hits=query.trim()?messages.filter(m=>m.body.toLowerCase().includes(query.trim().toLowerCase())):[];
 return <><div className="dashboard-narrow"><h1>Desktop dashboard</h1><p>Open on a screen at least 1200 pixels wide.</p><a href="/orientation/today">Back to Today</a></div>
 <div className="dashboard" ref={root}>
 <nav className="dashboard-nav" aria-label="Dashboard">
 <strong>Workspace</strong><a href="/orientation/dashboard">Board</a>
 <button onClick={()=>search.current?.focus()}>People</button>
 <button onClick={()=>setSelected(selected==='ready'?'':'ready')}>Sign-offs</button>
 <button onClick={()=>setSelected(selected==='fix'?'':'fix')}>Fix-it</button>
 <a href="/orientation/channels">Staff channels</a>
 {capabilities.some(c=>c==='grants.admin'||c==='templates.publish')&&<a href="/orientation/admin">Admin</a>}
 </nav>
 <div className="dashboard-center">
 <label className="dashboard-search">Search people, stations and messages<input ref={search} type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Press / to search"/></label>
 <p className="dashboard-help">J / K move between cards · Enter opens a card</p>
 <div className="dashboard-counts" role="group" aria-label="Board status counts">{statuses.map(s=><button key={s.id} title={s.id==='fix'?'Cards with a level 1 step':s.id==='ready'?'Every step is level 3, awaiting sign-off':s.id==='practice'?'Cards with steps still below level 3':'Every card you can read'} aria-pressed={selected===s.id} onClick={()=>setSelected(selected===s.id?'':s.id)}><strong>{board?.cards.filter(s.match).length??0}</strong>{s.title}</button>)}</div>
 <Board onData={setBoard} query={query.trim()} filter={filter}/>
 {query.trim()&&<section aria-label="Message search results"><h2>Messages</h2>{hits.length?<ul>{hits.map(m=><li key={m.id}><a href={m.href}>{m.body}</a></li>)}</ul>:<p>No matching messages.</p>}</section>}
 </div>
 <aside className="dashboard-dock" aria-label="Current staff channel"><p className="eyebrow">Staff only</p>{error&&<p role="alert">{error}</p>}
 {channel?<Conversation key={channel} channel channelId={channel}/>:<p>No staff channel available.</p>}
 <Channels onSelect={setChannel}/></aside>
 </div></>;
}
