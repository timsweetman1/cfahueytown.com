import {useState} from 'react';
import {api} from './api';
import {Unread,usePoll} from './comms-common';
export default function Channels(){
 const [rows,setRows]=useState<any[]>(),[error,setError]=useState('');
 async function refresh(){try{const [data,today]=await Promise.all([api('channels'),api('today')]);
 setRows(data.channels.map((c:any)=>({...c,title:c.kind==='shift'?'Shift channel':([...today.training,...today.leading].find(a=>a.station.id===c.station)?.station.title||'Station channel')})))}catch(e){setError((e as Error).message)}}
 usePoll(refresh);
 return <><h1>Channels</h1>{error&&<p role="alert">{error}</p>}<ul className="comms-list">{rows?.map(c=><li key={c.id}><a href={'/orientation/channel?id='+c.id}><strong>{c.title}</strong><Unread count={c.unread}/><p>{c.preview||'No messages yet'}</p></a></li>)}</ul></>;
}
