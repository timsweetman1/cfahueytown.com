import {useEffect,useState} from 'react';
export default function SignIn({onSignedIn,activate,call}:{onSignedIn:()=>Promise<void>;activate:()=>void;call:(op:string,body:object)=>Promise<any>}){
  const [token]=useState(()=>new URLSearchParams(location.hash.slice(1)).get('invite')||sessionStorage.getItem('orientation-setup')||'');
  const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState('');
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{if(token){sessionStorage.setItem('orientation-setup',token);activate()}},[token]);
  async function submit(e:React.FormEvent){e.preventDefault();setMessage('');
    if(token&&password!==confirm){setMessage('The passwords do not match.');return}
    setBusy(true);
    try{await call(token?'activate':'login',{email,password,token});sessionStorage.removeItem('orientation-setup');if(token)sessionStorage.setItem('orientation-open-course','1');await onSignedIn()}
    catch(error){setMessage((error as Error).message);setBusy(false)}
  }
  return <main className="account"><p className="eyebrow">Team member orientation</p><h1>{token?'Create your password':'Sign in to orientation'}</h1>
    <form className="fields" onSubmit={submit}><label>Email address<input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)}/></label>
    <label>{token?'New password':'Password'}<input type="password" minLength={token?12:1} autoComplete={token?'new-password':'current-password'} required value={password} onChange={e=>setPassword(e.target.value)}/></label>
    {token&&<><small>Use at least 12 characters.</small><label>Confirm password<input type="password" autoComplete="new-password" required value={confirm} onChange={e=>setConfirm(e.target.value)}/></label></>}
    <button className="primary" disabled={busy}>{busy?'Please wait…':token?'Set password and open orientation':'Sign in'}</button></form>
    {message&&<p role="alert" className="notice">{message}</p>}
    <footer>{token?<a href="/orientation/start" onClick={()=>sessionStorage.removeItem('orientation-setup')}>Already have a password? Sign in</a>:'First time here or forgot your password? Ask your orientation manager for a personal setup link.'}</footer></main>;
}
