import {useEffect,useState} from 'react';
import {api,type Card} from './api';
import {restore} from './queue';
import Coverage from './coverage';
import Observe from './observe';
import Board from './board';
import Dashboard from './dashboard';
import {CardLink} from './cards';

import Inbox from './inbox';
import Conversation from './conversation';
import Channels from './channels';
import Handoffs from './handoffs';
function Today(){
 const [data,setData]=useState<any>(),[error,setError]=useState('');
 useEffect(()=>{api('today').then(setData).catch(e=>setError(e.message))},[]);
 return <><h1>Trainer Today</h1>{error&&<p role="alert">{error}</p>}{!data?<p>Opening today…</p>:<>
 <p>{data.shift?.length?data.shift.map((s:any)=>s.label).join(', '):'No current shift scheduled'} · My trainees</p>
 <ul className="today-list">{[...data.training,...data.leading].map((c:Card&{handoff?:string})=><li key={c.id}><CardLink card={c}/><p>Practicing: {c.steps.filter(s=>s.level!==3).map(s=>s.title).join(' · ')||'Ready for review'}</p>{c.handoff&&<p>{c.handoff}</p>}</li>)}</ul>
 {!data.training.length&&!data.leading.length&&<p>No trainees assigned.</p>}</>}</>;
}
export default function Staff({route,email,capabilities}:{route:string;email:string;capabilities:string[]}){
 useEffect(()=>restore(email),[email]);
 return <main className={route==='dashboard'?'staff dashboard-page':'staff'}><link rel="stylesheet" href="/orientation-ui/staff.css"/><nav aria-label="Training"><a className="desktop-entry" href="/orientation/dashboard">Desktop dashboard</a>{capabilities.includes('training.lead')&&<a href="/orientation/coverage">Coverage</a>}{capabilities.some(c=>c==='grants.admin'||c==='templates.publish')&&<a href="/orientation/admin">Admin</a>}<a href="/orientation/today">Today</a><a href="/orientation/board">Station board</a><a href="/orientation/inbox">Inbox</a><a href="/orientation/channels">Channels</a><a href="/orientation/handoffs">Handoffs</a><a href="/orientation/course">My orientation</a></nav><p className="eyebrow">Staff only</p>{route==='dashboard'?<Dashboard capabilities={capabilities}/>:route==='coverage'?<Coverage/>:route==='inbox'?<Inbox/>:route==='thread'?<Conversation/>:route==='channels'?<Channels/>:route==='channel'?<Conversation channel/>:route==='handoffs'?<><h1>Staff handoffs</h1><Handoffs/></>:route==='board'?<Board/>:route==='assignment'?<Observe/>:<Today/>}</main>;
}
