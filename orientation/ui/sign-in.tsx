import {useEffect,useRef,useState} from 'react';

type Props={
  onSignedIn:()=>Promise<void>;activate:()=>void;call:(op:string,body:object)=>Promise<any>;
  route:string;
};

function WelcomeMark({manager}:{manager:boolean}){
  return <svg className="welcome-mark" width="52" height="52" viewBox="0 0 52 52" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {manager?<><rect x="12" y="10" width="28" height="34" rx="5"/>
      <rect x="20" y="7" width="12" height="7" rx="2" fill="#e6f0f4"/>
      <path d="m18 22 2 2 4-5m4 3h6M18 33l2 2 4-5m4 3h6"/></>:
      <><path d="m7 24 38-15-11 34-10-12-7 6 .4-9z" fill="#fff"/>
        <path d="M17.4 28 45 9 24 31m-7 6 7-6M6 35l4-3m-1 10 5-4"/></>}
  </svg>
}
export default function SignIn({onSignedIn,activate,call,route}:Props){
  const manager=route==='records'||route==='owner';
  const reviewing=route==='records'&&location.hash==='#requests';
  const recoverySource=reviewing?'requests':manager?route:'';
  const recoveryPath='/orientation/forgot-password'+(recoverySource?'?from='+recoverySource:'');
  const [token]=useState(()=>new URLSearchParams(location.hash.slice(1)).get('invite')||
    (route==='activate'&&sessionStorage.getItem('orientation-setup'))||'');
  const missing=route==='activate'&&!token;
  const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState('');
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false),[show,setShow]=useState(false);
  const heading=token?'Create your password':reviewing?'Sign in to review signup requests':route==='records'?'Sign in to learner records':
    manager?'Sign in to manager home':'Sign in to orientation';
  useEffect(()=>{
    if(token){sessionStorage.setItem('orientation-setup',token);activate()}
    const title=document.title;
    document.title=heading+' | Chick-fil-A Hueytown';
    return ()=>{document.title=title};
  },[token,heading]);
  async function submit(e:React.FormEvent){
    e.preventDefault();
    if(busy)return;
    setMessage('');
    if(token&&password!==confirm){setMessage('The passwords do not match.');return}
    setBusy(true);
    try{
      await call(token?'activate':'login',{email,password,token});
      sessionStorage.removeItem('orientation-setup');
      if(token)sessionStorage.setItem('orientation-open-course','1');
      await onSignedIn();
    }catch(error){
      setMessage((error as Error).message);
      setBusy(false);
    }
  }
  const passwordType=show?'text':'password';
  return <main className={'entry'+(manager?' manager-entry':'')}>
    <section className="entry-intro" aria-label={manager?'Manager access':'Getting started'}>
      <WelcomeMark manager={manager}/>
      <div>
        <p className="eyebrow">{manager?'Manager access':token?'Account setup':'Team member orientation'}</p>
        <p className="entry-greeting">{missing?'Missing your setup link?':manager?'Welcome, leaders.':token?'Set your password':'Welcome to the team!'}</p>
        <p className="entry-note" id="entry-note">{token?'Enter the email address that received this link and choose a new password.':missing?
          'Open the full link in your setup email or request a fresh link below. Already set up? Sign in here.':
          reviewing?'Use the reviewer account that received the approval email.':
          manager?'Use your manager account to add people, review invitations and follow up on training. First time? Open your personal setup email first.':
          <><strong>New here?</strong> <a href="/orientation/signup">Sign up for orientation</a>. If you already have a setup email, open its link to create your password.</>}</p>
      </div>
    </section>
    <section className="entry-form">
      <h1 aria-describedby="entry-note">{heading}</h1>
      <form className="fields" onSubmit={submit}>
        <label>Email address<input type="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
          required value={email} onChange={e=>setEmail(e.target.value)}/></label>
        <div className="password-field">
          <div className="password-row"><label htmlFor="entry-password">{token?'New password':'Password'}</label>
            <button className="show-password" type="button" aria-label={show?'Hide password':'Show password'}
              onClick={()=>setShow(v=>!v)}>{show?'Hide':'Show'}</button></div>
          <input id="entry-password" type={passwordType} minLength={token?12:1} required
            aria-describedby={token?'password-help':undefined} autoComplete={token?'new-password':'current-password'}
            value={password} onChange={e=>setPassword(e.target.value)}/>
          {token&&<small id="password-help">Use at least 12 characters.</small>}
        </div>
        {token&&<label>Confirm password<input type={passwordType} autoComplete="new-password" required
          value={confirm} onChange={e=>setConfirm(e.target.value)}/></label>}
        {message&&<p role="alert" className="notice">{message}</p>}
        <button className="primary" disabled={busy}>{busy?'Please wait…':token?'Set password and open orientation':'Sign in'}</button>
      </form>
      <footer className="entry-account-links">
        <a href={recoveryPath} onClick={()=>sessionStorage.removeItem('orientation-setup')}>
          {manager?'Set up or reset your password':token||missing?'Request a fresh password link':'Forgot your password?'}</a>
        {(token||manager)&&
        <a href="/orientation/start" onClick={()=>sessionStorage.removeItem('orientation-setup')}>
          {token?'Already have a password? Sign in':'Go to team member orientation'}</a>}
      </footer>
    </section>
  </main>;
}

