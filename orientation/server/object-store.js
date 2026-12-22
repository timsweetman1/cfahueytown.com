import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,rename,stat,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';

// Private media is never served from public/. A store keeps the bytes and, once
// the caller has checked access, hands out a link to one object that expires.
// This is the local stand-in staging uses. Production gets an adapter with the
// same put and signedUrl over a private Vercel Blob store, once Tim creates one.
export const defaultTtl=300;
const maxTtl=3600;
const types={mp4:'video/mp4',vtt:'text/vtt; charset=utf-8',mp3:'audio/mpeg',webp:'image/webp',png:'image/png',jpg:'image/jpeg',json:'application/json'};
const keyPattern=new RegExp(`^[a-z0-9][a-z0-9_-]*(?:/[a-z0-9][a-z0-9_-]*)*\\.(?:${Object.keys(types).join('|')})$`);

function storeError(status,message){const error=new Error(message);error.status=status;return error}
export const validKey=key=>typeof key==='string'&&key.length<=200&&keyPattern.test(key);
export const typeOf=key=>types[key.slice(key.lastIndexOf('.')+1)];

// Pure: one `Range` header against a size. null means no range was asked for;
// 'unsatisfiable' gets a 416. Only single ranges, as the media op accepts today.
export function byteRange(header,size){
  if(!header)return null;
  const match=/^bytes=(\d*)-(\d*)$/.exec(header);
  if(!match||(!match[1]&&!match[2]))return 'unsatisfiable';
  const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
  const end=match[1]&&match[2]?Math.min(Number(match[2]),size-1):size-1;
  return start>end||start>=size?'unsatisfiable':{start,end};
}

export function localObjectStore({root,signingKey,basePath='/staging/objects',now=()=>Date.now()}){
  if(!root)throw new Error('The object store needs a root directory.');
  if(typeof signingKey!=='string'||Buffer.byteLength(signingKey)<32)throw new Error('The object store needs a signing key of at least 32 bytes.');
  const base=resolve(root);
  const pathOf=key=>{
    if(!validKey(key))throw storeError(400,'Invalid object key.');
    return join(base,...key.split('/'));
  };
  const sign=(key,expires)=>createHmac('sha256',signingKey).update(`GET\n${key}\n${expires}`).digest();
  // The same answer for a bad signature, an expired link and a missing object's
  // key shape, so a link reveals nothing about why it stopped working.
  function verify(key,expires,signature){
    if(!validKey(key)||!/^\d{1,12}$/.test(expires||'')||typeof signature!=='string')return false;
    if(Number(expires)*1000<=now())return false;
    const given=Buffer.from(signature,'base64url'),expected=sign(key,expires);
    return given.length===expected.length&&timingSafeEqual(given,expected);
  }
  return {
    basePath,
    async put(key,bytes){
      const path=pathOf(key);
      await mkdir(dirname(path),{recursive:true});
      // Written beside the target and renamed, so a reader never sees half a file.
      const partial=path+'.'+randomBytes(6).toString('hex')+'.part';
      await writeFile(partial,bytes);
      await rename(partial,path);
      return {key,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
    },
    async has(key){
      try{return (await stat(pathOf(key))).isFile()}catch(error){if(error.code==='ENOENT')return false;throw error}
    },
    signedUrl(key,ttl=defaultTtl){
      pathOf(key);
      if(!Number.isInteger(ttl)||ttl<1||ttl>maxTtl)throw storeError(400,'Choose a link lifetime of 1 to 3600 seconds.');
      const expires=String(Math.floor(now()/1000)+ttl);
      return `${basePath}/${key}?expires=${expires}&signature=${sign(key,expires).toString('base64url')}`;
    },
    verify,
    // Serves GET and HEAD for a path under basePath. Returns false for any other path.
    async serve(req,res,url){
      if(!url.pathname.startsWith(basePath+'/'))return false;
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');
      if(req.method!=='GET'&&req.method!=='HEAD'){res.statusCode=405;res.end();return true}
      const key=url.pathname.slice(basePath.length+1);
      if(!verify(key,url.searchParams.get('expires'),url.searchParams.get('signature'))){
        res.statusCode=403;res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('This link has expired. Reopen the lesson.');return true;
      }
      let size;
      try{size=(await stat(pathOf(key))).size}catch(error){
        if(error.code!=='ENOENT')throw error;
        res.statusCode=404;res.end();return true;
      }
      res.setHeader('Content-Type',typeOf(key));
      res.setHeader('Accept-Ranges','bytes');
      const range=byteRange(req.headers.range,size);
      if(range==='unsatisfiable'){res.statusCode=416;res.setHeader('Content-Range','bytes */'+size);res.end();return true}
      const {start,end}=range||{start:0,end:size-1};
      if(range){res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`)}
      res.setHeader('Content-Length',size?end-start+1:0);
      if(req.method==='HEAD'||!size){res.end();return true}
      await new Promise((done,fail)=>{
        const stream=createReadStream(pathOf(key),{start,end});
        stream.on('error',fail);res.on('close',done);
        stream.pipe(res);
      });
      return true;
    },
  };
}
