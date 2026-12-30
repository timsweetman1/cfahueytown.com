import {useLayoutEffect,useEffect,useRef,useState,useImperativeHandle,type Ref} from 'react';
import {poster,type MediaStep} from './lesson-media';
import {mediaQuery,type PlayerStorage} from './player-session';
import {positionKey,pressDirection,slop,tapMs,type Swipe} from './reel-nav';
export type Playback={pause:()=>void;resume:()=>void};
type Props={
 previewStorage?:PlayerStorage;controls:Ref<Playback>;cycleKey:string;canAdvance:boolean;onPlayable:()=>void;
 src:string;prepared?:HTMLVideoElement;step:MediaStep;version:string;autoPlay:boolean;
 onError:()=>void;onCaptionsError:()=>void;onTranscript:(opener:HTMLElement)=>void;onResume:()=>void;onCue:(text:string)=>void;
 onSwipe?:(direction:Swipe)=>boolean;onEnded:()=>void;onProgress:(fraction:number)=>void;
};
export default function ReelPlayer(props:Props){
 const {src,prepared,step,version,autoPlay,onTranscript,onSwipe}=props;
 const storage=props.previewStorage??sessionStorage;
 const hints=props.previewStorage??localStorage;
 const surface=useRef<HTMLDivElement>(null);
 const video=useRef<HTMLVideoElement>(null),alive=useRef(true),visible=useRef(true),hold=useRef(false),timer=useRef<ReturnType<typeof setTimeout>>(undefined),flashTimer=useRef<ReturnType<typeof setTimeout>>(undefined),bumpTimer=useRef<ReturnType<typeof setTimeout>>(undefined);
 const drag=useRef<{x:number;y:number;t:number;far:number}|null>(null);
 const [muted,setMuted]=useState(()=>storage.getItem('orientation-player-sound')!=='on');
 const [chip,setChip]=useState(()=>muted&&!storage.getItem('orientation-player-hint'));
 const [held,setHeld]=useState(false),[stopped,setStopped]=useState(false),[flash,setFlash]=useState(false),[bump,setBump]=useState(false),[blocked,setBlocked]=useState(false),[captions,setCaptions]=useState(true),[cue,setCue]=useState(''),[time,setTime]=useState(0);
 const [hint,setHint]=useState(()=>!hints.getItem('orientation-stories-hint'));
 const dismiss=()=>setHint(false);
 useEffect(()=>{if(onSwipe)hints.setItem('orientation-stories-hint','1')},[!!onSwipe]);
 const key=positionKey(props.cycleKey,step.step);
 const chapters=step.chapters||[{start:0,title:step.title}];
 const callbacks=useRef(props);callbacks.current=props;
 // A queued ended event, a pointer release or a delayed play() must not
 // dismiss the transcript. Only an explicit playback action releases it.
 const reading=useRef(false);
 useImperativeHandle(props.controls,()=>({
  pause(){
   reading.current=true;clearTimeout(timer.current);drag.current=null;hold.current=false;setHeld(false);
   if(video.current){video.current.autoplay=false;video.current.pause()}
   setStopped(true);
  },
  resume(){
   // The end of a long transcript may be below the player on desktop.
   if(!visible.current){video.current?.scrollIntoView({block:'center'});visible.current=true}
   void play()
  }
 }));
 const save=()=>{const v=video.current;if(v?.readyState&&storage.getItem('orientation-player-hint'))storage.setItem(key,String(v.currentTime))};
 async function play(){
  const v=video.current;if(!v||document.hidden||!visible.current)return;
  if(reading.current){reading.current=false;callbacks.current.onResume()}
  try{
   await v.play();
   if(alive.current&&!reading.current){setBlocked(false);setStopped(false)}
  }catch(error){
   if((error as DOMException).name==='AbortError'||!alive.current)return;
   // Don't let a later native autoplay attempt run behind the Play button.
   v.autoplay=false;v.pause();setStopped(true);setBlocked(true);
  }
 }
 function sound(){
  const next=!muted;setMuted(next);if(video.current)video.current.muted=next;
  storage.setItem('orientation-player-sound',next?'off':'on');
  storage.setItem('orientation-player-hint','1');setChip(false);setFlash(true);
  clearTimeout(flashTimer.current);flashTimer.current=setTimeout(()=>setFlash(false),700);
 }
 // A middle tap pauses or plays; the mark stays until playback resumes.
 function toggle(){const v=video.current!;if(v.paused)void play();else{v.pause();setStopped(true)}}
 function jump(index:number){const v=video.current;if(v?.readyState){v.currentTime=chapters[Math.max(0,Math.min(index,chapters.length-1))].start;setTime(v.currentTime);save()}}
 // A hold only resumes, so letting go never also navigates; a cancelled pointer does nothing else.
 // Full screen, a tap goes back (left third), pauses or plays (middle) or goes forward, and a drag may swipe; elsewhere a still tap toggles sound.
 function release(end?:React.PointerEvent){
  clearTimeout(timer.current);const d=drag.current,nav=callbacks.current.onSwipe;drag.current=null;
  if(hold.current){hold.current=false;setHeld(false);if(end)void play();return}
  if(!end||!d)return;
  if(!nav){sound();return}
  const box=video.current!.getBoundingClientRect();
  dismiss();
  const direction=pressDirection(end.clientX-d.x,end.clientY-d.y,end.timeStamp-d.t,d.far,end.clientX-box.left,box.width);
  if(direction==='toggle'){toggle();return}
  if(direction&&!nav(direction)){setBump(true);clearTimeout(bumpTimer.current);bumpTimer.current=setTimeout(()=>setBump(false),350)}
 }
 // Overlay captions for the full-screen layout, which stay readable while held.
 useEffect(()=>{callbacks.current.onCue(captions?cue:'')},[cue,captions]);
 // Adopt the already-authorized, detached element instead of making a
 // second request for a private, non-cacheable video.
 useLayoutEffect(()=>{
  alive.current=true;storage.setItem('orientation-player-hint','1');
  const v=video.current=prepared||document.createElement('video');
  v.preload='metadata';v.playsInline=true;v.poster=poster;v.muted=muted;
  const track=document.createElement('track');
  track.kind='captions';track.srclang='en';track.label='English';track.default=true;
  track.src=mediaQuery(version,step.step,!!props.previewStorage)+'captions';
  v.append(track);
  const saved=Number(storage.getItem(key));
  const metadata=()=>{
   const at=Math.min(Math.max(0,saved-2),Math.max(0,v.duration-0.1));
   if(at)v.currentTime=at;
   track.track.mode=captions?'showing':'hidden';
  };
  v.onloadedmetadata=metadata;
  v.ontimeupdate=()=>{const c=callbacks.current;if(c.onSwipe)c.onProgress(v.currentTime/v.duration);else setTime(v.currentTime);save()};
  v.onpause=()=>{save();if(!hold.current&&v.paused)setStopped(true)};
  v.onplay=()=>{if(reading.current)v.pause()};
  v.onended=()=>{if(!reading.current){const c=callbacks.current;c.onProgress(1);c.onEnded()}};
  v.oncanplay=()=>callbacks.current.onPlayable();
  v.onerror=()=>{if(alive.current)callbacks.current.onError()};
  if(!prepared)v.src=src;
  else if(v.readyState)metadata();
  surface.current!.prepend(v);
  if(v.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA)callbacks.current.onPlayable();
  const trackError=()=>callbacks.current.onCaptionsError();
  const cues=()=>setCue(Array.from(track.track.activeCues||[]).map(c=>(c as VTTCue).text).join('\n'));
  track.addEventListener('error',trackError);track.track.addEventListener('cuechange',cues);
  const hide=()=>{if(document.hidden){v.pause();save()}};
  const observer=new IntersectionObserver(entries=>{visible.current=entries[0].isIntersecting;if(!visible.current){v.pause();save()} });observer.observe(v);
  document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',save);
  return ()=>{
   save();alive.current=false;clearTimeout(timer.current);clearTimeout(flashTimer.current);clearTimeout(bumpTimer.current);
   callbacks.current.onCue('');observer.disconnect();track.removeEventListener('error',trackError);track.track.removeEventListener('cuechange',cues);
   document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',save);
   v.onplay=v.onpause=v.onended=v.onerror=v.ontimeupdate=v.onloadedmetadata=v.oncanplay=null;
   v.pause();v.removeAttribute('src');track.removeAttribute('src');v.load();v.remove();
  };
 },[src]);
 // Keep the same video beside desktop questions, but stop playback on entry.
 useLayoutEffect(()=>{
  const v=video.current!;
  v.autoplay=autoPlay;
  setStopped(!autoPlay);
  if(autoPlay)void play();else v.pause();
 },[src,autoPlay]);
 return <div className={'reel'+(held?' held':'')+(bump?' bump':'')} tabIndex={0} role="group" aria-label="Video player" onClickCapture={()=>{if(onSwipe&&hint)dismiss()}} onKeyDown={e=>{
  if(e.target!==e.currentTarget)return;
  const v=video.current!;const index=Math.max(0,chapters.findLastIndex(c=>c.start<=v.currentTime));
  if(['m','M',' ','ArrowLeft','ArrowRight'].includes(e.key))e.preventDefault();
  if(e.key.toLowerCase()==='m')sound();
  if(e.key===' ')toggle();
  if(e.key==='ArrowLeft')jump(index-1);if(e.key==='ArrowRight')jump(index+1);
 }}>
  <div ref={surface} className="reel-surface" onPointerDown={e=>{if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY,t:e.timeStamp,far:0};hold.current=false;timer.current=setTimeout(()=>{hold.current=true;setHeld(true);video.current?.pause()},tapMs)}}
   onPointerMove={e=>{const d=drag.current;if(onSwipe&&d&&!hold.current){d.far=Math.max(d.far,Math.hypot(e.clientX-d.x,e.clientY-d.y));if(d.far>slop)clearTimeout(timer.current)}}}
   onPointerUp={e=>release(e)} onPointerCancel={()=>release()} onContextMenu={e=>e.preventDefault()}
