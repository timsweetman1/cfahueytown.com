import {useEffect} from 'react';
export function usePoll(refresh:()=>Promise<void>,key=''){
 useEffect(()=>{let active=true;const run=()=>{if(active&&!document.hidden)void refresh()};run();
 const timer=setInterval(run,15000);document.addEventListener('visibilitychange',run);
 return ()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',run)}},[key]);
}
export function Unread({count}:{count:number}){return <span className="unread" aria-label={`${count} unread messages`}>{count}<span className="sr"> unread messages</span></span>}
export function Time({at}:{at?:string}){return at?<time dateTime={at}>{new Date(at).toLocaleString()}</time>:null}
