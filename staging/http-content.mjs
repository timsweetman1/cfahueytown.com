// Public files can be revalidated. API bodies and the signed object store
// stay private and never participate in validators or the static gzip cache.
import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {gzip} from 'node:zlib';

const compress=promisify(gzip);
function acceptsGzip(req,res){
  const vary=res.getHeader('Vary');
  res.setHeader('Vary',vary?vary+', Accept-Encoding':'Accept-Encoding');
  const encodings=String(req.headers['accept-encoding']||'').toLowerCase().split(',').map(item=>item.trim().split(/\s*;\s*/));
  const entry=encodings.find(([name])=>name==='gzip')||encodings.find(([name])=>name==='*');
  if(!entry)return false;
  const q=entry.find(v=>v.startsWith('q='));
  return !q||Number(q.slice(2))>0;
}

async function finish(req,res,bytes){
  res.setHeader('Content-Length',bytes.length);
  res.end(req.method==='HEAD'?undefined:bytes);
}

export async function sendText(req,res,text){
  const bytes=Buffer.from(text);
  if(acceptsGzip(req,res)&&bytes.length>=256){
    res.setHeader('Content-Encoding','gzip');
    return finish(req,res,await compress(bytes));
  }
  return finish(req,res,bytes);
}

function unchanged(req,res,file){
  if(!['GET','HEAD'].includes(req.method)||String(res.getHeader('Cache-Control')).includes('no-store'))return false;
  const tag=`"${file.ino}-${file.size}-${file.mtimeMs}"`;
  res.setHeader('ETag','W/'+tag);
  res.setHeader('Last-Modified',new Date(file.mtimeMs).toUTCString());
  const match=req.headers['if-none-match'];
  if(match!==undefined)return match.split(',').some(value=>['*',tag].includes(value.trim().replace(/^W\//,'')));
  return Math.floor(file.mtimeMs/1000)*1000<=Date.parse(req.headers['if-modified-since']);
}

export function staticResponder(){
  const compressed=new Map();
  return async function sendFile(req,res,file,type){
    res.setHeader('Content-Type',type);
    const encode=/^(text\/|application\/(json|manifest\+json|xml)|image\/svg\+xml)/.test(type)
      &&acceptsGzip(req,res)&&file.size>=256;
    if(unchanged(req,res,file)){res.statusCode=304;res.end();return}
    if(encode){
      res.setHeader('Content-Encoding','gzip');
      const tag=res.getHeader('ETag');
      const reuse=tag&&String(res.getHeader('Cache-Control')).includes('immutable');
      let bytes=reuse&&compressed.get(tag);
      if(!bytes){
        bytes=await compress(await readFile(file.path));
        if(reuse){
          if(compressed.size>=64)compressed.delete(compressed.keys().next().value);
          compressed.set(tag,bytes);
        }
      }
      return finish(req,res,bytes);
    }
    res.setHeader('Content-Length',file.size);
    if(req.method==='HEAD'){res.end();return}
    await new Promise((done,fail)=>{
      const stream=createReadStream(file.path);
      stream.on('error',fail);res.on('close',()=>{stream.destroy();done()});stream.pipe(res);
    });
  };
}
