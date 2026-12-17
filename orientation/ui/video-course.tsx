import {useRef,useState} from 'react';
import LessonMedia,{preview,type MediaStep} from './lesson-media';
type Quiz={kind:'quiz';module:number;prompt:string;choices:string[]};
type Finish={kind:'finish';module:number};
type Receipt={receipt:string;completed_at:string;acknowledgments:string[]};
type Props={email:string;steps:(MediaStep|Quiz|Finish)[];names:string[];ack:string[];initial:number;cycle:number;cycleKey:string;version:string;signoff:Receipt|null;owner:boolean;onLogout:()=>void;paused?:boolean};
export default function VideoCourse({email,steps,names,ack,initial,cycle,cycleKey,version,signoff,owner,onLogout,paused}:Props){
 const [pos,setPos]=useState(initial),[home,setHome]=useState(()=>{
  const invited=sessionStorage.getItem('orientation-open-course')==='1';
  sessionStorage.removeItem('orientation-open-course');
  return !invited&&initial<steps.length;
 });
 const [proof,setProof]=useState(signoff),[choice,choose]=useState<number|null>(null),[checks,check]=useState(ack.map(()=>false));
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[feedback,setFeedback]=useState('');
 const [replay,setReplay]=useState(0),[replaying,setReplaying]=useState(false);
 const pending=useRef(''),lock=useRef(false),heading=useRef<HTMLHeadingElement>(null);
 const step=steps[pos];
 const mediaIndex=steps.findLastIndex((s,i)=>i<=pos&&(s.kind==='film'||s.kind==='lesson'));
 const media=steps[mediaIndex] as MediaStep|undefined;
 const milestone=names[step?.module??names.length-1];
 async function advance(){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');
  try{
   pending.current ||=crypto.randomUUID();
   const response=await fetch('/orientation/service/progress',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({step:pos,id:pending.current,cycleKey,answer:choice,agreed:checks})});
   if(response.status===409){location.reload();return}
   if(!response.ok)throw Error('Your progress could not be saved. Please try again.');
   const data=await response.json();pending.current='';choose(null);
   if(data.passed){setPos(data.next);setFeedback('');setReplaying(false);if(data.signoff)setProof(data.signoff);heading.current?.focus()}
   else {setFeedback(data.explanation||'Review the explanation and try again.');setReplaying(true);setReplay(n=>n+1)}
  }catch(e){setError((e as Error).message)}finally{lock.current=false;setBusy(false)}
 }
 return <><header><div className="brand"><img src="/logo-transparent.png" alt="Chick-fil-A"/><span>Hueytown</span></div>
  <div className="headlinks">{owner&&<a href="/orientation/records">Learner records</a>}<button className="text-button" onClick={onLogout}>Not you? Switch account</button></div></header>
 <main className="learner"><p className="learner-identity">{email}</p>
 {paused?<article className="sheet"><h1>Course paused</h1><p>Your progress is saved. Ask your manager about your assignment.</p></article>
 :!step?<article className="sheet receipt"><p className="eyebrow">Orientation complete</p><h1 tabIndex={-1} ref={heading}>Orientation receipt</h1>
  {proof?.completed_at&&<><p>{email}</p><p>Round {cycle} · Version {version}</p><time dateTime={proof.completed_at}>{new Date(proof.completed_at).toLocaleString('en-US',{timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'})} Central</time>
   <p>Receipt <span data-testid="receipt-id">{proof.receipt}</span></p><ul>{proof.acknowledgments.map(a=><li key={a}>{a}</li>)}</ul><button onClick={()=>window.print()}>Print or save receipt</button></>}
 </article>:home?<article className="resume-home"><div className="resume-preview"><img src={preview} alt=""/><button className="primary" onClick={()=>setHome(false)}>Resume</button></div>
  <div className="sheet"><p className="eyebrow">Current milestone · {milestone}</p><h1 tabIndex={-1} ref={heading}>Welcome back</h1>
  <p>Next: {step.kind==='quiz'?step.prompt:step.kind==='finish'?'Review your acknowledgment':step.title}</p></div></article>
 :<article className="sheet"><p className="eyebrow">{milestone}</p><h1 tabIndex={-1} ref={heading}>{step.kind==='quiz'?'Checkpoint':step.kind==='finish'?'Finish orientation':step.title}</h1>
  {step.kind!=='finish'&&media&&<LessonMedia key={mediaIndex} step={media} version={version} replay={replay} onReplayDone={()=>setReplaying(false)}/>}
  {step.kind==='quiz'&&<section className="checkpoint" aria-label="Checkpoint"><h2>{step.prompt}</h2>
   {feedback&&<div role="status" className="feedback">{feedback} {replaying?'Replaying the explanation…':'You can try again.'}</div>}
   <fieldset disabled={busy||replaying}><legend>Choose an answer</legend>{step.choices.map((c,i)=><label className="option" key={c}><input type="radio" name="answer" checked={choice===i} onChange={()=>choose(i)}/>{c}</label>)}</fieldset></section>}
  {step.kind==='finish'&&<fieldset><legend>Review each acknowledgment to record your dated receipt.</legend>{ack.map((a,i)=><label className="option" key={a}><input type="checkbox" checked={checks[i]} onChange={e=>check(checks.map((v,j)=>j===i?e.target.checked:v))}/>{a}</label>)}</fieldset>}
  <div className="controls"><button className="primary" onClick={advance} disabled={busy||replaying||(step.kind==='quiz'&&choice===null)||(step.kind==='finish'&&!checks.every(Boolean))}>{busy?'Saving…':step.kind==='quiz'?'Check answer':step.kind==='finish'?'Sign and finish':'Continue'}</button></div>
  {error&&<p role="alert">{error}</p>}
 </article>}</main></>;
}
