import {useEffect,useState} from 'react';

const base='/orientation';
// Specific routes precede the existing learner fallback.
export function matchRoute(path:string){
  const normalized=path.replace(/\/$/,'');
  for(const route of ['dashboard','coverage','admin','owner','inbox','thread','channels','channel','handoffs','messages'] as const)if(normalized===base+'/'+route)return route;
  if(normalized===base+'/today')return 'today';
  if(normalized===base+'/board')return 'board';
  if(normalized===base+'/assignment')return 'assignment';
  if(normalized===base+'/course')return 'course';
  if(normalized===base+'/preview')return 'preview';
  if(normalized===base+'/records')return 'records';
  if(normalized===base+'/import')return 'import';
  if(normalized===base+'/activate')return 'activate';
  if(normalized===base+'/signup')return 'signup';
  if(normalized===base+'/forgot-password')return 'forgot-password';
  return 'start';
}
export function navigate(to:string,replace=false){
  if(to===location.pathname+location.search+location.hash)return;
  history[replace?'replaceState':'pushState'](null,'',to);
  window.dispatchEvent(new Event('orientation:navigate'));
}
export function useRoute(){
  const [url,setUrl]=useState(()=>location.href);
  useEffect(()=>{
    const update=()=>setUrl(location.href);
    const keyboard=()=>{document.documentElement.dataset.keyboard='true'};
    const pointer=()=>{delete document.documentElement.dataset.keyboard};
    document.addEventListener('keydown',keyboard);document.addEventListener('pointerdown',pointer);
    function click(event:MouseEvent){
      if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      const link=(event.target as Element).closest<HTMLAnchorElement>('a[href]');
      if(!link||link.hasAttribute('download')||(link.target&&link.target!=='_self'))return;
      const next=new URL(link.href);
      if(next.origin!==location.origin||!/^\/orientation(?:\/|$)/.test(next.pathname)||next.pathname.startsWith(base+'/service/'))return;
      // Preserve native same-page fragment scrolling.
      if(next.pathname===location.pathname&&next.search===location.search&&next.hash)return;
      event.preventDefault();navigate(next.pathname+next.search+next.hash);
    }
    window.addEventListener('popstate',update);
    window.addEventListener('orientation:navigate',update);
    document.addEventListener('click',click);
    return ()=>{document.removeEventListener('keydown',keyboard);document.removeEventListener('pointerdown',pointer);window.removeEventListener('popstate',update);window.removeEventListener('orientation:navigate',update);document.removeEventListener('click',click)};
  },[]);
  useEffect(()=>{
    // Session requests and lazy chunks may finish after the route commits.
    const focus=()=>{
      const heading=document.querySelector<HTMLElement>('main h1');
      if(!heading)return;
      heading.tabIndex=-1;heading.focus({preventScroll:true});observer.disconnect();
    };
    const observer=new MutationObserver(focus);
    observer.observe(document.getElementById('app')!,{childList:true,subtree:true});
    focus();
    return ()=>observer.disconnect();
  },[url]);
  return {key:url,route:matchRoute(new URL(url).pathname)};
}
