import {useEffect,useRef,useState} from 'react';
import {poster,type MediaStep} from './lesson-media';
export default function ReelPlayer({src,step,version,replay,onDone,onError,onCaptionsError,onTranscript}:{src:string;step:MediaStep;version:string;replay:number;onDone:()=>void;onError:()=>void;onCaptionsError:()=>void;onTranscript:()=>void}){
 const video=useRef<HTMLVideoElement>(null),alive=useRef(true),visible=useRef(true),hold=useRef(false),timer=useRef<ReturnType<typeof setTimeout>>(undefined),flashTimer=useRef<ReturnType<typeof setTimeout>>(undefined);
 const [muted,setMuted]=useState(()=>sessionStorage.getItem('orientation-player-sound')!=='on');
 const [chip,setChip]=useState(()=>!sessionStorage.getItem('orientation-player-hint'));
 const [held,setHeld]=useState(false),[flash,setFlash]=useState(false),[blocked,setBlocked]=useState(false),[captions,setCaptions]=useState(true),[cue,setCue]=useState(''),[time,setTime]=useState(0);
 const key='orientation-player-position:'+version+':'+step.step;
 const chapters=step.chapters||[{start:0,title:step.title}];
 const callbacks=useRef({onDone,onError,onCaptionsError});callbacks.current={onDone,onError,onCaptionsError};
 const save=()=>{const v=video.current;if(v?.readyState&&sessionStorage.getItem('orientation-player-hint'))sessionStorage.setItem(key,String(v.currentTime))};
 async function play(){
  const v=video.current;if(!v||document.hidden||!visible.current)return;
  try{await v.play();if(alive.current)setBlocked(false)}catch(error){if((error as DOMException).name==='AbortError')return;if(alive.current){setBlocked(true);callbacks.current.onDone()}}
 }
 function sound(){
  const next=!muted;setMuted(next);if(video.current)video.current.muted=next;
  sessionStorage.setItem('orientation-player-sound',next?'off':'on');
  sessionStorage.setItem('orientation-player-hint','1');setChip(false);setFlash(true);
  clearTimeout(flashTimer.current);flashTimer.current=setTimeout(()=>setFlash(false),700);
 }
 function jump(index:number){const v=video.current;if(v?.readyState){v.currentTime=chapters[Math.max(0,Math.min(index,chapters.length-1))].start;setTime(v.currentTime);save()}}
 function release(cancel=false){
  clearTimeout(timer.current);if(hold.current){hold.current=false;setHeld(false);if(!cancel)void play()}else if(!cancel)sound();
 }
 useEffect(()=>{
  alive.current=true;sessionStorage.setItem('orientation-player-hint','1');const v=video.current!;
  const track=v.querySelector('track')!;
  const trackError=()=>callbacks.current.onCaptionsError();
  const cues=()=>setCue(Array.from(track.track.activeCues||[]).map(c=>(c as VTTCue).text).join('\n'));
  track.addEventListener('error',trackError);track.track.addEventListener('cuechange',cues);
  const hide=()=>{if(document.hidden){v.pause();save()}};
  const observer=new IntersectionObserver(entries=>{visible.current=entries[0].isIntersecting;if(!visible.current){v.pause();save()} });observer.observe(v);
  document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',save);
  void play();
  return ()=>{save();alive.current=false;clearTimeout(timer.current);clearTimeout(flashTimer.current);observer.disconnect();track.removeEventListener('error',trackError);track.track.removeEventListener('cuechange',cues);document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',save);v.pause();v.removeAttribute('src');track.removeAttribute('src');v.load()};
 },[src]);
 // The current manifest has no checkpoint explanation cue mapping: replay the whole clip.
 useEffect(()=>{if(replay){const v=video.current;if(v){v.currentTime=0;void play()}}},[replay]);
 return <div className={'reel'+(held?' held':'')} tabIndex={0} role="group" aria-label="Video player" onKeyDown={e=>{
  if(e.target!==e.currentTarget)return;
  const v=video.current!;const index=Math.max(0,chapters.findLastIndex(c=>c.start<=v.currentTime));
  if(['m','M',' ','ArrowLeft','ArrowRight'].includes(e.key))e.preventDefault();
  if(e.key.toLowerCase()==='m')sound();
  if(e.key===' ')v.paused?void play():v.pause();
  if(e.key==='ArrowLeft')jump(index-1);if(e.key==='ArrowRight')jump(index+1);
 }}>
  <video ref={video} src={src} poster={poster} playsInline muted={muted} autoPlay preload="metadata"
   onPointerDown={e=>{if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);hold.current=false;timer.current=setTimeout(()=>{hold.current=true;setHeld(true);video.current?.pause()},250)}}
   onPointerUp={()=>release()} onPointerCancel={()=>release(true)} onContextMenu={e=>e.preventDefault()}
   onLoadedMetadata={()=>{const v=video.current!;const saved=Number(sessionStorage.getItem(key));v.currentTime=Math.min(Math.max(0,saved-2),Math.max(0,v.duration-0.1));if(v.textTracks[0])v.textTracks[0].mode=captions?'showing':'hidden'}}
   onTimeUpdate={()=>{setTime(video.current?.currentTime||0);save()}} onPause={save}
   onEnded={onDone} onError={e=>{if(e.target===e.currentTarget&&alive.current)onError()}}>
   <track kind="captions" src={'/orientation/service/media?version='+encodeURIComponent(version)+'&step='+step.step+'&kind=captions'} srcLang="en" label="English" default/>
  </video>
  <div className="segments">{chapters.map((c,i)=><button key={c.start} aria-label={'Chapter '+(i+1)+': '+c.title} onClick={()=>jump(i)}><span><i style={{width:Math.max(0,Math.min(100,(time-c.start)/((chapters[i+1]?.start||step.duration)-c.start)*100))+'%'}}/></span></button>)}</div>
  {chip&&<span className="sound-chip">Tap for sound</span>}
  <div className="reel-rail"><button aria-label={muted?'Unmute':'Mute'} onClick={sound}>{muted?'🔇':'🔊'}</button>
   <button aria-label={captions?'Captions off':'Captions on'} aria-pressed={captions} onClick={()=>{setCaptions(!captions);if(video.current?.textTracks[0])video.current.textTracks[0].mode=captions?'hidden':'showing'}}>CC</button>
   <button aria-label="Transcript" onClick={onTranscript}>≡</button></div>
  {flash&&<span className="sound-flash" aria-hidden="true">{muted?'🔇':'🔊'}</span>}
  {held&&captions&&<span className="held-captions">{cue}</span>}
  {blocked&&<><img className="blocked-poster" src={poster} alt="Video preview"/><button className="primary play-fallback" onClick={play}>Play video</button></>}
 </div>;
}
