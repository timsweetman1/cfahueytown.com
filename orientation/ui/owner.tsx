import {useEffect,useState} from 'react';
import {api} from './staff/api';

type Person={name:string;email:string};
type Learner=Person & {
  progress:number;total:number;missedSteps:number[];cycle:number;completed_at:string|null;
  staged:boolean;enrolled:boolean;paused?:boolean;invite_expires:string|null;
};
type Overview={
  counts:Record<string,number>;labels:Record<string,string>;rows:Learner[];
  recovery:{expired:Person[];unassigned:Person[]};
};
const records='/orientation/records';
const home='/orientation/owner';
const guidance:Record<string,string>={
  invited:'These learners still need a password. Check whether a link expired before offering a new one.',
  progress:'Ask each learner what to practice next. This view includes open station assignments.',
  stalled:'No activity in at least seven days. Ask what got in the way and agree on a next step.',
  awaiting:'A trainer still needs to observe one or more skills.',
  repeat:'Ask the trainer to practice the skill again before a new observation.',
  cleared:'All assigned stations have been signed off. Check orientation separately.',
  recert:'These learners have an unfinished repeat orientation. They can sign in with their existing password.'
};
function stage(r:Learner){
  if(r.staged)return 'Awaiting invitation';
  if(!r.enrolled)return r.invite_expires&&Date.parse(r.invite_expires)<=Date.now()?'Link expired':'Awaiting setup';
  if(r.progress>=r.total&&r.total>0)return r.completed_at?'Acknowledged':'Receipt unavailable';
  if(r.paused)return 'Course paused';
  if(r.cycle>1)return 'Repeat in progress';
  return r.progress?'In progress':'Ready to start';
}
function Names({people,heading}:{people:Person[];heading:string}){
  return <details>
    <summary>{heading} ({people.length})</summary>
    {people.length?<ul>{people.map(r=><li key={r.email}>{r.name&&<strong>{r.name} · </strong>}{r.email}</li>)}</ul>:<p>No learners in this group.</p>}
  </details>;
}
function ReviewSignupsLink(){
  const [count,setCount]=useState<number|null>(null);
  useEffect(()=>{
    let active=true,loading=false;
    async function refresh(){
      if(document.hidden||loading)return;
      loading=true;
      try{
        const {count}=await api('signupRequests?summary=1');
        if(active)setCount(Number.isInteger(count)&&count>=0?count:null);
      }catch{if(active)setCount(null)}
      finally{loading=false}
    }
    void refresh();
    const timer=window.setInterval(refresh,60000);
    window.addEventListener('focus',refresh);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{
      active=false;
      window.clearInterval(timer);
      window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[]);
  return <span aria-live="polite" aria-atomic="true">
    <a className={count?'manager-add':undefined} href={records+'#requests'}>
      Review signup requests{count!==null&&' ('+count+' pending)'}
    </a>
  </span>;
}
export default function Owner({capabilities=[],canReviewSignups}:{capabilities?:string[];canReviewSignups?:boolean}){
  const [data,setData]=useState<Overview>(),[error,setError]=useState(false);
  const filter=new URLSearchParams(location.search).get('filter')||'';
  const lead=capabilities.includes('training.lead');
  const admin=capabilities.some(c=>c==='grants.admin'||c==='templates.publish');
  useEffect(()=>{
    let active=true;
    api('owner'+(filter?'?filter='+encodeURIComponent(filter):''))
      .then(result=>{if(active)setData(result)})
      .catch(()=>{if(active)setError(true)});
    return ()=>{active=false};
  },[filter]);
  return <main className="staff manager">
    <link rel="stylesheet" href={STAFF_STYLES}/>
    <div className="manager-head">
      <div><p className="eyebrow">Hueytown · Team training</p><h1>Manager home</h1></div>
      <nav aria-label="Manage learners">
        <a className="manager-add" href={records+'?add=one'}>Add a learner</a>
        <a href={records+'?add=csv'}>Import CSV</a>
        <a href={records}>Learner records</a>
        {canReviewSignups&&<ReviewSignupsLink/>}
        <a href={records+'?status=complete'}>Plan recertification</a>
      </nav>
    </div>
    <nav aria-label="More tools" className="manager-tools">
      <a className="manager-add" href="/orientation/preview">Preview team orientation</a>
      <a href="/orientation/course">My assigned course</a>
      {lead&&<a href="/orientation/board">Station board</a>}
      {admin&&<a href="/orientation/admin">Admin</a>}
    </nav>
    {error?<div role="alert">We couldn’t open the team overview. <a href={home} onClick={e=>{if(!filter){e.preventDefault();location.reload()}}}>Reload manager home</a></div>
      :!data?<p role="status">Loading team progress…</p>:<>
      <section className="manager-priorities" aria-label="Follow up">
        <a href={records+'?status=expired'}>
          <span><strong>{data.recovery.expired.length}</strong>Expired links</span>
          <small>Review invitations</small>
        </a>
        <a href={home+'?filter=stalled'}>
          <span><strong>{data.counts.stalled}</strong>Stalled 7+ days</span>
          <small>See who needs a check-in</small>
        </a>
        <a href={records+'?status=recert'}>
          <span><strong>{data.counts.recert}</strong>Repeats underway</span>
          <small>Check repeat progress</small>
        </a>
      </section>
      <div className="manager-columns">
        <section aria-label="Matching records" className="manager-results">
          <h2>Team progress</h2>
          <nav aria-label="Status counts">
            <a href={home} aria-current={!filter?'page':undefined}>All</a>
            {Object.entries(data.labels).map(([key,label])=>
              <a key={key} data-count={key} aria-current={filter===key?'page':undefined} href={home+'?filter='+key}>{label} ({data.counts[key]})</a>)}
          </nav>
          <div className="manager-result-title">
            <h3>{filter?data.labels[filter]:'All active learners'}</h3>
            <span>{data.rows.length} {data.rows.length===1?'person':'people'}</span>
          </div>
          <p>{filter?guidance[filter]:'People may appear in several groups. Orientation and station sign-off are tracked separately.'}</p>
          <ul>{data.rows.map(r=><li key={r.email} data-record={r.email}>
            <div className="manager-person">
              <div><strong>{r.name||r.email}</strong>{r.name&&<small>{r.email}</small>}</div>
              <span className="manager-state">{stage(r)}</span>
            </div>
            <div className="manager-level">
              <progress aria-label={'Orientation progress for '+(r.name||r.email)} value={r.progress} max={r.total}/>
              <span>Round {r.cycle} · {r.progress} of {r.total} steps</span>
            </div>
            {r.missedSteps.length>0&&<p className="manager-coach"><strong>Review with a trainer</strong> · Missed checkpoint steps {r.missedSteps.join(', ')}</p>}
          </li>)}</ul>
          {!data.rows.length&&<p>No matching records.</p>}
        </section>
        <section aria-label="Recovery" className="manager-followup">
          <h2>Setup and follow-up</h2>
          <p>Share the <a href="/orientation/signup">signup form</a> with new learners. Approved learners receive a personal email link to create their password.</p>
          <a href={records+'?status=invited'}>Review pending setup</a>
          <p>Queued or sent emails don’t confirm arrival. Check for activation before resending a link.</p>
          <Names people={data.recovery.expired} heading="Expired invites"/>
          {data.recovery.expired.length>0&&<a href={records+'?status=expired'}>Review expired links</a>}
          <Names people={data.recovery.unassigned} heading="People with no station assignment"/>
          {lead&&<a href="/orientation/coverage">Review trainer coverage</a>}
          <h3>After orientation</h3>
          <p>Collect the handbook signature in Workstream. Ask a trainer to verify station readiness.</p>
        </section>
      </div>
    </>}
  </main>;
}
