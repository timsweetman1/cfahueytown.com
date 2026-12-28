// The HTML module-preloads React and the router in parallel with this tiny
// entry. Only a confirmed session selects the first screen's code.
const path=location.pathname.replace(/\/$/,'');
// The form and cold navigation share the same role and clip preparation.
async function open(route:'start'|'course'){
 const response=await fetch('/orientation/service/state?open='+route,{cache:'no-store'});
 const data=await response.json();
 if(!response.ok)throw Error(data.error||'Please try again.');
 const {user,course}=data;
 if(course){
  const video=course.paused||course.steps.some((s:any)=>s.kind==='film'||s.kind==='lesson'||s.kind==='card');
  const player=video?import('./video-course'):import('./course');
  const step=course.steps[course.initial];
  if(!course.paused&&(step?.kind==='film'||step?.kind==='lesson')){
   // Warm only the reached clip, never a subsequent one. A detached,
   // muted element fetches metadata without starting playback. The player
   // adopts it once, so a private response never needs an HTTP cache.
   const query='?version='+encodeURIComponent(course.version)+'&step='+step.step+'&kind=clip';
   const controller=new AbortController();
   const pending=fetch('/orientation/service/media'+query,{cache:'no-store',signal:controller.signal}).then(async r=>{
    if(!r.ok)return null;
    const clip=await r.json();
    if(controller.signal.aborted||!(Date.parse(clip.expires)>Date.now()+30000))return null;
    const origin=new URL(clip.url,location.href).origin;
    if(origin!==location.origin){
     const link=document.createElement('link');
     link.rel='preconnect';link.href=origin;document.head.append(link);
     setTimeout(()=>link.remove(),10000);
    }
    if(!(navigator as any).connection?.saveData&&!document.hidden){
     const video=document.createElement('video');
     video.preload='metadata';video.playsInline=true;video.muted=true;video.src=clip.url;
     clip.video=video;
    }
    return clip;
   }).catch(()=>null);
   // Bound speculative work even if the learner leaves Resume open.
   function release(){
    clearTimeout(timer);window.removeEventListener('pagehide',cancel);
    delete step.openingClip;
   }
   function cancel(){
    release();controller.abort();
    void pending.then(clip=>{if(clip?.video){clip.video.removeAttribute('src');clip.video.load()}});
   }
   const timer=setTimeout(cancel,30000);
   window.addEventListener('pagehide',cancel);
   step.openingClip={cancel,take:()=>{release();return pending}};
  }
  course.player=(await player).default;
 }else if(user?.manager)void import('./owner').catch(()=>{});
 else if(user?.capabilities.some((c:string)=>c==='training.observe'||c==='training.lead'))void import('./staff').catch(()=>{});
 return data;
}
// Hide the outgoing DOM before any history snapshot; revalidate restored pages.
window.addEventListener('pagehide',()=>{document.getElementById('app')!.replaceChildren()});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
window.addEventListener('storage',event=>{if(event.key==='orientation-signout'){sessionStorage.removeItem('orientation-training-queue');Object.keys(sessionStorage).filter(k=>k.startsWith('orientation-player-')).forEach(k=>sessionStorage.removeItem(k));document.getElementById('app')!.replaceChildren();location.replace('/orientation/start')}});
// Avoid touching invitation fragments and skip the import and denial routes.
const initial=['/orientation/start','/orientation/course'].includes(path)
 ?{path,promise:open(path.endsWith('/course')?'course':'start').catch(error=>({error}))}:undefined;
void import('./main').then(({mount})=>mount(initial,open));
