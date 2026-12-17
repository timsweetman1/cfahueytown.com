import {useEffect,useRef,useState} from 'react';
export type MediaStep={kind:'film'|'lesson';module:number;title:string;body?:string;transcript?:boolean;duration:number;step:number;chapters?:{start:number;title:string}[]};
// A neutral poster also covers unavailable media without requiring another asset.
// Resume home backdrop: the poster without its play glyph, so the Resume button is the only control.
export const preview='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#F5F1EB"/></svg>');
export const poster='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#F5F1EB"/><circle cx="320" cy="180" r="48" fill="#C01230"/><path d="M308 155 L308 205 L346 180Z" fill="white"/></svg>');
export default function LessonMedia({step,version,replay,onReplayDone}:{step:MediaStep;version:string;replay:number;onReplayDone:()=>void}){
 const player=useRef<HTMLVideoElement>(null),done=useRef(onReplayDone);
 done.current=onReplayDone;
 const [src,setSrc]=useState(''),[text,setText]=useState(''),[failed,setFailed]=useState(false),[blocked,setBlocked]=useState(false);
 const query='/orientation/service/media?version='+encodeURIComponent(version)+'&step='+step.step+'&kind=';
 useEffect(()=>{
  const controller=new AbortController();let active=true;
  setSrc('');setText('');setFailed(false);setBlocked(false);
  const get=async(kind:string)=>{const r=await fetch(query+kind,{cache:'no-store',signal:controller.signal});if(!r.ok)throw Error();return r};
  get('clip').then(r=>r.json()).then(data=>{if(active)setSrc(data.url)}).catch(()=>{if(active){setFailed(true);done.current()}});
  get(step.transcript?'transcript':'captions').then(r=>r.text()).then(value=>{
   if(active)setText(step.transcript?value:value.replace(/^WEBVTT.*\n|^.*-->.*$|^\d+$/gm,'').trim());
  }).catch(()=>{if(active)setText(step.body||'Transcript could not load. Please reopen this lesson to try again.')});
  return ()=>{active=false;controller.abort()};
 },[query]);
 async function play(){
  const video=player.current;if(!video)return;
  try{video.muted=true;await video.play();setBlocked(false)}catch{setBlocked(true);done.current()}
 }
 useEffect(()=>{if(src)void play()},[src]);
 useEffect(()=>{
  if(!replay)return;
  const video=player.current;
  // Current manifests have no explanation cue mapping; replay this clip from zero.
  if(video&&src&&!failed){video.currentTime=0;void play()}else done.current();
 },[replay]);
 return <div className="media-transcript"><div className="clip-frame">
  <video ref={player} src={src||undefined} poster={poster} playsInline preload="metadata" muted autoPlay controls
   onLoadedMetadata={()=>{if(player.current?.textTracks[0])player.current.textTracks[0].mode='showing'}}
   onEnded={()=>done.current()} onError={()=>{setFailed(true);done.current()}}>
   <track key={query} kind="captions" src={query+'captions'} srcLang="en" label="English" default/>
  </video>
  {blocked&&!failed&&<><img className="blocked-poster" src={poster} alt="Video preview"/><button className="primary play-fallback" onClick={play}>Play video</button></>}
  {failed&&<p role="status">Video is unavailable. Read the transcript and continue.</p>}
 </div><section className="transcript" aria-label="Transcript"><h2>Transcript</h2><p>{text||'Loading transcript…'}</p></section></div>;
}
