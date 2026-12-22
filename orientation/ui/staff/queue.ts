import {api} from './api';
const key='orientation-training-queue';
type Entry={commandId:string;assignmentId:string;step:string;level?:number;[key:string]:unknown};
let queue:Entry[]=[],owner='',running=false,generation=0;
const statuses=new Map<string,string>();
const listeners=new Set<()=>void>();
const emit=()=>listeners.forEach(fn=>fn());
const save=()=>sessionStorage.setItem(key,JSON.stringify({owner,queue}));
export function clear(){generation++;queue=[];owner='';statuses.clear();sessionStorage.removeItem(key);emit()}
window.addEventListener('orientation:clear-training',clear);
window.addEventListener('storage',e=>{if(e.key==='orientation-signout')clear()});
window.addEventListener('online',()=>void flush());
export function restore(email:string){
 if(owner===email)return;
 let saved:any;try{saved=JSON.parse(sessionStorage.getItem(key)||'null')}catch{}
 clear();owner=email;
 if(saved?.owner===email&&Array.isArray(saved.queue))queue=saved.queue;
 for(const entry of queue)statuses.set(entry.assignmentId+entry.step,'Waiting for connection');
 void flush();
}
export const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}};
export const status=(id:string,step:string)=>statuses.get(id+step)||'';
export function enqueue(entry:Entry){
 if(queue.length>=50){statuses.set(entry.assignmentId+entry.step,'Queue full. Reconnect before recording more.');emit();return}
 queue.push(entry);save();void flush();
}
async function flush(){
 if(running)return;
 running=true;const epoch=generation;
 try{while(queue.length&&epoch===generation){
  const entry=queue[0],id=entry.assignmentId+entry.step;
  statuses.set(id,navigator.onLine?'Saving…':'Waiting for connection');emit();
  if(!navigator.onLine)break;
  try{
   const {priorLevel,...input}=entry;
   const result=await api('observe',input);
   if(epoch!==generation)return;
   queue.shift();save();statuses.set(id,'Saved');
   window.dispatchEvent(new CustomEvent('orientation:observed',{detail:{entry,...result}}));emit();
  }catch(error){
   if(epoch!==generation)return;
   if(!(error as any).status){statuses.set(id,'Waiting for connection');emit();break}
   queue.shift();save();statuses.set(id,(error as Error).message);emit();
  }
 }}finally{running=false;if(epoch!==generation&&queue.length)void flush()}
}
