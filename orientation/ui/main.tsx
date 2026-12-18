import {useState,useEffect,lazy,Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import Course from './course';
import VideoCourse from './video-course';
import {navigate,useRoute} from './router';
const LearnerMessages=lazy(()=>import('./learner-messages'));
const Staff=lazy(()=>import('./staff'));
const Owner=lazy(()=>import('./owner'));
const Admin=lazy(()=>import('./admin'));
const Records=lazy(()=>import('./records'));
const ImportCourse=lazy(()=>import('./import-course'));
const base='/orientation';
const start=base+'/start';
const endpoint=base+'/service/';
async function call(op:string,input?:object){
  const response=await fetch(endpoint+op,input===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'Please try again.');
  return result;
}
function Header({signOut}:{signOut?:()=>void}){
  return <header><div className="brand"><img src="/logo-transparent.png" alt="Chick-fil-A"/><span>Hueytown</span></div>{signOut&&<button className="text-button" onClick={signOut}>Sign out</button>}</header>;
}
function SignIn({onSignedIn}:{onSignedIn:()=>Promise<void>}){
  const [token]=useState(()=>new URLSearchParams(location.hash.slice(1)).get('invite')||sessionStorage.getItem('orientation-setup')||'');
  const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState('');
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{if(token){sessionStorage.setItem('orientation-setup',token);navigate(base+'/activate',true)}},[token]);
  async function submit(e:React.FormEvent){e.preventDefault();setMessage('');
    if(token&&password!==confirm){setMessage('The passwords do not match.');return}
    setBusy(true);
    try{await call(token?'activate':'login',{email,password,token});sessionStorage.removeItem('orientation-setup');if(token)sessionStorage.setItem('orientation-open-course','1');await onSignedIn()}
    catch(error){setMessage((error as Error).message);setBusy(false)}
  }
  return <><Header/><main className="account"><p className="eyebrow">Team member orientation</p><h1>{token?'Create your password':'Sign in to orientation'}</h1>
    <form className="fields" onSubmit={submit}><label>Email address<input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)}/></label>
    <label>{token?'New password':'Password'}<input type="password" minLength={token?12:1} autoComplete={token?'new-password':'current-password'} required value={password} onChange={e=>setPassword(e.target.value)}/></label>
    {token&&<><small>Use at least 12 characters.</small><label>Confirm password<input type="password" autoComplete="new-password" required value={confirm} onChange={e=>setConfirm(e.target.value)}/></label></>}
    <button className="primary" disabled={busy}>{busy?'Please wait…':token?'Set password and open orientation':'Sign in'}</button></form>
    {message&&<p role="alert" className="notice">{message}</p>}
    <footer>{token?<a href={start} onClick={()=>sessionStorage.removeItem('orientation-setup')}>Already have a password? Sign in</a>:'First time here or forgot your password? Ask your orientation manager for a personal setup link.'}</footer></main></>;
}
function App({route}:{route:ReturnType<typeof useRoute>['route']}){
 const [user,setUser]=useState<{email:string;manager:boolean;capabilities:string[]}|null|undefined>(undefined),[data,setData]=useState<any>(null),[error,setError]=useState('');
 async function openSession(){
   const {user:sessionUser}=await call('state');
   const staff=sessionUser?.capabilities?.some((c:string)=>c==='training.observe'||c==='training.lead');
   if(sessionUser?.manager&&['start','activate'].includes(route)){setUser(sessionUser);navigate(base+'/owner',true);return}
   if(staff&&['start','activate'].includes(route)){setUser(sessionUser);navigate(base+(sessionUser.capabilities.includes('training.lead')?'/coverage':'/today'),true);return}
   if(sessionUser && !['dashboard','records','owner','admin','coverage','today','board','assignment','inbox','thread','channels','channel','handoffs','messages'].includes(route)){
     const material=await call('course');
     setData(material);
     if(route!=='course')navigate(start,true);
   }
   setUser(sessionUser);
 }
 useEffect(()=>{if(route==='import')return;
   const activation=route==='activate'&&(location.hash||sessionStorage.getItem('orientation-setup'));
   if(activation){setUser(null);return}
   openSession().catch(e=>setError(e.message));
 },[]);
 async function signOut(){
  window.dispatchEvent(new Event('orientation:clear-training'));
  sessionStorage.removeItem('orientation-training-queue');
  Object.keys(sessionStorage).filter(key=>key.startsWith('orientation-player-')).forEach(key=>sessionStorage.removeItem(key));
  setData(null);setUser(undefined);sessionStorage.removeItem('orientation-setup');sessionStorage.removeItem('orientation-open-course');
  try{await call('logout',{});localStorage.setItem('orientation-signout',crypto.randomUUID());location.replace(start)}
  catch(e){setError((e as Error).message)}
 }
 if(route==='import')return <><Header/><ImportCourse call={call}/></>;
 if(error)return <><Header signOut={user?signOut:undefined}/><main className="account"><h1>Orientation</h1><p role="alert">{error}</p><button onClick={()=>location.reload()}>Try again</button>{user?.manager&&<p><a href={base+'/records'}>Learner records</a></p>}</main></>;
 if(user===null)return <SignIn onSignedIn={openSession}/>;
 if(user&&route==='owner')return <><Header signOut={signOut}/>{user.manager?<Owner/>:<main className="account"><h1>Not found</h1></main>}</>;
 if(user&&route==='admin')return <><Header signOut={signOut}/>{user.capabilities.some(c=>c==='grants.admin'||c==='templates.publish')?<Admin capabilities={user.capabilities}/>:<main className="account"><h1>Not found</h1></main>}</>;
 if(user&&route==='records')return user.manager?<><Header signOut={signOut}/><Records signOut={signOut} call={call}/></>:<><Header signOut={signOut}/><main className="account"><h1>Manager access required.</h1><a href={start}>Return to orientation</a></main></>;
 if(user&&(route==='messages'||route==='thread'&&!user.capabilities.some(c=>c==='training.observe'||c==='training.lead')))return <><Header signOut={signOut}/><LearnerMessages thread={route==='thread'}/></>;
 if(user&&['dashboard','coverage','today','board','assignment','inbox','thread','channels','channel','handoffs'].includes(route))return <><Header signOut={signOut}/>{(route==='coverage'?user.capabilities.includes('training.lead'):user.capabilities.some(c=>c==='training.observe'||c==='training.lead'))?<Staff route={route} email={user.email} capabilities={user.capabilities}/>:<main className="account"><h1>Not found</h1><a href={start}>Return to orientation</a></main>}</>;
 const Player=data?.steps.some((step:any)=>step.kind==='film'||step.kind==='lesson')||data?.paused?VideoCourse:Course;
 return data?<><p className="messages-link"><a href={base+'/messages'}>Messages</a></p><Player {...data} email={user?.email} onLogout={signOut}/></>:<main className="account"><p>Opening orientation…</p></main>;
}
function Router(){
 const {key,route}=useRoute();
 return <Suspense fallback={<main className="account"><p>Opening orientation…</p></main>}><App key={key} route={route}/></Suspense>;
}
// Hide the outgoing DOM before any history snapshot; revalidate restored pages.
window.addEventListener('pagehide',()=>{document.getElementById('app')!.replaceChildren()});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
window.addEventListener('storage',event=>{if(event.key==='orientation-signout'){sessionStorage.removeItem('orientation-training-queue');document.getElementById('app')!.replaceChildren();location.replace(start)}});
createRoot(document.getElementById('app')!).render(<Router/>);
