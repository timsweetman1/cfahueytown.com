import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import ReelPlayer,{type Playback} from './reel-player';
import {mediaQuery,type PlayerStorage} from './player-session';
import type {Swipe} from './reel-nav';
type Clip={url:string;expires:string;video?:HTMLVideoElement};
function discard(clip?:Clip|null){
 if(clip?.video){clip.video.removeAttribute('src');clip.video.load()}
}
export type MediaStep={openingClip?:{take:()=>Promise<Clip|null>;cancel:()=>void};kind:'film'|'lesson';module:number;title:string;body?:string;transcript?:boolean;duration:number;step:number;chapters?:{start:number;title:string}[]};
// A neutral poster also covers unavailable media without requiring another asset.
export const poster='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#F5F1EB"/><circle cx="320" cy="180" r="48" fill="#C01230"/><path d="M308 155 L308 205 L346 180Z" fill="white"/></svg>');
type Props={
 step:MediaStep;version:string;cycleKey:string;autoPlay:boolean;reels:boolean;busy:boolean;previewStorage?:PlayerStorage;
 onSwipe?:(direction:Swipe)=>boolean;onCue:(text:string)=>void;onProgress:(fraction:number)=>void;onEnded:()=>void;
 onAvailable:(available:boolean)=>void;onFallback:()=>void;onRetry:()=>void;onContinue:()=>void;
};

// Treat a failed request, an empty file or an HTML response as unavailable.
// When there is no separate transcript, only cue text counts as readable.
async function readText(r:Response,plain:boolean){
 const value=(await r.text()).trim();
 if(plain)return /^text\/plain\b/i.test(r.headers.get('content-type')||'')&&!/^<(?:!doctype|html|body|head)\b/i.test(value)?value:'';
 if(!/^WEBVTT\b/.test(value))return '';
 return value.split(/\r?\n\s*\r?\n/).flatMap(block=>{
  const lines=block.split(/\r?\n/),index=lines.findIndex(line=>line.includes('-->'));
  return index<0?[]:lines.slice(index+1);
 }).join('\n').replace(/<[^>]+>/g,'').trim();
}

export default function LessonMedia(props:Props){
 const {step,version,cycleKey,autoPlay,reels,busy,onCue,onSwipe,onEnded,onProgress,onRetry,onContinue}=props;
 const transcript=useRef<HTMLElement>(null),opener=useRef<HTMLElement|null>(null),controls=useRef<Playback>(null);
 const callbacks=useRef(props);callbacks.current=props;
 const [clip,setClip]=useState<Clip>(),[text,setText]=useState<string>();
 const [playable,setPlayable]=useState(false),[failed,setFailed]=useState(false),[captionError,setCaptionError]=useState(false);
 const [reading,setReading]=useState(false);
 const available=(!failed&&playable)||!!text;
 const query=mediaQuery(version,step.step,!!props.previewStorage);
 useEffect(()=>{
  const controller=new AbortController();let active=true;
  const timeout=setTimeout(()=>controller.abort(),15000);
  const get=async(kind:string)=>{
   const r=await fetch(query+kind,{cache:'no-store',signal:controller.signal});
   if(!r.ok)throw Error();
   return r;
  };
  async function loadClip(){
   const opening=props.previewStorage?null:await step.openingClip?.take();
   if(!active)return discard(opening);
   if(opening&&!opening.video?.error&&Date.parse(opening.expires)>Date.now()+30000)return setClip(opening);
   discard(opening);
   const data=await (await get('clip')).json();
   if(!data.url)throw Error();
   if(active)setClip(data);
  }
  loadClip().catch(()=>{if(active)setFailed(true)});
  const plain=!!step.transcript;
  get(plain?'transcript':'captions').then(r=>readText(r,plain)).catch(()=>'').then(value=>{
   // The optional lesson summary isn't a substitute for the full transcript.
   if(active)setText(value);
  });
  return ()=>{active=false;clearTimeout(timeout);controller.abort()};
 },[query]);
 // An authorization URL alone doesn't mean a clip can actually play.
 useEffect(()=>{
  if(playable||failed)return;
  const t=setTimeout(()=>setFailed(true),20000);
  return ()=>clearTimeout(t);
 },[playable,failed]);
 useLayoutEffect(()=>callbacks.current.onAvailable(available),[available]);
 useLayoutEffect(()=>{if(failed||captionError)callbacks.current.onFallback()},[failed,captionError]);
 useLayoutEffect(()=>{
  if(reading){
   controls.current?.pause();
   transcript.current?.focus({preventScroll:reels});
   if(!reels)transcript.current?.scrollIntoView({block:'nearest'});
  }else if(opener.current){
   opener.current.focus({preventScroll:true});opener.current=null;
  }
 },[reading,reels,clip]);
 function openTranscript(button:HTMLElement|null){
  if(busy)return;
  controls.current?.pause();
  opener.current=button;setReading(true);
 }
 function resume(){setReading(false);controls.current?.resume()}
 const degraded=failed||captionError;
 const sheet=reading&&reels;
 return <div className="media-transcript"><div className="clip-frame" inert={sheet} aria-hidden={sheet||undefined}>
  {clip&&!failed&&<ReelPlayer previewStorage={props.previewStorage} controls={controls} cycleKey={cycleKey} src={clip.url} prepared={clip.video} step={step} version={version} autoPlay={autoPlay}
   canAdvance={available&&!busy&&!sheet} onPlayable={()=>setPlayable(true)} onResume={()=>setReading(false)}
   onError={()=>setFailed(true)} onCaptionsError={()=>setCaptionError(true)} onTranscript={openTranscript} onCue={onCue} onSwipe={onSwipe} onEnded={onEnded} onProgress={onProgress}/>}
  {!clip&&!failed&&<div className="clip-loading">Opening lesson…</div>}
  {degraded&&<div className="lesson-recovery">
   <p role="status">{failed?'Video is unavailable.':'Captions are unavailable.'} {text?'Read the transcript and continue.':text===undefined?'Loading transcript…':failed?'We couldn’t open the transcript either. Check your connection and try again.':'You can still watch the video.'}</p>
   <button type="button" onClick={onRetry} disabled={busy}>Retry lesson</button>
  </div>}
 </div><section ref={transcript} tabIndex={reels?-1:0} className={'transcript'+(sheet?' open':'')} aria-label="Transcript"
  onFocus={e=>{if(e.target===e.currentTarget&&!reels&&!failed&&!reading)openTranscript(null)}}
  onKeyDown={e=>{if(reading&&e.key==='Escape')setReading(false)}}>
  {sheet&&<button className="sheet-close" aria-label="Close transcript" onClick={()=>setReading(false)}>✕</button>}
  <h2>Transcript</h2>
  {reading&&clip&&!failed&&<p className="reading-note">Paused while you read</p>}
  <p>{text===undefined?'Loading transcript…':text||'Transcript unavailable.'}</p>
  {text===''&&step.body?.trim()&&<p>{step.body}</p>}
  {text===''&&!degraded&&(!reels||reading)&&<button onClick={onRetry} disabled={busy}>Retry lesson</button>}
  {reading&&<div className="reading-actions">
   {sheet&&!!text&&<button className="primary" onClick={()=>{setReading(false);onContinue()}} disabled={busy}>Continue</button>}
   {clip&&!failed&&<button onClick={resume}>Resume video</button>}
  </div>}
 </section></div>;
}
