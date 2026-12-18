import {useState} from 'react';
import {api} from './api';
import {Time,usePoll} from './comms-common';
export default function Handoffs({assignment}:{assignment?:any}){
 const [rows,setRows]=useState<any[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [owner,setOwner]=useState(''),[note,setNote]=useState(''),[open,setOpen]=useState(false);
 async function refresh(){try{
 const cards=assignment?[assignment]:await api('today').then(t=>[...t.training,...t.leading]);
 setRows((await Promise.all(cards.map(async(a:any)=>(await api('handoffs?assignmentId='+a.id)).handoffs.map((h:any)=>({...h,title:a.station.title}))))).flat());
 }catch(e){setError((e as Error).message)}}
 usePoll(refresh,assignment?.id);
 async function write(input:object){setBusy(true);setError('');try{await api('handoff',{...input,commandId:crypto.randomUUID()});setNote('');setOpen(false);await refresh()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <section><h2>Handoffs</h2>{error&&<p role="alert">{error}</p>}
 {assignment&&<><button onClick={()=>setOpen(!open)} aria-expanded={open}>Hand off</button>{open&&<form className="fields" onSubmit={e=>{e.preventDefault();void write({assignmentId:assignment.id,action:'post',kind:'follow_up',nextOwner:owner,note})}}><label>Next trainer<select required value={owner} onChange={e=>setOwner(e.target.value)}><option value="">Choose a trainer</option>{assignment.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><label>Handoff note<textarea required maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/></label><button disabled={busy} className="primary">Send handoff</button></form>}</>}
 <ul className="comms-list">{rows.map(h=><li key={h.id}><strong>{h.title}</strong><p>{h.note}</p><Time at={h.postedAt}/>{h.acknowledgedAt?<p role="status">Acknowledged</p>:<p><button disabled={busy} onClick={()=>void write({assignmentId:h.assignmentId,action:'acknowledge',handoffId:h.id,expectedRev:h.rev})}>Acknowledge</button><small> Receiver only</small></p>}</li>)}</ul>{!rows.length&&<p>No handoffs yet.</p>}</section>;
}