>
  {onSwipe&&[-1,1].map(d=><button key={d} disabled={d===1&&!props.canAdvance} className={'story-zone '+(d<0?'left':'right')} aria-label={d<0?'Previous clip':'Next clip'} onClick={e=>{if(e.detail===0){dismiss();onSwipe(d as Swipe)}}}/>)}
  {onSwipe&&<button className="story-zone mid" aria-label={stopped?'Play':'Pause'} onClick={e=>{if(e.detail===0){dismiss();toggle()}}}/>}
  </div>
  {!onSwipe&&<div className="segments">{chapters.map((c,i)=><button key={c.start} aria-label={'Chapter '+(i+1)+': '+c.title} onClick={()=>jump(i)}><span><i style={{width:Math.max(0,Math.min(100,(time-c.start)/((chapters[i+1]?.start||step.duration)-c.start)*100))+'%'}}/></span></button>)}</div>}
  {onSwipe&&hint&&<span className="story-hint">Tap left to go back · middle to pause · right for next</span>}
  {chip&&!onSwipe&&<span className="sound-chip">Tap for sound</span>}
  {/* Full screen a tap navigates, so sound has its own labelled button; aria-pressed means sound is on. */}
  <div className="reel-rail"><button className="speaker" aria-label={muted?'Unmute':'Mute'} aria-pressed={!muted} onClick={sound}>{muted?'🔇':'🔊'}<span aria-hidden="true">{muted?'Unmute':'Mute'}</span></button>
   <button aria-label={captions?'Captions off':'Captions on'} aria-pressed={captions} onClick={()=>{setCaptions(!captions);if(video.current?.textTracks[0])video.current.textTracks[0].mode=captions?'hidden':'showing'}}>CC</button>
   {!onSwipe&&!blocked&&<button aria-label={stopped?'Play':'Pause'} onClick={toggle}>{stopped?'▶':'Ⅱ'}</button>}
   <button className="read-lesson" onClick={e=>onTranscript(e.currentTarget)}>Transcript</button></div>
  {flash&&<span className="sound-flash" aria-hidden="true">{muted?'🔇':'🔊'}</span>}
  {held&&captions&&<span className="held-captions">{cue}</span>}
  {onSwipe&&stopped&&!held&&<span className="pause-mark" aria-hidden="true">▶</span>}
  {blocked&&<><img className="blocked-poster" src={poster} alt="Video preview"/><button className="primary play-fallback" onClick={play}>Play video</button></>}
 </div>;
}
