import {useEffect,useState} from 'react';
import {api} from './staff/api';
export default function Owner(){
 const [data,setData]=useState<any>(),[error,setError]=useState('');
 const filter=new URLSearchParams(location.search).get('filter')||'';
 useEffect(()=>{api('owner'+(filter?'?filter='+encodeURIComponent(filter):'')).then(setData).catch(e=>setError(e.message))},[filter]);
 return <main className="staff"><link rel="stylesheet" href="/orientation-ui/staff.css"/>
 <nav><a href="/orientation/course">My orientation</a><a href="/orientation/records">Learner records · Add / CSV import</a><a href="/orientation/coverage">Coverage</a><a href="/orientation/admin">Admin</a></nav>
 <h1>Owner view</h1>{error&&<p role="alert">{error}</p>}{data&&<>
 <p>Counts can overlap. Stalled means no activity for seven days. Cleared means all assigned stations are signed off. Recertification means an assigned repeat orientation is unfinished.</p>
 <nav aria-label="Status counts">{Object.entries(data.labels).map(([key,label])=><a key={key} data-count={key} aria-current={filter===key?'page':undefined} href={'/orientation/owner?filter='+key}>{String(label)} ({data.counts[key]})</a>)}</nav>
 <section aria-label="Matching records"><h2>{filter?data.labels[filter]:'All active learners'}</h2><p>{data.rows.length} records</p>
 <ul>{data.rows.map((r:any)=><li key={r.email} data-record={r.email}><strong>{r.name||r.email}</strong> · {r.email} · {r.progress} orientation steps{r.missedSteps.length>0&&<> · Missed checkpoint steps {r.missedSteps.join(', ')}</>}</li>)}</ul>{!data.rows.length&&<p>No matching records.</p>}</section>
 <section aria-label="Recovery"><h2>Recovery</h2><h3>Expired invites</h3><ul>{data.recovery.expired.map((r:any)=><li key={r.email}>{r.name||r.email} · {r.email}</li>)}</ul>{!data.recovery.expired.length&&<p>No expired invites.</p>}
 <h3>Failed sink deliveries</h3><ul>{data.recovery.failed.map((r:any)=><li key={r.id}>{r.template} · {r.job_id}</li>)}</ul>{!data.recovery.failed.length&&<p>No failed sink deliveries.</p>}
 <h3>People with no station assignment</h3><ul>{data.recovery.unassigned.map((r:any)=><li key={r.email}>{r.name||r.email} · {r.email}</li>)}</ul>
 <p><a href="/orientation/records">Open records to recover invitations</a></p></section></>}</main>;
}
