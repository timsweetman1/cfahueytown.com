import {useEffect,useRef,useState} from 'react';
import ReelPlayer from './reel-player';
import type {Swipe} from './reel-nav';
type Clip={url:string;expires:string;video?:HTMLVideoElement};
function discard(clip?:Clip|null){
 if(clip?.video){clip.video.removeAttribute('src');clip.video.load()}
}
export type MediaStep={openingClip?:{take:()=>Promise<Clip|null>;cancel:()=>void};kind:'film'|'lesson';module:number;title:string;body?:string;transcript?:boolean;duration:number;step:number;chapters?:{start:number;title:string}[]};
// A neutral poster also covers unavailable media without requiring another asset.
// Resume home backdrop: the poster without its play glyph, so the Resume button is the only control.
export const preview='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#F5F1EB"/></svg>');
export const poster='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#F5F1EB"/><circle cx="320" cy="180" r="48" fill="#C01230"/><path d="M308 155 L308 205 L346 180Z" fill="white"/></svg>');
export default function LessonMedia({step,version,replay,reels,onReplayDone,onFallback,onCue,onSwipe,onEnded,onProgress}:{step:MediaStep;version:string;replay:number;reels:boolean;onReplayDone:()=>void;onFallback:()=>void;onCue:(text:string)=>void;onSwipe?:(direction:Swipe)=>boolean;onEnded:()=>void;onProgress:(fraction:number)=>void}){
 const transcript=useRef<HTMLElement>(null),opener=useRef<HTMLElement|null>(null),done=useRef(onReplayDone),fallback=useRef(onFallback);done.current=onReplayDone;fallback.current=onFallback;
 const [clip,setClip]=useState<Clip>(),[text,setText]=useState(''),[failed,setFailed]=useState(false),[captionError,setCaptionError]=useState(false),[sheet,setSheet]=useState(false);
 const query='/orientation/service/media?version='+encodeURIComponent(version)+'&step='+step.step+'&kind=';
 useEffect(()=>{
  const controller=new AbortController();let active=true;
  setClip(undefined);setText('');setFailed(false);setCaptionError(false);
  const get=async(kind:string)=>{const r=await fetch(query+kind,{cache:'no-store',signal:controller.signal});if(!r.ok)throw Error();return r};
  async function loadClip(){
   const clip=await step.openingClip?.take();
   if(!active)return discard(clip);
   if(clip&&!clip.video?.error&&Date.parse(clip.expires)>Date.now()+30000)return setClip(clip);
   discard(clip);
   const data=await (await get('clip')).json();
   if(active)setClip(data);
  }
  loadClip().catch(()=>{if(active){setFailed(true);done.current()}});
  get(step.transcript?'transcript':'captions').then(r=>r.text()).then(value=>{
   if(active)setText(step.transcript?value:value.replace(/^WEBVTT.*\n|^.*-->.*$|^\d+$/gm,'').trim());
  }).catch(()=>{if(active)setText(step.body||'Transcript could not load. Please reopen this lesson to try again.')});
  return ()=>{active=false;controller.abort()};
 },[query]);
 useEffect(()=>{if(replay&&failed)done.current()},[replay,failed]);
 // Failed video or captions leave the full-screen player for the transcript-first page, where the transcript is always in view.
 useEffect(()=>{if(failed||captionError)fallback.current()},[failed,captionError]);
 // On the full-screen player the transcript is a bottom sheet over the video.
 function openTranscript(button:HTMLElement){
  if(reels){opener.current=button;setSheet(true)}else transcript.current?.scrollIntoView({block:'nearest'});
  transcript.current?.focus({preventScroll:reels});
 }
 function closeTranscript(){setSheet(false);opener.current?.focus({preventScroll:true})}
 return <div className="media-transcript"><div className="clip-frame">
  {clip&&!failed&&<ReelPlayer src={clip.url} prepared={clip.video} step={step} version={version} replay={replay} onDone={()=>done.current()}
   onError={()=>{setFailed(true);done.current()}} onCaptionsError={()=>setCaptionError(true)} onTranscript={openTranscript} onCue={onCue} onSwipe={onSwipe} onEnded={onEnded} onProgress={onProgress}/>}
  {failed&&<><img className="error-poster" src={preview} alt="Video unavailable"/><p role="status">Video is unavailable. Read the transcript and continue.</p></>}
  {captionError&&<p role="status">Captions are unavailable. Read the transcript and continue.</p>}
 </div><section ref={transcript} tabIndex={-1} className={'transcript'+(sheet?' open':'')} aria-label="Transcript" onKeyDown={e=>{if(reels&&sheet&&e.key==='Escape')closeTranscript()}}>
  {reels&&sheet&&<button className="sheet-close" aria-label="Close transcript" onClick={closeTranscript}>✕</button>}
  <h2>Transcript</h2><p>{text||'Loading transcript…'}</p></section></div>;
}
