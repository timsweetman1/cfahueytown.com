import {useEffect,useState} from 'react';
import {mediaQuery} from './player-session';

export type CardStep={kind:'card';module:number;step:number;title:string;body:string;image?:{alt:string;width?:number;height?:number}};

// Card text is in the authenticated course. Images use the same reached-step
// authorization as clips and are optional. Do not surface production notes.
export default function LessonCard({step,version,preview=false}:{step:CardStep;version:string;preview?:boolean}){
 const [src,setSrc]=useState<string|null>();
 useEffect(()=>{
  if(!step.image)return;
  const c=new AbortController();
  fetch(mediaQuery(version,step.step,preview)+'image',{signal:c.signal,cache:'no-store'})
   .then(r=>r.ok?r.json():null).then(data=>{if(!c.signal.aborted)setSrc(data?.url||null)})
   .catch(()=>{if(!c.signal.aborted)setSrc(null)});
  return ()=>c.abort();
 },[version,step,preview]);
 return <section className="lesson-card" aria-label={step.title}>
  {step.image&&(src?<img src={src} alt={step.image.alt} width={step.image.width} height={step.image.height} onError={()=>setSrc(null)}/>:src===null?<p>{step.image.alt}</p>:null)}
  <p>{step.body}</p>
 </section>;
}