export function ForgotPassword({call}:{call:Props['call']}){
  const [email,setEmail]=useState(''),[busy,setBusy]=useState(false),[sent,setSent]=useState(false),[error,setError]=useState('');
  const heading=useRef<HTMLHeadingElement>(null);
  const source=new URLSearchParams(location.search).get('from');
  const manager=source==='requests'||source==='records'||source==='owner';
  const returnPath=source==='requests'?'/orientation/records#requests':manager?'/orientation/'+source:'/orientation/start';
  const formTitle=manager?'Set up or reset your manager password':'Set up or reset your password';
  const sentTitle=manager?'Check your manager email':'Check your email';
  useEffect(()=>{
    const previous=document.title;
    document.title='Password help | Chick-fil-A Hueytown';
    return ()=>{document.title=previous};
  },[]);
  useEffect(()=>{if(sent)heading.current?.focus()},[sent]);
  async function submit(event:React.FormEvent){
    event.preventDefault();
    if(busy)return;
    setBusy(true);setError('');
    try{
      await call('requestPasswordReset',{email:email.trim()});
      setSent(true);
    }catch{
      setError('We couldn’t submit your request. Please try again.');
    }finally{setBusy(false)}
  }
  return <main className={'entry'+(manager?' manager-entry':'')}>
    <section className="entry-intro" aria-label="Account access">
      <WelcomeMark manager={manager}/>
      <div>
        <p className="eyebrow">{manager?'Manager access':'Team member orientation'}</p>
        <p className="entry-greeting">Password help</p>
        <p className="entry-note" id="entry-note">{manager?'Use the email address registered for your manager access.':'Use the email address your restaurant has on file.'} You can use the same link to set your first password or choose a new one.</p>
      </div>
    </section>
    <section className="entry-form">
      <h1 ref={heading} tabIndex={-1} aria-describedby={sent?'reset-confirmation':'entry-note'}>{sent?sentTitle:formTitle}</h1>
      {sent?<p id="reset-confirmation" role="status">If <strong>{email.trim()}</strong> belongs to an approved team member or designated manager, look for “Your Chick-fil-A Hueytown orientation login” in that inbox or spam folder. Open the latest link within one hour and enter the same email address to set your password. Wait 10 minutes before requesting another email.</p>:
        <form className="fields" onSubmit={submit}>
          <label>Email address<input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
            required maxLength={254} value={email} disabled={busy} onChange={e=>setEmail(e.target.value)}/></label>
          {error&&<p role="alert" className="notice">{error}</p>}
          <button className="primary" disabled={busy}>{busy?'Sending…':'Email me a password link'}</button>
        </form>}
      <footer className="entry-account-links"><a href={returnPath}>Back to sign in</a></footer>
    </section>
  </main>;
}

export function Signup({call}:{call:Props['call']}){
  const [name,setName]=useState(''),[email,setEmail]=useState('');
  const [busy,setBusy]=useState(false),[sent,setSent]=useState(false),[error,setError]=useState('');
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(sent)heading.current?.focus()},[sent]);
  useEffect(()=>{
    const title=document.title;
    document.title='Sign up for orientation | Chick-fil-A Hueytown';
    return ()=>{document.title=title};
  },[]);
  async function submit(event:React.FormEvent){
    event.preventDefault();
    if(busy)return;
    if(!name.trim()){setError('Enter your full name.');return}
    setBusy(true);setError('');
    try{
      await call('requestAccess',{name:name.trim(),email:email.trim()});
      setSent(true);
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  return <main className="entry">
    <section className="entry-intro" aria-label="Getting started">
      <WelcomeMark manager={false}/>
      <div>
        <p className="eyebrow">Team member orientation</p>
        <p className="entry-greeting">Welcome to the team!</p>
        <p className="entry-note" id="entry-note">Request access with an email you can check. Once a manager approves your request, you’ll receive a link to set your password.</p>
      </div>
    </section>
    <section className="entry-form">
      <h1 ref={heading} tabIndex={-1} aria-describedby={sent?'signup-confirmation':'entry-note'}>{sent?'Request received':'Sign up for orientation'}</h1>
      {sent?<p id="signup-confirmation" role="status">For a new account, watch <strong>{email.trim()}</strong> for your setup email after approval. If you already have a password, you can sign in now.</p>:
        <form className="fields" onSubmit={submit}>
          <label>Full name<input autoComplete="name" required maxLength={150} value={name}
            disabled={busy} onChange={e=>setName(e.target.value)}/></label>
          <label>Email address<input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
            required maxLength={254} value={email} disabled={busy} onChange={e=>setEmail(e.target.value)}/></label>
          {error&&<p role="alert" className="notice">{error}</p>}
          <button className="primary" disabled={busy}>{busy?'Sending…':'Request access'}</button>
        </form>}
      <footer><a href="/orientation/start">Already have a password? Sign in</a></footer>
    </section>
  </main>;
}
