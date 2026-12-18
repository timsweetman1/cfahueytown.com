import {useState} from 'react';
import {api} from './api';
import {Time,Unread,usePoll} from './comms-common';
export default function Inbox({learner=false}:{learner?:boolean}){
 const [rows,setRows]=useState<any[]>(),[error,setError]=useState('');
 async function refresh(){try{
 const [inbox,today]=await Promise.all([api('inbox'),api('today')]);
 const cards=learner?today.mine:[...today.training,...today.leading,...today.mine];
 const enriched=await Promise.all(inbox.threads.map(async(t:any)=>{
 const detail=await api('thread?assignmentId='+encodeURIComponent(t.assignmentId));
 return {...t,card:cards.find((c:any)=>c.id===t.assignmentId),at:detail.messages.at(-1)?.sentAt};}));
 const empty=cards.filter((c:any)=>!enriched.some(t=>t.assignmentId===c.id)).map((card:any)=>({assignmentId:card.id,card,unread:0}));
 setRows([...enriched,...empty].sort((a,b)=>(b.at||'').localeCompare(a.at||'')||a.assignmentId.localeCompare(b.assignmentId)));
 }catch(e){setError((e as Error).message)}}
 usePoll(refresh);
 return <><h1>{learner?'Messages':'Inbox'}</h1>{error&&<p role="alert">{error}</p>}<ul className="comms-list">{rows?.map(t=><li key={t.assignmentId}><a href={'/orientation/thread?id='+t.assignmentId}><strong>{t.card?.person.name} · {t.card?.station.title||'With-trainee'}</strong><Unread count={t.unread}/><p>{t.preview||'Start a conversation'}</p><Time at={t.at}/></a></li>)}</ul>{rows?.length===0&&<p>No conversations yet.</p>}</>;
}
