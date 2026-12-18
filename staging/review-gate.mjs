import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';

const cookieName='staging_review';
const lifetime=12*60*60;
const windowMs=10*60*1000;
// Shared by every staging server in this process; the proxy hides client IPs.
let failures=0,windowStart=0;
const hash=value=>createHash('sha256').update(value).digest();
const same=(a,b)=>timingSafeEqual(hash(a),hash(b));
const signature=(expiry,key)=>createHmac('sha256',key).update(expiry).digest('hex');

export function requireReviewPasscode(env={}){
  const host=env.HOST||'127.0.0.1';
  const loopback=host==='localhost'||host==='::1'||(isIP(host)===4&&host.startsWith('127.'));
  const passcode=env.ORIENTATION_STAGING_REVIEW_PASSCODE||null;
  if((env.ORIENTATION_STAGING_PUBLIC_ORIGIN||!loopback)&&(!passcode||passcode.length<12))
    throw Object.assign(new Error('Exposed staging requires a reviewer passcode of at least 12 characters. Rerun npm run staging:up.'),{code:'ORIENTATION_ENVIRONMENT'});
  return passcode;
}

export function landingHeaders(res){
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Robots-Tag','noindex, nofollow');
  // same-origin, not no-referrer: under no-referrer browsers send Origin: null with the passcode form and stagingLogin.
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors *; form-action 'self'; base-uri 'none'");
}
function unlockPage(failed=false){
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="same-origin"><title>Unlock staging · Hueytown</title>
<link rel="stylesheet" href="/staging/landing.css"></head><body><header><span>Hueytown</span><em>Staging</em></header>
<main><p class="eyebrow">Reviewer access</p><h1>Orientation staging</h1><form method="post" action="/staging/unlock">
<label for="passcode">Reviewer passcode</label><input id="passcode" name="passcode" type="password" autocomplete="current-password" required>
<button type="submit">Unlock staging</button></form>${failed?"<p role=\"alert\">That passcode didn't work.</p>":''}</main></body></html>`;
}
function unlockedPage(){
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="same-origin"><meta http-equiv="refresh" content="0;url=/">
<title>Staging unlocked · Hueytown</title><link rel="stylesheet" href="/staging/landing.css"></head><body><header><span>Hueytown</span><em>Staging</em></header>
<main><p class="eyebrow">Reviewer access</p><h1>Staging unlocked</h1><p><a href="/">Continue to staging</a></p></main></body></html>`;
}
function page(req,res,failed=false){
  // 200, not 401: the hosting proxy swaps error pages for its own when a browser asks for HTML.
  landingHeaders(res);res.statusCode=200;res.end(req.method==='HEAD'?undefined:unlockPage(failed));
}
function plain(req,res,status,message){
  landingHeaders(res);res.setHeader('Content-Type','text/plain; charset=utf-8');
  res.statusCode=status;res.end(req.method==='HEAD'?undefined:message);
}
function formBody(req){
  return new Promise((resolve,reject)=>{
    let size=0;const chunks=[];
    req.on('data',chunk=>{
      size+=chunk.length;
      if(size>1024){resolve(null);return}
      chunks.push(chunk);
    });
    req.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error',reject);
  });
}
function validCookie(req,key){
  const value=String(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  if(!value)return false;
  const match=/^(\d{10})\.([a-f0-9]{64})$/.exec(value);
  if(!match)return false;
  const [,expiry,mac]=match;
  const now=Math.floor(Date.now()/1000);
  return Number(expiry)>now&&Number(expiry)<=now+lifetime&&same(mac,signature(expiry,key));
}
export function reviewGate({reviewPasscode,publicOrigin,landingStyle,log}){
  return async(req,res,pathname)=>{
    if(req.method==='POST'&&pathname==='/staging/unlock'){
      const origin=req.headers.origin;
      const localOrigin=`${req.socket.encrypted?'https':'http'}://${req.headers.host}`;
      if(origin&&origin!==localOrigin&&origin!==publicOrigin){plain(req,res,403,'Origin refused.');return true}
      const now=Date.now();
      if(now-windowStart>=windowMs){windowStart=0;failures=0}
      if(failures>=10){plain(req,res,429,'Try again later.');return true}
      if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']||'')){
        plain(req,res,415,'Form encoding required.');return true;
      }
      // Consume at most 1 KiB; reject before parsing or comparing oversized input.
      if(Number(req.headers['content-length'])>1024){plain(req,res,413,'Request too large.');return true}
      const body=await formBody(req);
      if(body===null){plain(req,res,413,'Request too large.');return true}
      // Recheck after reading: concurrent requests cannot bypass the shared lockout.
      if(failures>=10){plain(req,res,429,'Try again later.');return true}
      if(!same(new URLSearchParams(body).get('passcode')||'',reviewPasscode)){
        if(!failures)windowStart=Date.now();
        failures++;
        if(failures===10)log('Staging unlock locked');
        page(req,res,true);return true;
      }
      const expiry=String(Math.floor(Date.now()/1000)+lifetime);
      landingHeaders(res);
      res.setHeader('Set-Cookie',`${cookieName}=${expiry}.${signature(expiry,reviewPasscode)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${lifetime}${publicOrigin?'; Secure':''}`);
      // 200, not a redirect: the hosting proxy follows redirects itself and drops their Set-Cookie.
      res.statusCode=200;res.end(req.method==='HEAD'?undefined:unlockedPage());return true;
    }
    if(validCookie(req,reviewPasscode))return false;
    if(['GET','HEAD'].includes(req.method)&&pathname==='/staging/landing.css'){
      landingHeaders(res);res.setHeader('Content-Type','text/css; charset=utf-8');
      res.end(req.method==='HEAD'?undefined:landingStyle);return true;
    }
    const dataPath=pathname==='/api/orientation'||pathname.startsWith('/orientation/service/')||
      pathname.startsWith('/staging/objects/')||(/\.[^/]+$/.test(pathname)&&!pathname.endsWith('.html'));
    const navigation=!dataPath&&(['/','/index.html','/staging','/staging/'].includes(pathname)||
      req.headers['sec-fetch-mode']==='navigate'||String(req.headers.accept||'').includes('text/html'));
    if(['GET','HEAD'].includes(req.method)&&navigation)page(req,res);
    else plain(req,res,401,'Reviewer passcode required.');
    return true;
  };
}
