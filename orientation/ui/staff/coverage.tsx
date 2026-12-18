import {useEffect,useState} from 'react';
import {api} from './api';
import {CardLink} from './cards';
function Decision({card,refresh}:{card:any;refresh:()=>Promise<void>}){
 const [date,setDate]=useState(()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Chicago'})),[reason,setReason]=useState('');
 const [person,setPerson]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function write(op:string,input:object){
  setBusy(true);setError('');
  try{await api(op,{commandId:crypto.randomUUID(),assignmentId:card.id,...input});setReason('');await refresh()}
  catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 return <><p>Trainers: {card.trainers.filter((t:any)=>t.assigned).map((t:any)=>t.name).join(', ')||'None assigned'}</p>
 <form className="fields" onSubmit={e=>{e.preventDefault();write('assign',{action:'staff',personId:person})}}>
 <label>Trainer or substitute<select required value={person} onChange={e=>setPerson(e.target.value)}><option value="">Choose trainer</option>{card.trainers.map((t:any)=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
 <button disabled={busy||!person}>Assign trainer</button></form>
 <form className="fields" onSubmit={e=>{e.preventDefault();if(reason.trim())write(card.approved?'reopen':'approve',{expectedRev:card.rev,reason:date+': '+reason.trim()})}}>
 <label>Decision date<input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label>
 <label>Reason<input required maxLength={480} value={reason} onChange={e=>setReason(e.target.value)}/></label>
 <button disabled={busy||!reason.trim()||(!card.approved&&!card.ready)}>{card.approved?'Reopen':'Sign off'}</button>
 </form>{error&&<p role="alert">{error}</p>}</>;
}
export default function Coverage(){
 const [data,setData]=useState<any>(),[error,setError]=useState('');
 async function refresh(){setData(await api('coverage'))}
 useEffect(()=>{refresh().catch(e=>setError(e.message))},[]);
 return <><h1>Leader coverage</h1>{error&&<p role="alert">{error}</p>}{data&&<>
 <section><h2>Current shift</h2><p>{data.shift.map((s:any)=>s.businessDate+' · '+s.label).join(', ')||'No current shift scheduled'}</p>
 <h2>Next shift</h2><p>{data.next?data.next.businessDate+' · '+data.next.label:'No next shift scheduled'}</p></section>
 <h2>My in-scope assignments</h2><ul className="today-list coverage-list">{data.assignments.map((card:any)=><li key={card.id} data-assignment={card.id}>
 <CardLink card={card}/><h3>Outstanding observations</h3>
 <p>{card.steps.filter((s:any)=>s.level!==3).map((s:any)=>s.title+' — '+(s.level===null?'Awaiting observation':'Level '+s.level)).join(' · ')||'All steps observed on their own'}</p>
 {card.approved&&<p>Signed off</p>}<Decision card={card} refresh={refresh}/></li>)}</ul>
 {!data.assignments.length&&<p>No assignments in your scope.</p>}</>}</>;
}
