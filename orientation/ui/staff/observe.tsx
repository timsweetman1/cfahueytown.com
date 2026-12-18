import {useEffect,useRef,useState} from 'react';
import {api,type Step} from './api';
import {enqueue,status,subscribe} from './queue';
import Handoffs from './handoffs';
import {Dots} from './cards';
export default function Observe(){
 const id=new URLSearchParams(location.search).get('id')||'';
 const [data,setData]=useState<any>(),[error,setError]=useState(''),[selected,setSelected]=useState('');
 const [seen,setSeen]=useState(''),[toRepeat,setToRepeat]=useState(''),[,render]=useState(0);
 const [undo,setUndo]=useState<any>(null),[corrects,setCorrects]=useState<string>();
 const lastTap=useRef(0);
 const refresh=()=>api('assignment?id='+encodeURIComponent(id)).then(result=>{setData(result);setSelected(s=>s||result.assignment.sections[0]?.steps[0]?.key)}).catch(e=>setError(e.message));
 useEffect(()=>{void refresh();return subscribe(()=>render(n=>n+1))},[id]);
 useEffect(()=>{
  const saved=(event:Event)=>{
   const {entry,observation}=(event as CustomEvent).detail;
   if(entry.assignmentId!==id)return;
   void refresh();
   if(!entry.corrects)setUndo({id:observation.id,step:entry.step,level:entry.priorLevel??null});
  };
  window.addEventListener('orientation:observed',saved);
  return ()=>window.removeEventListener('orientation:observed',saved);
 },[id]);
 useEffect(()=>{if(!undo)return;const timer=setTimeout(()=>setUndo(null),5000);return ()=>clearTimeout(timer)},[undo]);
 if(error)return <><h1>Not found</h1><p role="alert">{error}</p></>;
 if(!data)return <p>Opening assignment…</p>;
 const a=data.assignment,steps:Step[]=a.sections.flatMap((s:any)=>s.steps),step=steps.find(s=>s.key===selected);
 function tap(level:number,correction?:string,stepKey=selected){
  if(Date.now()-lastTap.current<600||['Saving…','Waiting for connection'].includes(status(id,stepKey)))return;
  lastTap.current=Date.now();
  const commandId=crypto.randomUUID(),priorLevel=steps.find(s=>s.key===stepKey)?.level??null;
  enqueue({commandId,assignmentId:id,step:stepKey,level,priorLevel,observedAt:new Date().toISOString(),seen,toRepeat,...((correction||corrects)?{corrects:correction||corrects}:{})});
  setCorrects(undefined);setSeen('');setToRepeat('');
 }
 function undoTap(){
  const saved=undo;setUndo(null);setSelected(saved.step);
  if(saved.level===null){setCorrects(saved.id);return}
  lastTap.current=0;tap(saved.level,saved.id,saved.step);
 }
 return <><h1>{a.station.title}</h1><p>{a.person.name}</p><Dots steps={steps}/><p><a href={'/orientation/thread?id='+id}>With-trainee messages</a></p><Handoffs assignment={a}/>
 <label className="step-picker">Practice step<select value={selected} onChange={e=>{setSelected(e.target.value);setCorrects(undefined)}}>{steps.map(s=><option key={s.key} value={s.key}>{s.title}</option>)}</select></label>
 <section className="observation" aria-label="Record observation"><h2>{step?.title}</h2>
 {corrects&&<p role="status">Choose the correct level to replace the first observation. The original will stay in history.</p>}
 <div className="levels">{[1,2,3].map(level=><button key={level} onClick={()=>tap(level)}><b>{level}</b> {data.levelLabels[level]}</button>)}</div>
 <p role="status">{status(id,selected)}</p>
 <details><summary>Add note</summary><label>Seen<textarea maxLength={1000} value={seen} onChange={e=>setSeen(e.target.value)}/></label><label>To repeat<textarea maxLength={1000} value={toRepeat} onChange={e=>setToRepeat(e.target.value)}/></label></details>
 </section><ul className="step-list">{steps.map(s=><li key={s.key}><button onClick={()=>{setSelected(s.key);setCorrects(undefined)}} aria-current={s.key===selected?'step':undefined}><Dots steps={[s]}/>{s.title}</button><small role="status">{status(id,s.key)}</small></li>)}</ul>
 {undo&&<div className="undo" role="status">Observation saved <button onClick={undoTap}>Undo</button></div>}</>;
}
