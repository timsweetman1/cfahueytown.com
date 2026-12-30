import {useState,useEffect,lazy,Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import {navigate,useRoute} from './router';
const SignIn=lazy(()=>import('./sign-in'));
const Signup=lazy(()=>import('./sign-in').then(module=>({default:module.Signup})));
const ForgotPassword=lazy(()=>import('./sign-in').then(module=>({default:module.ForgotPassword})));
const Course=lazy(()=>import('./course'));
const VideoCourse=lazy(()=>import('./video-course'));
const LearnerMessages=lazy(()=>import('./learner-messages'));
const Staff=lazy(()=>import('./staff'));
const Owner=lazy(()=>import('./owner'));
const Admin=lazy(()=>import('./admin'));
const Records=lazy(()=>import('./records'));
const ImportCourse=lazy(()=>import('./import-course'));
let loadLanding:(route:'start'|'course')=>Promise<any>;
let first:{path:string;promise:Promise<any>}|undefined;
const base='/orientation';
const start=base+'/start';
const endpoint=base+'/service/';
async function call(op:string,input?:object){
  const response=await fetch(endpoint+op,input===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  const result=await response.json().catch(()=>{throw Error('We couldn’t open orientation. Check your connection and try again.')});
  if(!response.ok)throw Error(result.error||'Please try again.');
  return result;
}
function Header({signOut,course,owner}:{signOut?:()=>void;course?:boolean;owner?:boolean}){
  return <header className={course?'course-header':undefined}>
    <div className="brand"><img src="/logo-transparent.png" alt="Chick-fil-A"/><span>Hueytown</span></div>
    {course?<nav className="headlinks" aria-label="Orientation account">
      {owner&&<><a href={base+'/preview'}>Preview team orientation</a><a href={base+'/records'}>Learner records</a></>}
      <a href={base+'/messages'}>Messages</a>
      <button className="text-button" aria-label="Not you? Switch account" onClick={signOut}>Switch account</button>
    </nav>:signOut&&<button className="text-button" onClick={signOut}>Sign out</button>}
  </header>;
}
function App({route}:{route:ReturnType<typeof useRoute>['route']}){
 const [user,setUser]=useState<{email:string;manager:boolean;capabilities:string[];canReviewSignups?:boolean}|null|undefined>(undefined),[data,setData]=useState<any>(null),[error,setError]=useState('');
 async function openSession(){
   const opening=first;
   first=undefined;
   const loadCourse=['start','activate','course'].includes(route);
   const session=opening&&opening.path===location.pathname.replace(/\/$/,'')
     ?await opening.promise:await (loadCourse?loadLanding(route==='course'?'course':'start'):call('state'));
   if(session.error)throw session.error;
   const sessionUser=session.user;
   const staff=sessionUser?.capabilities?.some((c:string)=>c==='training.observe'||c==='training.lead');
   if((sessionUser?.manager||staff)&&['start','activate'].includes(route)){
     const path=base+(sessionUser.manager?'/owner':sessionUser.capabilities.includes('training.lead')?'/coverage':'/today');
     // Carry this one response through the immediate replaceState only.
     // The actual destination API still reauthorizes its own request.
     first={path,promise:Promise.resolve(session)};
     navigate(path,true);return;
   }
   if(route==='preview'&&sessionUser?.manager){
     setUser(sessionUser);
     try{setData(await call('previewCourse'))}
     catch(e){setError((e as Error).message)}
     return;
   }
   if(sessionUser&&loadCourse){
     if(route!=='course'&&location.pathname+location.search+location.hash!==start){
       first={path:start,promise:Promise.resolve(session)};
       navigate(start,true);return;
     }
     setData(session.course??await call('course'));
   }
   setUser(sessionUser);
 }
 useEffect(()=>{if(route==='import'||route==='signup'||route==='forgot-password')return;
   const activation=route==='activate'&&(location.hash||sessionStorage.getItem('orientation-setup'));
   if(activation){setUser(null);return}
   openSession().catch(()=>setError('We couldn’t open orientation. Check your connection and try again.'));
 },[]);
 async function signOut(){
  window.dispatchEvent(new Event('orientation:clear-training'));
  sessionStorage.removeItem('orientation-training-queue');
  Object.keys(sessionStorage).filter(key=>key.startsWith('orientation-player-')).forEach(key=>sessionStorage.removeItem(key));
  setData(null);setUser(undefined);sessionStorage.removeItem('orientation-setup');sessionStorage.removeItem('orientation-open-course');
  const destination=route==='records'&&location.hash==='#requests'?base+'/records#requests':start;
  try{await call('logout',{});localStorage.setItem('orientation-signout',crypto.randomUUID());location.replace(destination)}
  catch(e){setError((e as Error).message)}
 }
 if(route==='import')return <><Header/><ImportCourse call={call}/></>;
 if(route==='signup')return <><Header/><Signup call={call}/></>;
 if(route==='forgot-password')return <><Header/><ForgotPassword call={call}/></>;
 if(error&&route==='preview')return <><Header signOut={user?signOut:undefined}/><main className="account">
   <h1>Team orientation preview</h1><p role="alert">{error}</p>
   <button onClick={()=>location.reload()}>Try again</button><p><a href={base+'/owner'}>Manager home</a></p>
 </main></>;
 if(error)return <><Header signOut={user?signOut:undefined}/><main className="account"><h1>Orientation</h1><p role="alert">{error}</p><button onClick={()=>location.reload()}>Try again</button>{user?.manager&&<p><a href={base+'/records'}>Learner records</a></p>}</main></>;
 if(user===null)return <><Header/><SignIn route={route} call={call} activate={()=>navigate(base+'/activate',true)} onSignedIn={openSession}/></>;
 if(user&&route==='preview'){
   if(!user.manager)return <><Header signOut={signOut}/><main className="account"><h1>Manager access required.</h1><a href={start}>Return to orientation</a></main></>;
   return <><Header signOut={signOut}/>{data?<VideoCourse {...data} email={user.email} preview/>:<main className="account"><p role="status">Opening team orientation…</p></main>}</>;
 }
 if(user&&route==='owner')return <><Header signOut={signOut}/>{user.manager?<Owner capabilities={user.capabilities} canReviewSignups={user.canReviewSignups}/>:<main className="account"><h1>Not found</h1></main>}</>;
 if(user&&route==='admin')return <><Header signOut={signOut}/>{user.capabilities.some(c=>c==='grants.admin'||c==='templates.publish')?<Admin capabilities={user.capabilities}/>:<main className="account"><h1>Not found</h1></main>}</>;
 if(user&&route==='records')return user.manager?<><Header signOut={signOut}/><Records signOut={signOut} call={call} canReviewSignups={user.canReviewSignups}/></>:<><Header signOut={signOut}/><main className="account"><h1>Manager access required.</h1><a href={start}>Return to orientation</a></main></>;
 if(user&&(route==='messages'||route==='thread'&&!user.capabilities.some(c=>c==='training.observe'||c==='training.lead')))return <><Header signOut={signOut}/><LearnerMessages thread={route==='thread'}/></>;
 if(user&&['dashboard','coverage','today','board','assignment','inbox','thread','channels','channel','handoffs'].includes(route))return <><Header signOut={signOut}/>{(route==='coverage'?user.capabilities.includes('training.lead'):user.capabilities.some(c=>c==='training.observe'||c==='training.lead'))?<Staff route={route} email={user.email} capabilities={user.capabilities}/>:<main className="account"><h1>Not found</h1><a href={start}>Return to orientation</a></main>}</>;
 const Player=data?.player??(data?.steps.some((step:any)=>step.kind==='film'||step.kind==='lesson'||step.kind==='card')||data?.paused?VideoCourse:Course);
 return data?<><Header signOut={signOut} course owner={data.owner}/><Player {...data} email={user?.email}/></>:<main className="account"><p>Opening orientation…</p></main>;
}
function Router(){
 const {key,route}=useRoute();
 return <Suspense fallback={<main className="account"><p>Opening orientation…</p></main>}><App key={key} route={route}/></Suspense>;
}
export function mount(opening:typeof first,open:typeof loadLanding){
 first=opening;loadLanding=open;
 createRoot(document.getElementById('app')!).render(<Router/>);
}
