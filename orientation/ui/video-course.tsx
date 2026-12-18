import {useEffect,useMemo,useRef,useState} from 'react';
import HomeScreenHint from './home-screen-hint';
import LessonMedia,{preview,type MediaStep} from './lesson-media';
import {pressDirection,canAutoAdvance,segmentState,nextPosition,positionKey,previousClip,type Swipe} from './reel-nav';
type Quiz={kind:'quiz';module:number;prompt:string;choices:string[]};
type Finish={kind:'finish';module:number};
type Step=MediaStep|Quiz|Finish;
type Receipt={receipt:string;completed_at:string;acknowledgments:string[]};
type Props={email:string;steps:Step[];names:string[];ack:string[];initial:number;cycle:number;cycleKey:string;version:string;signoff:Receipt|null;owner:boolean;onLogout:()=>void;paused?:boolean};
const isMedia=(s:Step):s is MediaStep=>s.kind==='film'||s.kind==='lesson';
// Phones, phones held sideways and touch tablets get the full-screen player: chosen by capability, never by device name.
const reelsQuery='(max-width: 767.98px), (pointer: coarse)';
function useMatches(query:string){
 const [matches,setMatches]=useState(()=>matchMedia(query).matches);
 useEffect(()=>{const list=matchMedia(query),update=()=>setMatches(list.matches);update();list.addEventListener('change',update);return ()=>list.removeEventListener('change',update)},[query]);
 return matches;
}
export default function VideoCourse({email,steps,names,ack,initial,cycle,cycleKey,version,signoff,owner,onLogout,paused}:Props){
 useEffect(()=>{
  // Consume an invitation only on commit, never during a suspended render.
  sessionStorage.removeItem('orientation-open-course');
  const first=steps[initial];
  return ()=>{if(first&&isMedia(first))first.openingClip?.cancel()};
 },[initial,steps]);
 const [pos,setPos]=useState(initial),[home,setHome]=useState(()=>{
  const invited=sessionStorage.getItem('orientation-open-course')==='1';
  return !invited&&initial<steps.length;
 });
 const [proof,setProof]=useState(signoff),[choice,choose]=useState<number|null>(null),[checks,check]=useState(ack.map(()=>false));
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[feedback,setFeedback]=useState('');
 const [replay,setReplay]=useState(0),[replaying,setReplaying]=useState(false),[cue,setCue]=useState(''),[degraded,setDegraded]=useState(-1);
 // reached is the server's step; pos runs behind it only while a learner rewatches an earlier clip.
 const pending=useRef(''),lock=useRef(false),reached=useRef(initial),heading=useRef<HTMLHeadingElement>(null);
 const [fraction,setFraction]=useState(0),[tap,setTap]=useState(0),[nudge,setNudge]=useState(false);
 useEffect(()=>{setFraction(0)},[pos]);
 useEffect(()=>{const t=setTimeout(()=>{setTap(0);setNudge(false)},350);return ()=>clearTimeout(t)},[tap,nudge]);
 const press=useRef([0,0,0]);
 const touchFirst=useMatches(reelsQuery);
 const step=steps[pos];
 const mediaIndex=steps.findLastIndex((s,i)=>i<=pos&&isMedia(s));
 const media=steps[mediaIndex] as MediaStep|undefined;
 const milestone=names[step?.module??names.length-1];
 const stage=touchFirst&&!home&&!paused&&!!media&&!!step&&step.kind!=='finish'&&degraded!==mediaIndex;
 const ready=!!step&&!busy&&!replaying&&!(step.kind==='quiz'&&choice===null)&&!(step.kind==='finish'&&!checks.every(Boolean));
 // Checkpoints are separate cards on phones; back returns to their preceding clip.
 const previous=previousClip(steps,pos);
 const stories=useMemo(()=>steps.map((s,i)=>({s,i})).filter(({s})=>s.module===step?.module&&s.kind!=='finish'),[steps,step?.module]);
 const current=stories.findIndex(({i})=>i===pos);
 async function advance(answer=choice){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');
  try{
   pending.current ||=crypto.randomUUID();
   const response=await fetch('/orientation/service/progress',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({step:pos,id:pending.current,cycleKey,answer,agreed:checks})});
   if(response.status===409){location.reload();return}
   if(!response.ok)throw Error('Your progress could not be saved. Please try again.');
   const data=await response.json();pending.current='';choose(null);
   if(data.passed){if(stage&&step.kind==='quiz'){setFraction(1);setFeedback('Correct');await new Promise(r=>setTimeout(r,450))}reached.current=data.next;setPos(nextPosition(steps,pos,data.next));setReplay(0);setFeedback('');setReplaying(false);if(data.signoff)setProof(data.signoff);heading.current?.focus()}
   else {setFeedback(data.explanation||'Review the explanation and try again.');setReplaying(true);setReplay(n=>n+1)}
  }catch(e){setError((e as Error).message)}finally{lock.current=false;setBusy(false)}
 }
 // Going back replays the earlier clip from its start; saved progress is untouched, so Continue returns here.
 function goBack(){
  const clip=steps[previous];
  if(lock.current||!clip||!isMedia(clip))return;
  sessionStorage.removeItem(positionKey(version,clip.step));
  pending.current='';choose(null);setFeedback('');setReplaying(false);setError('');setPos(previous);heading.current?.focus();
 }
 // Taps and swipes share the progress gate; a refused checkpoint gesture records nothing.
 function swipe(direction:Swipe){
  setTap(direction);
  if(direction<0){if(previous<0)return false;goBack();return true}
  if(!ready){if(step.kind==='quiz')setNudge(true);return false;}void advance();return true;
 }
 function close(){if(lock.current)return;pending.current='';choose(null);setFeedback('');setReplaying(false);setError('');setPos(reached.current);setHome(true);setTimeout(()=>heading.current?.focus())}
 return <><header><div className="brand"><img src="/logo-transparent.png" alt="Chick-fil-A"/><span>Hueytown</span></div>
  <div className="headlinks">{owner&&<a href="/orientation/records">Learner records</a>}<button className="text-button" onClick={onLogout}>Not you? Switch account</button></div></header>
 <main className="learner"><p className="learner-identity">{email}</p>
 {paused?<article className="sheet"><h1>Course paused</h1><p>Your progress is saved. Ask your manager about your assignment.</p></article>
 :!step?<article className="sheet receipt"><p className="eyebrow">Orientation complete</p><h1 tabIndex={-1} ref={heading}>Orientation receipt</h1>
  {proof?.completed_at&&<><p>{email}</p><p>Round {cycle} · Version {version}</p><time dateTime={proof.completed_at}>{new Date(proof.completed_at).toLocaleString('en-US',{timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'})} Central</time>
   <p>Receipt <span data-testid="receipt-id">{proof.receipt}</span></p><ul>{proof.acknowledgments.map(a=><li key={a}>{a}</li>)}</ul><button onClick={()=>window.print()}>Print or save receipt</button></>}
 </article>:home?<article className="resume-home"><div className="resume-preview"><img src={preview} alt=""/><button className="primary" onClick={()=>setHome(false)}>Resume</button></div>
  <div className="sheet"><p className="eyebrow">Current milestone · {milestone}</p><h1 tabIndex={-1} ref={heading}>Welcome back</h1>
  <p>Next: {step.kind==='quiz'?step.prompt:step.kind==='finish'?'Review your acknowledgment':step.title}</p><HomeScreenHint/></div></article>
 :<article className={'sheet'+(stage?' reels':'')}>
  {stage&&<><div className="story-top"><div className="story-bars">{stories.map(({i},n)=>{const bar=segmentState(n,current,fraction);return <span key={i} data-state={bar.state}><i style={{transform:`scaleX(${bar.fill})`}}/></span>})}</div><p>{milestone} · {current+1} of {stories.length}</p></div>{tap!==0&&<span key={tap} className={'tap-flash '+(tap<0?'left':'right')} aria-hidden="true">{tap<0?'‹':'›'}</span>}</>}
  {stage&&<button className="reel-close" aria-label="Close player" onClick={close}>✕</button>}
  <div className="step-head">{stage&&cue&&<p className="reel-captions" aria-hidden="true">{cue}</p>}<p className="eyebrow">{milestone}</p><h1 tabIndex={-1} ref={heading}>{step.kind==='quiz'?'Checkpoint':step.kind==='finish'?'Finish orientation':step.title}</h1></div>
  {step.kind!=='finish'&&media&&(!stage||step.kind!=='quiz'||replaying)&&<LessonMedia key={mediaIndex} step={media} version={version} replay={replay} reels={stage} onCue={setCue} onSwipe={stage?swipe:undefined} onFallback={()=>setDegraded(mediaIndex)} onReplayDone={()=>setReplaying(false)} onProgress={f=>{if(isMedia(step))setFraction(f)}} onEnded={()=>{if(stage&&canAutoAdvance(step.kind,ready))void advance()}}/>}
  {stage&&step.kind==='quiz'&&!replaying&&[-1,1].map(d=><button key={d} className={'story-zone '+(d<0?'left':'right')} aria-label={d<0?'Previous clip':'Next clip'} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);press.current=[e.clientX,e.clientY,e.timeStamp]}} onPointerUp={e=>{const [x,y,t]=press.current,dx=e.clientX-x,dy=e.clientY-y;const direction=pressDirection(dx,dy,e.timeStamp-t,Math.hypot(dx,dy),d<0?0:innerWidth,innerWidth);if(direction)swipe(direction)}} onClick={e=>{if(!e.detail)swipe(d as Swipe)}}/>)}
  {step.kind==='quiz'&&<section className={'checkpoint'+(nudge?' nudge':'')} aria-label="Checkpoint"><h2>{step.prompt}</h2>
   {feedback&&<div role="status" className="feedback">{feedback} {feedback==='Correct'?'':replaying?'Replaying the explanation…':'You can try again.'}</div>}
   <fieldset disabled={busy||replaying}><legend>Choose an answer</legend>{step.choices.map((c,i)=><label className="option" key={c}><input type="radio" name="answer" checked={choice===i} onChange={()=>{choose(i);if(stage)void advance(i)}}/>{c}</label>)}</fieldset></section>}
  {step.kind==='finish'&&<fieldset><legend>Review each acknowledgment to record your dated receipt.</legend>{ack.map((a,i)=><label className="option" key={a}><input type="checkbox" checked={checks[i]} onChange={e=>check(checks.map((v,j)=>j===i?e.target.checked:v))}/>{a}</label>)}</fieldset>}
  {!stage&&<div className="controls">
   <button className="primary" onClick={()=>advance()} disabled={!ready}>{busy?'Saving…':step.kind==='quiz'?'Check answer':step.kind==='finish'?'Sign and finish':'Continue'}</button></div>}
  {error&&<p role="alert">{error}</p>}
 </article>}</main></>;
}
