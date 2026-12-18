import {useEffect,useState} from 'react';
import {api} from './staff/api';
export default function Admin({capabilities}:{capabilities:string[]}){
 const [data,setData]=useState<any>(),[grants,setGrants]=useState<any[]>([]),[objects,setObjects]=useState<any[]>([]);
 const [email,setEmail]=useState(''),[role,setRole]=useState('trainer'),[reason,setReason]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const mayGrant=capabilities.includes('grants.admin'),mayPublish=capabilities.includes('templates.publish');
 async function refresh(){
  setData(await api('admin'));
  if(mayGrant)setGrants((await api('grants',{action:'list'})).grants);
  if(mayPublish)setObjects((await api('templates',{action:'status'})).objects);
 }
 useEffect(()=>{refresh().catch(e=>setError(e.message))},[]);
 async function write(op:string,input:object){
  setBusy(true);setError('');setNotice('');
  try{await api(op,{commandId:crypto.randomUUID(),reason,...input});await refresh();setNotice('Saved.');setReason('')}
  catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 async function audit(){
  try{
   const {rows}=await api('admin?action=audit');
   const field=(v:any)=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
   const csv=[['ID','Operation','Actor','Date','Course key','Step'],...rows.map((r:any)=>[r.id,r.op,r.actor,r.at,r.version,r.step])].map(r=>r.map(field).join(',')).join('\r\n');
   const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));const a=document.createElement('a');a.href=url;a.download='orientation-audit.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){setError((e as Error).message)}
 }
 return <main className="staff"><link rel="stylesheet" href="/orientation-ui/staff.css"/><nav><a href="/orientation/coverage">Coverage</a><a href="/orientation/owner">Owner view</a></nav>
 <h1>Administration</h1>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 <div className="fields"><label>Change reason<input maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label></div>
 <section><h2>Grants</h2>{mayGrant?<><form className="fields" onSubmit={e=>{e.preventDefault();write('grants',{action:'grant',email,role})}}>
 <label>Sign-in email<input type="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Role<select value={role} onChange={e=>setRole(e.target.value)}>{['trainer','shift_leader','admin'].map(r=><option key={r}>{r}</option>)}</select></label>
 <button disabled={busy||!reason.trim()}>Grant access</button></form><ul>{grants.map(g=><li key={g.id}>{g.email} · {g.role} · {g.scopeKind} {g.scopeKey} {g.role!=='owner'&&<button disabled={busy||!reason.trim()} onClick={()=>write('grants',{action:'revoke',grantId:g.id})}>Revoke</button>}</li>)}</ul></>:<p>Grant administration capability required.</p>}</section>
 <section><h2>Course releases</h2><ul>{data?.releases.map((r:any)=><li key={r.version}>{r.version} · {r.status}</li>)}</ul></section>
 <section><h2>Template publishing</h2>{mayPublish?<><ul>{objects.map((o:any,i)=><li key={i}>{o.kind} · {o.namespace} · {o.published}/{o.objects} published</li>)}</ul>
 {[...new Set(objects.filter(o=>o.namespace==='training').map(o=>o.board))].map(board=><button key={board} disabled={busy||!reason.trim()} onClick={()=>write('templates',{action:'publish',board})}>Publish board templates</button>)}</>:<p>Template publishing capability required.</p>}</section>
 <section><h2>Audit export</h2><button onClick={audit}>Download audit CSV</button></section></main>;
}
