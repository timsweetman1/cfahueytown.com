import {useEffect,useState} from 'react';

type InstallEvent=Event & {prompt:()=>Promise<void>};
const key='orientation-home-screen-seen';
const standalone=matchMedia('(display-mode: standalone)');
const ios=navigator as Navigator & {standalone?:boolean};
let seen=false;
try{seen=!!localStorage.getItem(key)}catch{/* Storage may be disabled. */}

// Chrome can offer installation before the session and course have loaded.
let offer:InstallEvent|undefined;
window.addEventListener('beforeinstallprompt',event=>{
 if(seen||standalone.matches||ios.standalone)return;
 event.preventDefault();
 offer=event as InstallEvent;
});

export default function HomeScreenHint(){
 const [visible,show]=useState(!seen);
 const [install,setInstall]=useState(offer);
 const share=ios.standalone===false||/iPhone|iPad|iPod/.test(navigator.userAgent);
 const eligible=visible&&!standalone.matches&&!ios.standalone&&(install||share);
 useEffect(()=>{
  const update=()=>setInstall(offer);
  const hide=()=>show(false);
  window.addEventListener('beforeinstallprompt',update);
  update();
  window.addEventListener('appinstalled',hide);
  standalone.addEventListener('change',hide);
  return ()=>{
   window.removeEventListener('beforeinstallprompt',update);
   window.removeEventListener('appinstalled',hide);
   standalone.removeEventListener('change',hide);
  };
 },[]);
 useEffect(()=>{
  if(!eligible)return;
  seen=true;
  try{localStorage.setItem(key,'1')}catch{/* Remember for this page only. */}
 },[eligible]);
 if(!eligible)return null;
 return <section className="notice" aria-label="Add to Home Screen">
  <strong>Add to Home Screen</strong>
  <p>{install?'Open orientation directly from your home screen.':'Tap Share, then Add to Home Screen, then Add.'}</p>
  <div className="controls">
   {install&&<button className="primary" onClick={()=>{show(false);void install.prompt()}}>Install</button>}
   <button onClick={()=>show(false)}>Dismiss</button>
  </div>
 </section>;
}
