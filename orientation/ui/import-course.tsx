import {useState} from 'react';
export default function ImportCourse({call}:{call:(op:string,input?:object)=>Promise<any>}){
  const [token,setToken]=useState(''),[files,setFiles]=useState<File[]>([]),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  async function upload(e:React.FormEvent){e.preventDefault();setBusy(true);try{
    for(let i=0;i<files.length;i++){const file=files[i];setMessage('Importing '+(i+1)+' of '+files.length);
      const bytes=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file)});
      await call('import',{token,name:file.name,bytes});}
    await call('import',{token,name:'finish',bytes:''});setToken('');setMessage('Course imported and ready.');
  }catch(e){setMessage((e as Error).message)}finally{setBusy(false)}}
  return <main className="account"><h1>Import orientation</h1><form className="fields" onSubmit={upload}><label>Release setup key<input required type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)}/></label><label>Course release files<input type="file" multiple required onChange={e=>setFiles(Array.from(e.target.files||[]))}/></label><button disabled={busy} className="primary">Import course</button></form><p role="status">{message}</p></main>;
}
