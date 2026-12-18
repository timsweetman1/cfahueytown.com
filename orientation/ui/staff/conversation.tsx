import {useState} from 'react';
import {api} from './api';
import {Time,usePoll} from './comms-common';
export default function Conversation({channel=false,channelId}:{channel?:boolean;channelId?:string}){
 const id=channelId||new URLSearchParams(location.search).get('id')||'',op=channel?'channel':'thread',idKey=channel?'channelId':'assignmentId';
 const [data,setData]=useState<any>(),[body,setBody]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[denied,setDenied]=useState(false);
 async function refresh(){try{
  const next=await api(`${op}?${idKey}=${encodeURIComponent(id)}`);setData(next);setDenied(false);
  const item=next[op];if(item&&next.unread)await api(op+'Read',{[idKey]:id,lastSeq:item.lastSeq,expectedRev:channel?item.readRev:item.expectedRev,commandId:crypto.randomUUID()});
 }catch(e){setError((e as Error).message);if([403,404].includes((e as any).status))setDenied(true)}}
 usePoll(refresh,id);
 async function send(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');
 try{await api(op+'Send',{[idKey]:id,body,commandId:crypto.randomUUID(),...(channel?{expectedRev:data.channel.expectedRev}:{})});setBody('')}
 catch(e){setError((e as Error).message)}finally{await refresh();setBusy(false)}}
 if(denied)return <><h1>Not found</h1><p role="alert">{error}</p></>;
 return <section className="conversation"><h1>{channel?'Staff channel':'With-trainee messages'}</h1>{error&&<p role="alert">{error}</p>}
 {!data?<p>Opening messages…</p>:<><ol className="messages">{data.messages.map((m:any)=><li key={m.id}><p>{m.body}</p><Time at={m.sentAt}/></li>)}</ol>{!data.messages.length&&<p>No messages yet.</p>}
 <form className="fields" onSubmit={send}><label>Message<textarea required maxLength={2000} value={body} onChange={e=>setBody(e.target.value)}/></label><button className="primary" disabled={busy||!body.trim()}>Send message</button></form></>}</section>;
}
