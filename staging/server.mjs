// The staging server. It runs the real api/orientation.js handler, serves the
// built public/ directory with vercel.json's redirects, rewrites and headers, and
// adds three staging-only pieces: a landing page with role sign-in, the local
// object store, and a mail worker that delivers invitations to the sink.
//
//   npm run staging:start     (after staging:up, db:migrate and db:seed; see docs/staging.md)
import {landingHeaders,reviewGate,requireReviewPasscode} from './review-gate.mjs';
export {requireReviewPasscode} from './review-gate.mjs';
import {createReadStream} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import http from 'node:http';
import {extname,join,normalize,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {handle} from '../api/orientation.js';
import {digest} from '../orientation/server/values.js';
import {roleLogins,stagingMarked,stagingRequested} from '../orientation/server/staging.js';
import {deliverPending} from './mail-sink.mjs';
import {checkout,requireOutsideCheckout} from './paths.mjs';
import {compileConfig,headersFor,redirectFor,rewriteFor} from './routes.mjs';

const vercel=JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'));
const routes=compileConfig(vercel);
const maxBody=4.5*1024*1024;
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon',
  '.webmanifest':'application/manifest+json','.txt':'text/plain; charset=utf-8','.xml':'application/xml','.json':'application/json'};

const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
// Pure. The page a reviewer sees at the staging URL. Everything on it is synthetic.
export function landingPage(roles){
  const list=roles.length
    ?roles.map(r=>`<li><button type="button" data-email="${escape(r.email)}"><b>${escape(r.label)}</b><span>${escape(r.name||r.email)}</span>${r.summary?`<small>${escape(r.summary)}</small>`:''}</button></li>`).join('')
    :'<li class="empty">No staging roles yet. Run <code>npm run db:seed</code>.</li>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>Staging · Hueytown orientation</title>
<link rel="stylesheet" href="/staging/landing.css"></head><body>
<header><img src="/logo-transparent.png" alt="Chick-fil-A"><span>Hueytown</span><em>Staging</em></header>
<main><p class="eyebrow">Synthetic practice only</p><h1>Orientation staging</h1>
<p>Every person, course and message here is made up. Nothing is emailed, and nothing reaches the restaurant's real records.</p>
<h2>Sign in as</h2><ul class="roles">${list}</ul><p role="status" id="status"></p>
<p class="note">Already signed in? <a href="/orientation/start">Open orientation</a>.</p></main>
<script type="module" src="/staging/landing.js"></script></body></html>`;
}
const landingScript=`const status=document.getElementById('status');
for(const button of document.querySelectorAll('button[data-email]'))button.addEventListener('click',async()=>{
  status.textContent='Signing in…';
  const response=await fetch('/orientation/service/stagingLogin',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:button.dataset.email})});
  if(response.ok){location.assign('/orientation/start');return}
  status.textContent=(await response.json().catch(()=>({}))).error||'Sign-in failed.';
});`;
// The site's own tokens: red, dark red for small text on cream, charcoal, cream.
const landingStyle=`*{box-sizing:border-box}body{margin:0;background:#FAF9F7;color:#2D2926;font:17px/1.5 system-ui,sans-serif}
header{display:flex;align-items:center;gap:14px;padding:12px max(5vw,20px);background:#fff;border-bottom:1px solid #e6e1d9}
header img{height:42px}header span{font:700 21px Georgia,serif}header em{margin-left:auto;font-style:normal;font-size:13px;font-weight:600;
letter-spacing:.08em;text-transform:uppercase;color:#fff;background:#C01230;padding:4px 12px;border-radius:100px}
main{width:min(92%,560px);margin:40px auto 60px}.eyebrow{font-size:12px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#C01230;margin:0}
h1{font:700 clamp(32px,6vw,46px)/1.1 Georgia,serif;margin:6px 0 14px}h2{font:700 22px Georgia,serif;margin:30px 0 12px}
.roles{list-style:none;padding:0;margin:0;display:grid;gap:10px}.roles button{width:100%;text-align:left;display:grid;gap:2px;cursor:pointer;
font:inherit;color:inherit;background:#fff;border:1px solid #e6e1d9;border-radius:12px;padding:14px 18px}
.roles button:hover{border-color:#C01230}.roles small{color:#3D3935;font-size:14px}.roles span{font-size:15px}
:focus-visible{outline:3px solid #2D2926;outline-offset:2px}.note{font-size:15px;color:#3D3935}a{color:#C01230}
form{display:grid;gap:12px}input,form button{font:inherit;padding:12px;border:1px solid #e6e1d9;border-radius:8px}form button{background:#C01230;color:#fff;cursor:pointer}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`;
const stagingAssets={'/staging/landing.js':[landingScript,types['.js']],'/staging/landing.css':[landingStyle,types['.css']]};

// Inside public/ only, no dotfiles, and a directory means its index.html.
async function staticFile(publicDir,pathname){
  let decoded;
  try{decoded=decodeURIComponent(pathname)}catch{return null}
  if(decoded.split('/').some(part=>part.startsWith('.')))return null;
  let path=normalize(join(publicDir,decoded));
  if(path!==publicDir&&!path.startsWith(publicDir+sep))return null;
  try{
    let info=await stat(path);
    if(info.isDirectory()){path=join(path,'index.html');info=await stat(path)}
    return info.isFile()?{path,size:info.size}:null;
  }catch(error){if(['ENOENT','ENOTDIR'].includes(error.code))return null;throw error}
}

function readBody(req){
  return new Promise((resolve,reject)=>{
    const chunks=[];let size=0;
    req.on('data',chunk=>{
      size+=chunk.length;
      if(size>maxBody){reject(Object.assign(new Error('Request too large.'),{status:413}));req.destroy();return}
      chunks.push(chunk);
    });
    req.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error',reject);
  });
}

// The handler checks POSTs against 'https://'+Host, as Vercel serves them. Here
// the page may be served as plain http on localhost, or through a hosting proxy
// that rewrites Host to its own internal address. A browser's Origin that names
// this server's own address, or the one public origin it was started with
// (ORIENTATION_STAGING_PUBLIC_ORIGIN), is passed on in the form the handler
// expects. Any other Origin is passed on unchanged, and the handler refuses it.
export function handlerHeaders(headers,{encrypted=false,publicOrigin=null}={}){
  if(publicOrigin&&headers.origin===publicOrigin){
    const host=new URL(publicOrigin).host;
    return {...headers,host,origin:'https://'+host};
  }
  const host=String(headers['x-forwarded-host']||headers.host||'').split(',')[0].trim();
  const proto=String(headers['x-forwarded-proto']||(encrypted?'https':'http')).split(',')[0].trim();
  const out={...headers,host};
  if(headers.origin&&headers.origin===`${proto}://${host}`)out.origin='https://'+host;
  return out;
}
// Pure: an https origin with no path, or null when unset. Anything else is refused.
export function parsePublicOrigin(value){
  if(!value)return null;
  let url;
  try{url=new URL(value)}catch{url=null}
  if(!url||url.protocol!=='https:'||url.origin!==value)
    throw Object.assign(new Error('ORIENTATION_STAGING_PUBLIC_ORIGIN must be an https origin such as https://review.example.invalid, with no path.'),{code:'ORIENTATION_ENVIRONMENT'});
  return url.origin;
}

// Vercel's response helpers, on a plain Node response.
function vercelResponse(res){
  res.status=code=>{res.statusCode=code;return res};
  res.json=data=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data));return res};
  return res;
}

export function createStagingServer({getDb,publicDir=join(checkout,'public'),store=null,workerKey=null,publicOrigin=null,
  reviewPasscode=null,mailIntervalMs=3000,log=(...args)=>console.error(...args)}){
  const root=normalize(publicDir);
  const gate=reviewPasscode===null?null:reviewGate({reviewPasscode,publicOrigin,landingStyle,log});
  async function api(req,res,url,query){
    const body=['POST','PUT','PATCH'].includes(req.method)?await readBody(req):undefined;
    await handle({method:req.method,query,headers:handlerHeaders(req.headers,{encrypted:!!req.socket.encrypted,publicOrigin}),body,socket:req.socket},
      vercelResponse(res),getDb,async()=>store);
  }
  async function route(req,res){
    const url=new URL(req.url,'http://staging.invalid');
    const pathname=url.pathname;
    if(gate&&await gate(req,res,pathname))return;
    for(const [key,value] of headersFor(routes,pathname))res.setHeader(key,value);
    if(store&&await store.serve(req,res,url))return;
    if(pathname==='/'||pathname==='/index.html'||pathname==='/staging'||pathname==='/staging/'){
      landingHeaders(res);
      res.end(req.method==='HEAD'?undefined:landingPage(await roleLogins(await getDb()).catch(error=>{
        // Before db:seed there is no role list yet; anything else is a real failure.
        if(error.code==='42P01')return [];throw error;
      })));
      return;
    }
    if(stagingAssets[pathname]){
      const [text,type]=stagingAssets[pathname];
      res.setHeader('Content-Type',type);res.setHeader('Cache-Control','no-cache');
      res.end(req.method==='HEAD'?undefined:text);return;
    }
    const redirect=redirectFor(routes,pathname);
    if(redirect){res.statusCode=redirect.status;res.setHeader('Location',redirect.location);res.end();return}
    if(pathname==='/api/orientation')return api(req,res,url,Object.fromEntries(url.searchParams));
    const file=await staticFile(root,pathname);
    if(file&&(req.method==='GET'||req.method==='HEAD')){
      res.setHeader('Content-Type',types[extname(file.path).toLowerCase()]||'application/octet-stream');
      res.setHeader('Content-Length',file.size);
      if(req.method==='HEAD'){res.end();return}
      await new Promise((done,fail)=>{const s=createReadStream(file.path);s.on('error',fail);res.on('close',done);s.pipe(res)});
      return;
    }
    const rewrite=rewriteFor(routes,pathname);
    if(rewrite?.pathname==='/api/orientation')return api(req,res,url,{...Object.fromEntries(url.searchParams),...rewrite.query});
    if(rewrite){
      const target=await staticFile(root,rewrite.pathname);
      if(target){
        res.setHeader('Content-Type',types[extname(target.path).toLowerCase()]||'application/octet-stream');
        if(req.method==='HEAD'){res.end();return}
        res.end(await readFile(target.path));return;
      }
    }
    res.statusCode=404;res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('Not found.');
  }
  const server=http.createServer((req,res)=>{
    route(req,res).catch(error=>{
      // Codes only, never messages: a message could carry a URL or an address.
      log('Staging request failed',error.code||error.name);
      if(!res.headersSent){res.statusCode=error.status||500;res.setHeader('Content-Type','text/plain; charset=utf-8')}
      res.end(error.status?error.message:'Staging error.');
    });
  });
  let running=false;
  async function deliverMail(){
    if(!workerKey||running)return 0;
    running=true;
    try{return await deliverPending(await getDb(),{workerKey})}finally{running=false}
  }
  const timer=workerKey&&mailIntervalMs?setInterval(()=>deliverMail().catch(error=>log('Staging mail worker failed',error.code||error.name)),mailIntervalMs):null;
  timer?.unref();
  server.on('close',()=>clearInterval(timer));
  return {server,deliverMail};
}

// Refuses to start anywhere that is not staging, before touching any database.
export function requireStagingEnvironment(env=process.env){
  const refuse=message=>{throw Object.assign(new Error(message),{code:'ORIENTATION_ENVIRONMENT'})};
  if(!stagingRequested(env))refuse('The staging server runs only with ORIENTATION_STAGING=1, outside production.');
  const inherited=['DATABASE_URL','POSTGRES_URL'].filter(name=>env[name]);
  if(inherited.length)refuse(`Unset ${inherited.join(' and ')} first. Staging runs only beside its own ORIENTATION_DATABASE_URL.`);
  if(!env.ORIENTATION_DATABASE_URL)refuse('Set ORIENTATION_DATABASE_URL to the staging database (see docs/staging.md).');
  const key=env.ORIENTATION_STAGING_WORKER_KEY;
  if(!key)return null;
  if(!/^[a-f0-9-]{72}$/.test(key)||digest(key)!==env.ORIENTATION_WORKER_FINGERPRINT)
    refuse('ORIENTATION_STAGING_WORKER_KEY must match ORIENTATION_WORKER_FINGERPRINT. Rerun npm run staging:up.');
  return key;
}

async function serve(){
  const {blockOutbound}=await import('./network-guard.mjs');
  const {localObjectStore}=await import('../orientation/server/object-store.js');
  const {database}=await import('../orientation/server/store.js');
  const reviewPasscode=requireReviewPasscode(process.env);
  const workerKey=requireStagingEnvironment();
  const publicOrigin=parsePublicOrigin(process.env.ORIENTATION_STAGING_PUBLIC_ORIGIN);
  const guard=blockOutbound();
  const db=await database();
  if(!await stagingMarked(db))throw Object.assign(new Error('This database is not marked staging. Run npm run staging:up.'),{code:'ORIENTATION_ENVIRONMENT'});
  const objects=process.env.ORIENTATION_STAGING_OBJECTS;
  const store=objects?localObjectStore({root:requireOutsideCheckout(objects,'ORIENTATION_STAGING_OBJECTS'),
    signingKey:process.env.ORIENTATION_STAGING_SIGNING_KEY}):null;
  const port=Number(process.env.PORT||8787),host=process.env.HOST||'127.0.0.1';
  const {server}=createStagingServer({getDb:database,store,workerKey,publicOrigin,reviewPasscode});
  server.listen(port,host,()=>console.log(`Staging is listening on http://${host==='0.0.0.0'?'localhost':host}:${port}/`));
  setInterval(()=>{if(guard.attempts.length)console.error(`Blocked ${guard.attempts.length} outbound connection attempt(s).`)},60000).unref();
}

export function main(){
  return serve().catch(error=>{
    console.error(error.code==='ORIENTATION_ENVIRONMENT'||error.code==='ORIENTATION_SCHEMA'?error.message:`Staging failed to start: ${error.code||error.name}`);
    process.exit(1);
  });
}
if(import.meta.url===pathToFileURL(process.argv[1]).href)main();
