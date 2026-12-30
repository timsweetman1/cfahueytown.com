import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react';
import HomeScreenHint from './home-screen-hint';
import {temporaryPlayerStorage} from './player-session';
import type {MediaStep} from './lesson-media';
import type {CardStep} from './lesson-card';
const LessonMedia=lazy(()=>import('./lesson-media'));
const LessonCard=lazy(()=>import('./lesson-card'));
const FirstShiftPlan=lazy(()=>import('./first-shift-plan'));
import {CheckpointChoices,PhoneCheckpoint,holdCorrect,usePhoneLayout,type Feedback} from './checkpoint';
import {canAutoAdvance,segmentState,nextPosition,positionKey,previousClip,type Swipe} from './reel-nav';
type Quiz={kind:'quiz';module:number;prompt:string;choices:string[];answer?:number;explanation?:string};
type Finish={kind:'finish';module:number};
type Step=MediaStep|CardStep|Quiz|Finish;
type Receipt={receipt:string;completed_at:string;acknowledgments:string[]};
type Props={email:string;displayName?:string;shiftPlan?:{title:string;detail:string}[];steps:Step[];names:string[];ack:string[];initial:number;cycle:number;cycleKey:string;version:string;signoff:Receipt|null;paused?:boolean;preview?:boolean};
const isMedia=(s:Step):s is MediaStep=>s.kind==='film'||s.kind==='lesson';
export default function VideoCourse({email,displayName,shiftPlan,steps,names,ack,initial,cycle,cycleKey,version,signoff,paused,preview=false}:Props){
 const [previewStorage]=useState(()=>preview?temporaryPlayerStorage():undefined);
 const storage=previewStorage??sessionStorage;
 useEffect(()=>{
  // Consume an invitation only on commit, never during a suspended render.
  if(preview)return;
  sessionStorage.removeItem('orientation-open-course');
  const first=steps[initial];
  return ()=>{if(first&&isMedia(first))first.openingClip?.cancel()};
 },[initial,steps,preview]);
 const [pos,setPos]=useState(initial),[home,setHome]=useState(initial<steps.length);
 const [availableAt,setAvailableAt]=useState(-1),[attempt,retry]=useState(0);
 const startedKey='orientation-player-started:'+cycleKey;
 const fresh=initial===0&&!storage.getItem(startedKey);
 function open(sound?:boolean){
  if(sound!==undefined)storage.setItem('orientation-player-sound',sound?'on':'off');
  storage.setItem(startedKey,'1');
  setAvailableAt(-1);setDegraded(-1);setHome(false);
 }
 useEffect(()=>{heading.current?.focus({preventScroll:true})},[home,pos,attempt]);
 const [proof,setProof]=useState(signoff),[choice,choose]=useState<number|null>(null),[checks,check]=useState(ack.map(()=>false));
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[feedback,setFeedback]=useState<Feedback|null>(null);
 const [cue,setCue]=useState(''),[degraded,setDegraded]=useState(-1);
 // Keep the displayed step in place for feedback or while rewatching an earlier clip.
 const pending=useRef(''),lock=useRef(false),reached=useRef(initial),heading=useRef<HTMLHeadingElement>(null);
 const [fraction,setFraction]=useState(0),[tap,setTap]=useState(0);
 useEffect(()=>{setFraction(0)},[pos]);
 useEffect(()=>{const t=setTimeout(()=>{setTap(0)},350);return ()=>clearTimeout(t)},[tap]);
 const phone=usePhoneLayout(),touchFirst=preview||phone;
 const step=steps[pos];
 const mediaIndex=steps.findLastIndex((s,i)=>i<=pos&&(isMedia(s)||s.kind==='card'));
 const media=steps[mediaIndex];
 const milestone=names[step?.module??names.length-1];
 const stage=touchFirst&&!home&&!paused&&!!step&&isMedia(step)&&degraded!==mediaIndex;
 const readable=availableAt===pos||(preview&&degraded===pos);
 const ready=!!step&&!busy&&!feedback&&(!isMedia(step)||readable)&&!(step.kind==='quiz'&&choice===null)&&!(step.kind==='finish'&&!checks.every(Boolean));
 const previous=preview?pos-1:previousClip(steps,pos);
 const stories=useMemo(()=>steps.map((s,i)=>({s,i})).filter(({s})=>s.module===step?.module&&s.kind!=='finish'),[steps,step?.module]);
 const current=stories.findIndex(({i})=>i===pos);
 function moveOn(){
  setAvailableAt(-1);setDegraded(-1);
  choose(null);setFeedback(null);setPos(preview?pos+1:nextPosition(steps,pos,reached.current));heading.current?.focus();
 }
 async function advance(answer=choice){
  if(lock.current||feedback||(isMedia(step)&&!readable))return;
  lock.current=true;setBusy(true);setError('');
  try{
   if(preview){
    if(step.kind==='quiz'){
     const passed=answer===step.answer;
     setFeedback({passed,answer:step.answer!,explanation:step.explanation,selected:answer??undefined});
     if(!passed)return;
     await holdCorrect();
    }
    moveOn();
    return;
   }
   pending.current ||=crypto.randomUUID();
   const response=await fetch('/orientation/service/progress',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({step:pos,id:pending.current,cycleKey,answer,agreed:checks})});
   if(response.status===409){location.reload();return}
   if(!response.ok)throw Error('Your progress could not be saved. Please try again.');
   const data=await response.json();pending.current='';reached.current=data.next;
   if(data.signoff)setProof(data.signoff);
   if(step.kind==='quiz'){
    setFeedback(data);
    if(!data.passed)return;
    await holdCorrect();
   }
   moveOn();
  }catch{setError('Your progress could not be saved. Check your connection and try again.')}finally{lock.current=false;setBusy(false)}
 }
 // Going back replays the earlier clip from its start; saved progress is untouched, so Continue returns here.
 function goBack(){
  const clip=steps[previous];
  if(lock.current||!clip||(!preview&&!isMedia(clip)))return;
  if(isMedia(clip))storage.removeItem(positionKey(cycleKey,clip.step));
  setAvailableAt(-1);setDegraded(-1);
  pending.current='';choose(null);setFeedback(null);setError('');setPos(previous);heading.current?.focus();
 }
 // Only a full-screen clip has gesture controls.
 function swipe(direction:Swipe){
  setTap(direction);
  if(direction<0){if(previous<0)return false;goBack();return true}
  if(!ready||error)return false;void advance();return true;
 }
 function close(){
  if(lock.current)return;
  if(preview){location.assign('/orientation/owner');return}
  // Keep an open review or an unsaved answer intact across Close and Resume.
  if(isMedia(step)&&!error)setPos(reached.current)
  setHome(true);
 }
 const storyProgress=<div className="story-top"><div className="story-bars">{stories.map(({i},n)=>{const bar=segmentState(n,current,fraction);return <span key={i} data-state={bar.state}><i style={{transform:`scaleX(${bar.fill})`}}/></span>})}</div><p>{milestone} · {current+1} of {stories.length}</p></div>;
 return <main className={'learner'+(preview?' manager-story-preview':'')}>
 {preview?<a className="preview-return" href="/orientation/owner">Back to manager home</a>:<p className="learner-identity">{email}</p>}
 {paused?<article className="sheet"><h1 tabIndex={-1} ref={heading}>Course paused</h1><p>Your progress is saved. Ask your manager about your assignment.</p></article>
 :!step&&preview?<article className="sheet"><h1 tabIndex={-1} ref={heading}>End of preview</h1><button onClick={()=>location.reload()}>Preview again</button></article>
 :!step?<article className="sheet receipt"><p className="eyebrow">Orientation complete</p><h1 tabIndex={-1} ref={heading}>Orientation receipt</h1>
  {proof?.completed_at&&<><p>{email}</p><p>Round {cycle} · Version {version}</p><time dateTime={proof.completed_at}>{new Date(proof.completed_at).toLocaleString('en-US',{timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'})} Central</time>
   <p>Receipt <span data-testid="receipt-id">{proof.receipt}</span></p><ul>{proof.acknowledgments.map(a=><li key={a}>{a}</li>)}</ul><button onClick={()=>window.print()}>Print or save receipt</button></>}
  <Suspense fallback={<p>Opening your shift plan…</p>}><FirstShiftPlan email={email} cycle={cycle} displayName={displayName} shiftPlan={shiftPlan}/></Suspense>
 </article>:home?<article className="resume-home course-start"><div className="sheet">
  <p className="eyebrow">{preview?'Manager preview':cycle>1?'Recertification · Round '+cycle:'Team member orientation'}</p>
  <h1 tabIndex={-1} ref={heading}>{fresh?(cycle>1?'A fresh start':'Welcome to Hueytown'):'Welcome back'}</h1>
  <p>{fresh?(cycle>1?'Complete every lesson and checkpoint, then sign again. Your previous receipt stays on file.':'Learn how we serve our guests. Then practice a decision you’ll make on shift.'):'Your place is saved.'}</p>
  <div className="course-next"><strong>{milestone}</strong>
   <p>Next: {step.kind==='quiz'?step.prompt:step.kind==='finish'?'Review your acknowledgment':step.title}</p>
  </div>
  <div className="course-actions">
   {fresh&&isMedia(step)?<>
    <button className="primary" onClick={()=>open(true)}>Start with sound</button>
    <button onClick={()=>open(false)}>Watch quietly with captions</button>
   </>:<button className="primary" onClick={()=>open()}>{fresh?'Start orientation':'Resume'}</button>}
  </div>
  {!preview&&!fresh&&<HomeScreenHint/>}
 </div></article>
 :touchFirst&&step.kind==='quiz'?<PhoneCheckpoint storyProgress={preview?storyProgress:undefined} key={pos} moduleName={milestone} prompt={step.prompt}
   choices={step.choices} choice={choice} feedback={feedback} busy={busy} disabled={busy||!!error} error={error}
   onChoose={i=>{choose(i);void advance(i)}} onSave={()=>advance()} onNext={moveOn} onClose={close}/>
 :<article className={'sheet'+(stage?' reels':'')+(preview&&step.kind==='card'?' preview-card':'')}>
  {(stage||(preview&&step.kind==='card'))&&<>{storyProgress}{tap!==0&&<span key={tap} className={'tap-flash '+(tap<0?'left':'right')} aria-hidden="true">{tap<0?'‹':'›'}</span>}</>}
  {stage&&<button className="reel-close" aria-label="Close player" onClick={close}>✕</button>}
  <div className="step-head">{stage&&cue&&<p className="reel-captions" aria-hidden="true">{cue}</p>}<p className="eyebrow">{milestone}</p><h1 tabIndex={-1} ref={heading}>{step.kind==='quiz'?'Checkpoint':step.kind==='finish'?'Finish orientation':step.title}</h1></div>
  {step.kind!=='finish'&&media&&<Suspense fallback={<p className="clip-loading">Opening lesson…</p>}>
   {media.kind==='card'?<LessonCard preview={preview} step={media} key={mediaIndex} version={version}/>:isMedia(media)&&
   <LessonMedia previewStorage={previewStorage} key={mediaIndex+':'+attempt} step={media} version={version} cycleKey={cycleKey} autoPlay={isMedia(step)} reels={stage}
   busy={busy} onAvailable={ok=>setAvailableAt(ok?mediaIndex:-1)} onContinue={()=>advance()}
   onRetry={()=>{setAvailableAt(-1);setDegraded(-1);retry(n=>n+1)}}
   onCue={setCue} onSwipe={stage?swipe:undefined} onFallback={()=>setDegraded(mediaIndex)}
   onProgress={f=>{if(isMedia(step))setFraction(f)}} onEnded={()=>{if(stage&&!error&&canAutoAdvance(step.kind,ready))void advance()}}/>}
  </Suspense>}
  {step.kind==='quiz'&&<section className="checkpoint" aria-label="Checkpoint"><h2>{step.prompt}</h2>
   <CheckpointChoices choices={step.choices} choice={choice} feedback={feedback} disabled={busy||!!error} onChoose={choose}/>
  </section>}
  {step.kind==='finish'&&<fieldset><legend>{preview?'Review the acknowledgments learners see before finishing.':'Review each acknowledgment to record your dated receipt.'}</legend>{ack.map((a,i)=><label className="option" key={a}><input type="checkbox" checked={checks[i]} onChange={e=>check(checks.map((v,j)=>j===i?e.target.checked:v))}/>{a}</label>)}</fieldset>}
  {!stage&&<div className="controls">
   {preview&&previous>=0&&<button disabled={busy||!!feedback} onClick={goBack}>Previous</button>}
   {feedback?(!feedback.passed&&<button className="primary" onClick={moveOn}>Next</button>):
    <button className="primary" onClick={()=>advance()} disabled={!ready}>{busy?'Saving…':step.kind==='quiz'?'Check answer':step.kind==='finish'?(preview?'Finish preview':'Sign and finish'):error?'Retry save':'Continue'}</button>}</div>}
  {error&&<div role="alert" className="save-error">{error}
   {stage&&<button className="primary" disabled={!ready} onClick={()=>advance()}>Retry save</button>}
  </div>}
 </article>}</main>;
}
