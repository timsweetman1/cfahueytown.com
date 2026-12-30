import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';

type Service = (op:string,input?:object)=>Promise<any>;
type Row = {
  email:string; name:string; active:boolean; manager:boolean; enrolled:boolean; staged:boolean;
  progress:number; total:number; pinned:boolean; paused?:boolean; missedSteps:number[]; retries:number|string; updated:string|null; email_sent:string|null;
  email_requested:string|null; invite_expires:string|null; cycle:number; cycleKey:string;
  completed_at:string|null; previous_completed_at:string|null; assigned_at:string|null;
};
type Cycle = {
  cycle:number; cycleKey:string; version:string; assigned_at:string|null; assigned_by:string|null;
  progress:number; total:number; missedSteps:number[]; completed_at:string|null; acknowledgments:string[]; receipt:string|null; retries:number;
};
type Preview = {
  rows:{line:number;email:string;name:string;status:'new'|'existing'|'duplicate'|'invalid'|'protected'|'inactive';reason:string}[];
  previewKey:string;
};
const labels = {
  all:'All accounts', staged:'Awaiting invitation', invited:'Awaiting setup', expired:'Invitation expired',
  recert:'Recertification due', ready:'Not started', progress:'In progress', complete:'Completed', inactive:'Access removed', manager:'Managers'
};
type Filter = keyof typeof labels;
type Single = 'invite'|'resend'|'reset'|'revoke';
type Action = Single|'bulkInvite'|'recertify';
type Panel = {kind:'add'; upload?:boolean}|{kind:'history'; person:Row}|{kind:'confirm'; action:Action; people:Row[]};
const start='/orientation/start';
const central = new Intl.DateTimeFormat('en-US',{
  timeZone:'America/Chicago', year:'numeric',month:'short',day:'numeric',
  hour:'numeric',minute:'2-digit',timeZoneName:'short'
});
function date(value:string|null){
  return value && Number.isFinite(Date.parse(value)) ? central.format(new Date(value)) : '';
}
function state(r:Row):Filter {
  if(r.manager)return 'manager';
  if(!r.active)return 'inactive';
  if(r.staged)return 'staged';
  if(!r.enrolled)return r.invite_expires && Date.parse(r.invite_expires)<=Date.now()?'expired':'invited';
  if(r.total>0 && r.progress>=r.total)return 'complete';
  return r.progress?'progress':'ready';
}
function status(r:Row){
  const stage=state(r);
  if(stage==='invited')return r.email_sent?'Setup email sent':r.email_requested?'Email queued':'Invited';
  if(stage==='complete')return r.completed_at?'Completed and acknowledged':'Receipt unavailable';
  if(r.paused)return 'Course paused';
  if(stage==='manager')return 'Manager';
  return labels[stage];
}
const canStageInvite=(r:Row)=>r.active&&!r.manager&&r.staged&&!r.enrolled;
const canRepeat=(r:Row)=>!r.paused&&r.active&&r.enrolled&&state(r)==='complete' && !!r.completed_at && !!r.cycleKey;
const keyFor=(r:Row)=>JSON.stringify([r.email,r.cycleKey]);
const csvField=(value:string)=>'"'+value.replaceAll('"','""')+'"';
function download(filename:string, rows:unknown[][]) {
  const safe=(value:unknown)=>{
    const v=String(value??'').replace(/[\x00-\x1f\x7f]/g,' ');
    // Quoting alone does not stop spreadsheets from evaluating imported formulas.
    return csvField(/^[\s\u200B-\u200F]*[=+\-@＝＋－＠]/u.test(v)?"'"+v:v);
  };
  const body=rows.map(row=>row.map(safe).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\uFEFF',body,'\r\n'],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url; link.download=filename+'.csv';
  document.body.append(link); link.click(); link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function exportRoster(people:Row[]){
  download('orientation-progress',[
    ['Name','Email','Status','Cycle','Assigned (Central)','Steps completed','Total steps','Incorrect answers','Missed checkpoint steps',
     'Last activity (Central)','Acknowledged (Central)','Prior acknowledgment (Central)','Setup email sent (Central)','Setup expires (Central)'],
    ...people.map(r=>[r.name,r.email,status(r),r.cycle,date(r.assigned_at),r.progress,r.total,r.retries,r.missedSteps.join(', '),
      date(r.updated),date(r.completed_at),date(r.previous_completed_at),date(r.email_sent),date(r.invite_expires)])
  ]);
}
function Modal({title,close,busy,children}:{title:string;close:()=>void;busy:boolean;children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  // Close while the dialog is attached so focus returns to its opener.
  useLayoutEffect(()=>{
    const d=dialog.current!;
    d.showModal();
    return ()=>d.close();
  },[]);
  return <dialog className="rec-modal" ref={dialog} aria-labelledby="rec-heading"
    onCancel={e=>{e.preventDefault(); if(!busy)close()}}>
    <div className="rec-between rec-dialog-top"><h2 id="rec-heading">{title}</h2>
      <button type="button" onClick={close} disabled={busy}>Close</button>
    </div>
    {children}
  </dialog>;
}
function History({call,person}:{call:Service;person:Row}){
  const [cycles,setCycles]=useState<Cycle[]|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    let alive=true;
    call('people',{action:'history',email:person.email})
      .then(d=>{if(alive)setCycles(d.cycles)})
      .catch(e=>{if(alive)setError(e.message)});
    return ()=>{alive=false};
  },[call,person.email]);
  return <>
    <p><strong>{person.name||person.email}</strong>{person.name && <><br/>{person.email}</>}</p>
    <p className="rec-muted">These records document orientation acknowledgment. Workstream handles official handbook signatures separately. A trainer confirms station readiness.</p>
    {error?<p role="alert">{error}</p>:!cycles?<p role="status">Loading history…</p>:!cycles.length?<p>No assignments yet.</p>:<>
      <button onClick={()=>download('orientation-history',[
        ['Name','Email','Cycle','Version','Assigned (Central)','Assigned by','Steps completed','Incorrect answers','Missed checkpoint steps','Acknowledged (Central)','Receipt','Statements acknowledged'],
        ...cycles.map(c=>[person.name,person.email,c.cycle,c.version,date(c.assigned_at),c.assigned_by,c.progress,c.retries,c.missedSteps.join(', '),
          date(c.completed_at),c.receipt,c.completed_at?c.acknowledgments.join(' | '):''])
      ])}>Download history CSV</button>
      {cycles.map(c=><section className="rec-cycle" key={c.cycleKey}>
        <h3>{c.version} · Cycle {c.cycle} · {c.completed_at?'Acknowledged':c.progress?'In progress':'Not started'}</h3>
        <p>{c.completed_at && <><strong>{date(c.completed_at)}</strong><br/></>}
          {c.progress} of {c.total} steps · Incorrect answers {c.retries}<br/>
          {c.missedSteps.length>0&&<>Missed checkpoint steps {c.missedSteps.join(', ')}<br/></>}
          {c.assigned_at?'Assigned '+date(c.assigned_at):'Assignment date unavailable'}{c.assigned_by?' by '+c.assigned_by:''}</p>
        {c.completed_at && (c.acknowledgments.length?
          <><strong>Statements acknowledged</strong><ul>{c.acknowledgments.map((s,i)=><li key={i}>{s}</li>)}</ul></>:
          <p>No statement text was saved for this cycle.</p>)}
        <small>Version {c.version}{c.receipt && <><br/>Receipt {c.receipt}</>}</small>
      </section>)}
    </>}
  </>;
}
type Commit=(job:()=>Promise<string>, focus?:Filter)=>void;
function AddPeople({call,rows,busy,commit,selectMatches,upload}:{
  call:Service;rows:Row[];busy:boolean;upload?:boolean;commit:Commit;selectMatches:(people:Row[])=>void;
}){
  const [mode,setMode]=useState<'one'|'file'>(upload?'file':'one');
  const [email,setEmail]=useState(''),[name,setName]=useState('');
  const [file,setFile]=useState<File|null>(null);
  const [pending,setPending]=useState(false),[error,setError]=useState('');
  const [preview,setPreview]=useState<(Preview & {csv:string})|null>(null);
  async function check(){
    if(pending||busy)return;
    setError('');setPending(true);
    try {
      if(mode==='file' && (!file||file.size>256*1024))throw Error('Choose a CSV file up to 256 KB.');
      const csv=mode==='file'?await file!.text():'email,name\r\n'+[email.trim(),name.trim()].map(csvField).join(',');
      const d:Preview=await call('people',{action:'preview',csv});
      setPreview({...d,csv});
    }catch(e){setError((e as Error).message)}
    finally{setPending(false)}
  }
  if(preview){
    const added=preview.rows.filter(r=>r.status==='new');
    const existing=new Set(preview.rows.filter(r=>r.status==='existing').map(r=>r.email));
    const matches=rows.filter(r=>existing.has(r.email)&&canRepeat(r));
    return <>
      <p><strong>{added.length} new · {preview.rows.length-added.length} skipped</strong></p>
      <p>Confirm to add new learners and queue a personal setup email for each of them. Skipped rows receive no email.</p>
      <ol className="rec-list" aria-label="Import preview">
        {preview.rows.map(r=><li key={r.line}>
          <small>Row {r.line} · {r.status==='new'?'Ready to add':r.status}</small>
          <b>{r.name||r.email||'Missing email'}</b>{r.name && r.email && <span>{r.email}</span>}
          {r.reason&&<span>{r.reason}</span>}
        </li>)}
      </ol>
      <div className="rec-actions">
        {added.length>0 && <button className="primary" disabled={busy} onClick={()=>commit(async()=>{
          const d=await call('people',{action:'import',csv:preview.csv,previewKey:preview.previewKey,sendInvites:true});
          return 'Added '+d.created+' · Setup emails queued '+d.queued+'. Check the roster for sent status.';
        },'all')}>{busy?'Saving…':'Import and email '+added.length+(added.length===1?' new person':' new people')}</button>}
        <button disabled={busy} onClick={()=>{setPreview(null);setFile(null)}}>{mode==='file'?'Choose another file':'Edit learner'}</button>
      </div>
      {matches.length>0 && <div className="rec-cycle">
        <h3>Recertify existing learners</h3>
        <p>Select completed learners for a separate assignment. This closes the preview without importing new people. To do both, import first, then preview the same file again.</p>
        <button disabled={busy} onClick={()=>selectMatches(matches)}>Select {matches.length} completed {matches.length===1?'learner':'learners'}</button>
      </div>}
    </>;
  }
  return <>
    <div className="rec-actions">
      <button aria-pressed={mode==='one'} disabled={pending} onClick={()=>{setMode('one');setFile(null);setError('')}}>One learner</button>
      <button aria-pressed={mode==='file'} disabled={pending} onClick={()=>{setMode('file');setError('')}}>Import CSV</button>
    </div>
    <form className="rec-form" onSubmit={e=>{e.preventDefault();check()}}>
      {mode==='one'?<>
        <label>Learner’s email<input type="email" autoComplete="off" required maxLength={254}
          value={email} disabled={pending} onChange={e=>setEmail(e.target.value)}/></label>
        <label>Name (optional)<input autoComplete="off" maxLength={150} value={name} disabled={pending} onChange={e=>setName(e.target.value)}/></label>
      </>:<>
        <p>Choose a CSV with up to 500 learners and 256 KB. Use <code>email</code>, <code>email,name</code> or <code>first_name,last_name,email</code> as the first row. Names are optional.</p>
        <button type="button" onClick={()=>download('learner-template',[['email','name']])}>Download blank template</button>
        <label>Learner CSV<input type="file" accept=".csv,text/csv" disabled={pending}
          onChange={e=>setFile(e.target.files?.[0]??null)}/></label>
        {file&&<small>Selected file · {file.name}</small>}
      </>}
      <small>Preview first. You can check for duplicates and fix skipped rows before adding anyone.</small>
      {error&&<div role="alert">{error}</div>}
      <button disabled={pending||busy||(mode==='file'&&!file)} className="primary">{pending?'Checking…':mode==='file'?'Preview CSV':'Review learner'}</button>
    </form>
  </>;
}

const actions:Record<Action,{name:string;description:string}>={
  invite:{name:'Restore & email login',description:'Restore orientation access and email a new password setup link. Recorded progress stays on file.'},
  revoke:{name:'Remove access',description:'Sign this learner out and remove orientation access. Recorded progress stays on file.'},
  reset:{name:'Email password reset',description:'Sign this learner out, disable the current password and email a new password setup link.'},
  resend:{name:'Resend setup email',description:'Replace the previous setup link and email a new one.'},
  bulkInvite:{name:'Send setup emails',description:'Queue personal setup links only for the selected learners awaiting invitation.'},
  recertify:{name:'Assign full orientation again',description:'Each selected learner will repeat the full course, all checkpoints and a new dated acknowledgment. Prior records stay on file. Existing passwords still work. No email will be sent.'}
};
function Learner({row:r,busy,selected,toggle,open}:{
  row:Row;busy:boolean;selected:boolean;toggle:()=>void;open:(p:Panel)=>void;
}){
  const invite=canStageInvite(r), repeat=canRepeat(r);
  const accountActions:Action[]=!r.active?['invite']:invite?['bulkInvite','revoke']:r.enrolled?['reset','revoke']:['resend','revoke'];
  return <li className="rec-learner">
    <div className="rec-identity">
      {(invite||repeat)&&<label className="rec-check">
        <input type="checkbox" aria-label={'Select '+r.email+' for '+(invite?'invitation':'repeat orientation')}
          disabled={busy} checked={selected} onChange={toggle}/>
      </label>}
      <div><b>{r.name||r.email}</b>{r.name&&<div className="rec-muted">{r.email}</div>}
        <span className="rec-status" data-state={state(r)}>{status(r)}</span>
        {!r.staged&&r.active&&!r.enrolled&&r.invite_expires&&<small>{state(r)==='expired'?'Expired':'Setup expires'} {date(r.invite_expires)}</small>}
      </div>
    </div>
    <div className="rec-metrics">
      <strong>Cycle {r.cycle||1} · {r.progress} / {r.total} steps</strong>
      {state(r)==='complete'&&!repeat&&<small>{r.paused?'Repeat assignment unavailable while this course is paused.':'Check the saved receipt before assigning another round.'}</small>}
      <progress aria-label={'Course progress for '+r.email} value={r.progress} max={r.total}/>
      <small>Incorrect answers · {r.retries}</small>
      {r.missedSteps.length>0&&<small>Missed checkpoint steps {r.missedSteps.join(', ')}</small>}
    </div>
    <div className="rec-dates">
      {r.completed_at?<><strong>Acknowledged</strong><span>{date(r.completed_at)}</span></>:
        r.updated?<><strong>Last activity</strong><span>{date(r.updated)}</span></>:
        !r.enrolled&&r.active&&r.email_sent?<><strong>Setup email sent</strong><span>{date(r.email_sent)}</span></>:
        !r.enrolled&&r.active&&r.email_requested?<><strong>Setup requested</strong><span>{date(r.email_requested)}</span></>:
        r.assigned_at?<><strong>Assigned</strong><span>{date(r.assigned_at)}</span></>:
        <span className="rec-muted">No activity yet</span>}
      {r.previous_completed_at&&<small>Prior completion · {date(r.previous_completed_at)}</small>}
    </div>
    {!r.manager&&<div className="rec-row-actions">
      <button disabled={busy} onClick={()=>open({kind:'history',person:r})}>History</button>
      <details>
        <summary>Actions</summary>
        <div className="rec-menu">
          {(repeat?(['recertify',...accountActions] as Action[]):accountActions).map(action=>
            <button key={action} disabled={busy} className={action==='revoke'?'rec-danger':''}
              onClick={e=>{e.currentTarget.closest('details')!.open=false;open({kind:'confirm',action,people:[r]})}}>
              {action==='bulkInvite'?'Send setup email':actions[action].name}
            </button>)}
        </div>
      </details>
    </div>}
  </li>;
}
type SignupRequest = {id:string;name:string;email:string;requestedAt:string};
function SignupRequests({call,refreshRoster}:{call:Service;refreshRoster:()=>Promise<void>}){
  const [requests,setRequests]=useState<SignupRequest[]>([]);
  const [loading,setLoading]=useState(true),[reload,setReload]=useState(0);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [loadError,setLoadError]=useState('');
  const heading=useRef<HTMLHeadingElement>(null),feedback=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(location.hash!=='#requests')return;
    const frame=requestAnimationFrame(()=>heading.current?.focus());
    return ()=>cancelAnimationFrame(frame);
  },[]);
  useEffect(()=>{
    let current=true;
    setLoading(true);setLoadError('');
    call('signupRequests')
      .then(data=>{if(current)setRequests(data.requests)})
      .catch(e=>{if(current)setLoadError(e.message)})
      .finally(()=>{if(current)setLoading(false)});
    return ()=>{current=false};
  },[call,reload]);
  async function decide(request:SignupRequest,decision:'approve'|'decline'){
    if(busy||loading)return;
    setBusy(true);setError('');setNotice('');
    try{
      const result=await call('reviewSignup',{id:request.id,decision});
      const who=request.name+' ('+request.email+')';
      if(result.status==='existing')setNotice(who+' already has an account. The request has been closed.');
      else if(result.status==='declined')setNotice('Declined the request from '+who+'.');
      else if(result.delivery)setNotice('Approved '+who+'. Setup email '+(result.delivery==='sent'?'sent.':'queued.'));
      else setNotice(who+' was already approved.');
      setRequests(current=>current.filter(item=>item.id!==request.id));
      if(decision==='approve')await refreshRoster();
    }catch(e){setError((e as Error).message)}
    finally{
      setBusy(false);setReload(value=>value+1);
      requestAnimationFrame(()=>feedback.current?.focus());
    }
  }
  return <section id="requests" className="rec-roster rec-requests" aria-labelledby="requests-heading">
    <div className="rec-between">
      <h2 id="requests-heading" ref={heading} tabIndex={-1}>Signup requests</h2>
      <button disabled={busy||loading} onClick={()=>{setError('');setReload(value=>value+1)}}>Refresh requests</button>
    </div>
    <div ref={feedback} tabIndex={-1} className="rec-result">
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert">{error}</p>}
    </div>
    {loadError?<p role="alert">{loadError}</p>:loading?<p role="status">Loading requests…</p>:
      !requests.length?<p>No signup requests are waiting for approval.</p>:<>
        <p>Approve a new team member to email them a personal setup link.</p>
        <ul className="rec-people">{requests.map(request=><li key={request.id} className="rec-between">
          <div><strong>{request.name}</strong><div>{request.email}</div><small>Requested {date(request.requestedAt)}</small></div>
          <div className="rec-actions">
            <button className="primary" disabled={busy} onClick={()=>decide(request,'approve')}
              aria-label={'Approve '+request.email}>Approve</button>
            <button disabled={busy} onClick={()=>decide(request,'decline')}
              aria-label={'Decline '+request.email}>Decline</button>
          </div>
        </li>)}</ul>
      </>}
  </section>;
}
export default function Records({call,canReviewSignups}:{signOut:()=>void;call:Service;canReviewSignups?:boolean}){
  const [rows,setRows]=useState<Row[]>([]),[total,setTotal]=useState(0);
  const params=new URLSearchParams(location.search);
  const statusParam=params.get('status')||'all';
  const [filter,setFilter]=useState<Filter>(()=>Object.hasOwn(labels,statusParam)?statusParam as Filter:'all');
  const [search,setSearch]=useState('');
  // Manager shortcuts can only open a blank preview. Queries never select or write accounts.
  const shortcut=useRef(params.get('add'));
  const addButton=useRef<HTMLButtonElement>(null);
  const [selected,setSelected]=useState<Set<string>>(new Set());
  const [panel,setPanel]=useState<Panel|null>(null),[busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(''),[error,setError]=useState(''),[stale,setStale]=useState(false);
  const [manualLink,setManualLink]=useState('');
  const sequence=useRef(0), writing=useRef(false);
  const feedback=useRef<HTMLDivElement>(null);

  async function refresh(){
    const id=++sequence.current;
    try{
      const data=await call('roster');
      if(id!==sequence.current)return;
      setRows(data.rows);setTotal(data.total);setStale(false);
    }catch{
      if(id===sequence.current)setStale(true);
    }
  }
  useEffect(()=>{refresh();return ()=>{sequence.current++}},[]);
  useEffect(()=>{
    if(!total||stale||!shortcut.current)return;
    const request=shortcut.current;
    shortcut.current=null;
    if(request==='one'||request==='csv'){
      addButton.current?.focus();
      open({kind:'add',upload:request==='csv'});
    }
  },[total,stale]);
  const waiting=rows.some(r=>r.active&&!r.enrolled&&r.email_requested&&!r.email_sent&&Date.parse(r.invite_expires||'')>Date.now());
  useEffect(()=>{
    if(!waiting||busy||panel)return;
    const timer=window.setInterval(refresh,15000);
    return ()=>window.clearInterval(timer);
  },[waiting,busy,panel]);

  function changeFilter(next:Filter,term=''){
    setFilter(next);setSearch(term);setSelected(new Set());
  }
  function open(p:Panel){
    // Older poll responses cannot change the people being confirmed.
    sequence.current++;
    setPanel(p);setError('');setNotice('');
  }
  function showResult(){
    requestAnimationFrame(()=>feedback.current?.focus());
  }
  const commit:Commit=async(job,focus)=>{
    if(writing.current||stale)return;
    writing.current=true;setBusy(true);setNotice('');setError('');
    try{
      const result=await job();
      setNotice(result);
      if(focus)changeFilter(focus);
    }catch(e){
      setError((e as Error).message+' Check the refreshed roster before trying again.');
    }finally{
      setSelected(new Set());setPanel(null);
      await refresh();
      setBusy(false);writing.current=false;showResult();
    }
  };
  function confirmAction(action:Action,people:Row[]){
    if(!people.length||people.length>500||people.some(r=>r.manager))return;
    if(action==='bulkInvite'){
      if(!people.every(canStageInvite))return;
      commit(async()=>{
        const d=await call('people',{action:'invite',emails:people.map(r=>r.email)});
        return 'Setup emails queued · '+d.queued+'. Check the roster for sent status.';
      },'all');
    }else if(action==='recertify'){
      if(!people.every(r=>canRepeat(r)))return;
      commit(async()=>{
        const d=await call('people',{action:'recertify',people:people.map(({email,cycleKey})=>({email,cycleKey}))});
        return 'Repeat assignments · '+d.assigned+'. Share the sign-in link with these learners. No email was sent.';
      },'all');
    }else{
      const email=people[0].email;
      commit(async()=>{
        const d=await call('manage',{action,email,delivery:'email'});
        if(action==='revoke')return 'Access removed for '+email+'.';
        return 'Setup email '+(d.status==='sent'?'sent':'queued')+' for '+email+'.';
      },'all');
    }
  }
  async function copyLink(){
    const url=new URL(start,window.location.origin).href;
    try{
      await navigator.clipboard.writeText(url);
      setNotice('Sign-in link copied. New learners can use it to request access.');
      setManualLink('');
    }catch{setManualLink(url)}
  }

  const q=search.trim().toLowerCase();
  const visible=rows.filter(r=>(filter==='all'||(filter==='recert'&&r.active&&!r.manager&&r.cycle>1&&r.progress<r.total)||state(r)===filter)&&
    (!q||r.email.toLowerCase().includes(q)||r.name?.toLowerCase().includes(q)));
  const groups=[
    {action:'bulkInvite' as const,rows:visible.filter(canStageInvite),label:'awaiting invitation',verb:'Invite'},
    {action:'recertify' as const,rows:visible.filter(r=>canRepeat(r)),label:'eligible completions',verb:'Recertify'}
  ];
  const summary:Filter[]=['all','invited','progress','complete'];
  const inactive=busy||stale||!total;
  function choose(people:Row[],checked:boolean){
    const next=new Set(selected);
    for(const r of people)checked?next.add(keyFor(r)):next.delete(keyFor(r));
    setSelected(next);
  }
  return <main className="rec">
    <link rel="stylesheet" href={RECORDS_STYLES}/>
    <div className="rec-between">
      <a href="/orientation/owner">Manager home</a>
      <a href="/orientation/preview">Preview team orientation</a>
      <button className="text-button" disabled={busy} onClick={copyLink} aria-describedby="rec-link-help">Copy sign-in link</button>
    </div>
    <p id="rec-link-help" className="rec-muted">Share this link to sign in or request access. Approved learners receive their own setup email.</p>
    {manualLink&&<label>Copy this link for learners
      <input readOnly value={manualLink} onFocus={e=>e.target.select()}/></label>}
    <div className="rec-between rec-title">
      <div><p className="eyebrow">Orientation manager</p><h1>Learner records</h1></div>
      <button ref={addButton} disabled={inactive} className="primary" onClick={()=>open({kind:'add'})}>+ Add people</button>
    </div>
    {canReviewSignups?<SignupRequests call={call} refreshRoster={refresh}/>:location.hash==='#requests'&&
      <p role="alert">Sign out and use the reviewer account that received the approval email.</p>}
    <div tabIndex={-1} ref={feedback} className="rec-result">
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert">{error}</p>}
      {stale&&<p role="alert">The roster could not be refreshed. Updates are paused until it reloads.</p>}
    </div>
    {total>0&&<div className="rec-summary" aria-label="Roster summary">
      {summary.map(k=><button key={k} aria-pressed={filter===k} disabled={busy} onClick={()=>changeFilter(k)}>
        <strong>{k==='all'?rows.length:rows.filter(r=>state(r)===k).length}</strong>
        {labels[k]}
      </button>)}
    </div>}
    <section className="rec-roster" aria-label="Roster">
      <div className="rec-toolbar">
        <label>Search learners<input type="search" placeholder="Name or email" value={search} disabled={busy}
          onChange={e=>changeFilter(filter,e.target.value)}/></label>
        <label>Status<select value={filter} disabled={busy}
          onChange={e=>changeFilter(e.target.value as Filter,search)}>
          {(Object.keys(labels) as Filter[]).map(k=><option key={k} value={k}>{labels[k]}</option>)}
        </select></label>
        <div className="rec-actions">
          <button disabled={busy} onClick={refresh}>Refresh</button>
          <button disabled={inactive||!visible.length} onClick={()=>exportRoster(visible)}>Download CSV ({visible.length})</button>
        </div>
      </div>
      {filter==='expired'&&<p className="rec-guidance">Check the email address first. Under Actions, choose Resend setup email to review the replacement before sending.</p>}
      {filter==='invited'&&<p className="rec-guidance">These learners still need to create a password. A sent email does not confirm delivery.</p>}
      {filter==='complete'&&<p className="rec-guidance">Select learners to repeat the full course. Previous receipts stay in History. You’ll review names before assigning.</p>}
      {filter==='recert'&&<p className="rec-guidance">These learners can return with their current password. Share the sign-in link to remind them.</p>}
      <div className="rec-between rec-count">
        <span role="status">{total?'Showing '+visible.length+' of '+rows.length:stale?'Roster unavailable':'Loading roster…'}</span>
        <span>All dates in Central time</span>
      </div>
      {groups.map(g=>{
        if(!g.rows.length)return null;
        const picked=g.rows.filter(r=>selected.has(keyFor(r)));
        return <div key={g.action} className="rec-between rec-bulk">
          <label>
            <input type="checkbox" checked={picked.length===g.rows.length} disabled={inactive||g.rows.length>500}
              ref={el=>{if(el)el.indeterminate=picked.length>0&&picked.length<g.rows.length}}
              onChange={e=>choose(g.rows,e.target.checked)}/>
            {g.rows.length===1?'Select 1 learner for '+(g.action==='recertify'?'recertification':'invitation'):'Select all '+g.rows.length+' '+g.label}
          </label>
          <button disabled={inactive||!picked.length||picked.length>500} onClick={()=>open({kind:'confirm',action:g.action,people:picked})}>
            {g.verb} ({picked.length})
          </button>
          {g.rows.length>500&&<small>Filter or select up to 500 at a time.</small>}
        </div>;
      })}
      {total>0&&!visible.length&&<p className="rec-empty">{rows.length?'No accounts match. Try another name or status.':'Add a learner or import a CSV to get started.'}</p>}
      <ul className="rec-people">{visible.map(r=>
        <Learner key={keyFor(r)} row={r} busy={inactive} open={open}
          selected={selected.has(keyFor(r))} toggle={()=>choose([r],!selected.has(keyFor(r)))}/>
      )}</ul>
    </section>
    <p className="rec-muted">Completion confirms orientation acknowledgment only. Collect official handbook signatures in Workstream and confirm station readiness with a trainer.</p>
    {panel&&<Modal close={()=>setPanel(null)} busy={busy}
      title={panel.kind==='add'?'Add people':panel.kind==='history'?'Orientation history':actions[panel.action].name}>
      {panel.kind==='add'?<AddPeople call={call} rows={rows} upload={panel.upload} busy={busy} commit={commit}
        selectMatches={people=>{changeFilter('complete');setSelected(new Set(people.map(keyFor)));setPanel(null);
          setNotice('Selected '+people.length+' matched completions. Check the names before assigning again.');showResult()}}/>:
        panel.kind==='history'?<History call={call} person={panel.person}/>:<>
          <p>{actions[panel.action].description}</p>
          <p><strong>Selected learners · {panel.people.length}</strong></p>
          <ul className="rec-list">{panel.people.map(r=><li key={r.email}>
            <b>{r.name||r.email}</b>{r.name&&<span>{r.email}</span>}
            {panel.action==='recertify'&&<small>Cycle {r.cycle} acknowledged {date(r.completed_at)}</small>}
          </li>)}</ul>
          <div className="rec-actions">
            <button disabled={busy} onClick={()=>setPanel(null)}>Cancel</button>
            <button className="primary" disabled={busy}
              onClick={()=>confirmAction(panel.action,panel.people)}>
              {busy?'Saving…':actions[panel.action].name+' ('+panel.people.length+')'}
            </button>
          </div>
        </>}
    </Modal>}
  </main>;
}
