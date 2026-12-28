import {useEffect,useState} from 'react';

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
  const [token]=useState(()=>new URLSearchParams(location.hash.slice(1)).get('invite')||
    (route==='activate'&&sessionStorage.getItem('orientation-setup'))||'');
  const missing=route==='activate'&&!token;
  const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState('');
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false),[show,setShow]=useState(false);
  const heading=token?'Create your password':route==='records'?'Sign in to learner records':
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
        <p className="entry-greeting">{missing?'Missing your setup link?':manager?'Welcome, leaders.':token?'You’re invited.':'Welcome to the team!'}</p>
        <p className="entry-note" id="entry-note">{token?'Use the email address that received this invitation.':missing?
          'Open the full link in your setup email. If it expired, ask your manager for a new one. Already set up? Sign in below.':
          manager?'Use your manager account to add people, review invitations and follow up on training. First time? Open your personal setup email first.':
          <><strong>First time?</strong> Open the link in your setup email to create your password. No email? Ask your manager for a new link.</>}</p>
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
      <footer>{token||manager?
        <a href="/orientation/start" onClick={()=>sessionStorage.removeItem('orientation-setup')}>
          {token?'Already have a password? Sign in':'Go to team member orientation'}</a>:
        'Forgot your password? Ask your manager for a reset email.'}</footer>
    </section>
  </main>;
}
