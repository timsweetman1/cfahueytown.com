import {useEffect,useState} from 'react';
import {api,type Card} from './api';
import {CardLink} from './cards';
type Lane={id:string;title:string;takesCards:boolean};
export type BoardData={lanes:Lane[];cards:Card[]};
export default function Board({query='',filter,onData}:{query?:string;filter?:(card:Card)=>boolean;onData?:(data:BoardData)=>void}={}){
 const [data,setData]=useState<{lanes:Lane[];cards:Card[]}>(),[lane,setLane]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const [menu,setMenu]=useState('');
 async function refresh(){try{const next=await api('board');setData(next);onData?.(next);setLane(current=>current||next.lanes[0]?.id)}catch(e){setMessage((e as Error).message)}}
 useEffect(()=>{
  void refresh();
  const timer=setInterval(()=>{if(!document.hidden)void refresh()},15000);
  const visible=()=>{if(!document.hidden)void refresh()};
  document.addEventListener('visibilitychange',visible);
  return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible)};
 },[]);
 async function move(card:Card,stage:string,position?:number){
  setBusy(true);setMessage('');
  try{await api('move',{commandId:crypto.randomUUID(),assignmentId:card.id,stage,position,expectedRev:card.rev});setMenu('')}
  catch(e){setMessage((e as any).status===409?'Someone moved this first':(e as Error).message)}
  finally{await refresh();setBusy(false)}
 }
 function reorder(card:Card,cards:Card[],index:number,direction:number){
  const target=index+direction,neighbor=cards[target],beyond=cards[target+direction];
  const position=beyond?(neighbor.position+beyond.position)/2:neighbor.position+direction;
  void move(card,card.stage,position);
 }
 const visibleCards=data?.cards.filter(c=>(!filter||filter(c))&&(!query||`${c.person.name} ${c.station.title}`.toLowerCase().includes(query.toLowerCase())))||[];
 return <><h1>Station board</h1><p role="status">{message}</p>{!data?<p>Opening board…</p>:<>
 <label className="lane-picker">Lane<select value={lane} onChange={e=>setLane(e.target.value)}>{data.lanes.map(l=><option key={l.id} value={l.id}>{l.title}</option>)}</select></label>
 <div className="lanes">{data.lanes.filter(l=>!(filter||query)||visibleCards.some(c=>c.stage===l.id)).map(l=>{
  const cards=visibleCards.filter(c=>c.stage===l.id).sort((a,b)=>a.position-b.position||a.id.localeCompare(b.id));
  return <section className={'lane '+(lane===l.id?'active':'')} key={l.id} aria-label={l.title}><h2>{l.title}</h2><ol>{cards.map((card,index)=><li key={card.id} className={'board-card'+(filter?' count-match':'')}><CardLink card={card}/><small>Staff only</small><div className="moves">
  <button aria-expanded={menu===card.id} onClick={()=>setMenu(menu===card.id?'':card.id)}>Move to…</button>
  <button aria-label={'Up: '+card.station.title} disabled={busy||index===0} onClick={()=>reorder(card,cards,index,-1)}>Up</button>
  <button aria-label={'Down: '+card.station.title} disabled={busy||index===cards.length-1} onClick={()=>reorder(card,cards,index,1)}>Down</button></div>
  {menu===card.id&&<div className="move-menu" aria-label="Move to lane">{data.lanes.filter(target=>target.takesCards).map(target=><button key={target.id} disabled={busy||target.id===card.stage} onClick={()=>void move(card,target.id)}>{target.title}</button>)}</div>}</li>)}</ol>{!cards.length&&<p>No cards</p>}</section>;
 })}</div>{(filter||query)&&!visibleCards.length&&<p>No matching cards.</p>}</>}</>;
}
