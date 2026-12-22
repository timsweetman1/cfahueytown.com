// Private-content scan. Fails when git-tracked files (and any build directory
// passed as an argument) contain media, private markers, credentials or
// addresses outside the reserved example domains.
//
//   node scripts/privacy-scan.mjs            tracked files only
//   node scripts/privacy-scan.mjs public     tracked files plus the build output
//
// Private markers come from a deny-list that never enters the repo, read from
// the first of: PRIVACY_DENYLIST (contents, for a CI secret), PRIVACY_DENYLIST_FILE
// (a path), or the untracked local file .privacy-denylist. One entry per line:
//   plain text      case-insensitive substring
//   re:<pattern>    case-insensitive regular expression
//   sha256:<hex>    whole-file hash, for known private media or documents
// Findings name the file, line and entry number. They never print matched text.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {join,relative} from 'node:path';

const root=new URL('..',import.meta.url).pathname;
const localDenylist='.privacy-denylist';
const mediaExtension=/\.(mp4|m4v|mov|m4a|mp3|aac|wav|webm|ogg|oga|flac|vtt|srt)$/i;
// Course photos live only in the private source. The site's own logos and app
// icons sit under assets/ and the repo root; an image anywhere in the app,
// staging, scripts, docs or the app's build output is a finding.
const imageExtension=/\.(png|jpe?g|webp|gif|avif|heic|heif|bmp|tiff?)$/i;
const courseArea=/^(orientation|staging|scripts|docs|api|public\/orientation-ui)\//;
// Reserved for documentation by RFC 2606 / RFC 6761.
const reservedDomain=/(^|\.)example\.(invalid|com)$/i;
const address=/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.+[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const credentials=[
  ['private key',/-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token',/\bgh[pousr]_[A-Za-z0-9]{36,}/],
  ['database URL with a password',/\bpostgres(?:ql)?:\/\/[^\s:/@]+:[^\s@/]+@/i],
];
// Addresses allowed in specific files, stored as SHA-256 of the lower-cased
// address so the allow-list never repeats them.
const allowList=JSON.parse(readFileSync(new URL('./privacy-allow.json',import.meta.url),'utf8'));
const sha256=value=>createHash('sha256').update(value).digest('hex');

export function mediaSignature(bytes){
  const ascii=(start,end)=>bytes.subarray(start,end).toString('latin1');
  if(ascii(4,8)==='ftyp')return 'MP4/MOV/M4A container';
  if(ascii(0,4)==='RIFF'&&ascii(8,12)==='WAVE')return 'WAV audio';
  if(bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])))return 'WebM/Matroska container';
  if(ascii(0,3)==='ID3'||(bytes[0]===0xff&&(bytes[1]&0xe0)===0xe0&&bytes.length>2&&bytes[2]!==0xff))return 'MPEG audio';
  if(ascii(0,4)==='OggS')return 'Ogg container';
  if(ascii(0,6)==='WEBVTT')return 'WebVTT captions';
  return null;
}

// Image bytes, whatever the file is called.
export function imageSignature(bytes){
  const ascii=(start,end)=>bytes.subarray(start,end).toString('latin1');
  if(bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])))return 'PNG image';
  if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return 'JPEG image';
  if(ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP')return 'WebP image';
  if(ascii(0,6)==='GIF87a'||ascii(0,6)==='GIF89a')return 'GIF image';
  if(ascii(4,8)==='ftyp'&&/^(avif|heic|heix|mif1)$/.test(ascii(8,12)))return 'AVIF/HEIC image';
  return null;
}

export function parseDenylist(text){
  return text.split(/\r?\n/).map((line,i)=>({line:line.trim(),entry:i+1}))
    .filter(({line})=>line&&!line.startsWith('#'))
    .map(({line,entry})=>{
      if(line.startsWith('sha256:'))return {entry,hash:line.slice(7).trim().toLowerCase()};
      if(line.startsWith('re:'))return {entry,pattern:new RegExp(line.slice(3),'i')};
      const literal=line.toLowerCase();
      return {entry,test:value=>value.toLowerCase().includes(literal)};
    })
    .map(rule=>rule.pattern?{...rule,test:value=>rule.pattern.test(value)}:rule);
}

function loadDenylist(env){
  if(env.PRIVACY_DENYLIST)return {source:'PRIVACY_DENYLIST',rules:parseDenylist(env.PRIVACY_DENYLIST)};
  const path=env.PRIVACY_DENYLIST_FILE||(existsSync(join(root,localDenylist))?join(root,localDenylist):'');
  if(path)return {source:env.PRIVACY_DENYLIST_FILE?'PRIVACY_DENYLIST_FILE':localDenylist,rules:parseDenylist(readFileSync(path,'utf8'))};
  return {source:null,rules:[]};
}

const redact=value=>value.replace(/^(.).*@(.).*$/,'$1…@$2…');
function walk(dir){
  return readdirSync(dir,{withFileTypes:true}).flatMap(item=>{
    const path=join(dir,item.name);
    return item.isDirectory()?walk(path):item.isFile()?[path]:[];
  });
}

export function scanFile(name,bytes,rules){
  const findings=[];
  if(mediaExtension.test(name))findings.push(`${name}: media file extension`);
  if(courseArea.test(name)){
    const image=imageExtension.test(name)?'image file extension':imageSignature(bytes)&&`${imageSignature(bytes)} content`;
    if(image)findings.push(`${name}: ${image} in app code, which takes course photos only from the private source`);
  }
  const media=mediaSignature(bytes);
  if(media)findings.push(`${name}: ${media} content`);
  const hash=sha256(bytes);
  for(const rule of rules)if(rule.hash===hash)findings.push(`${name}: matches deny-list entry ${rule.entry} (file hash)`);
  if(bytes.includes(0))return findings;
  const allowed=new Set(allowList.filter(a=>a.paths.includes(name)).map(a=>a.sha256));
  bytes.toString('utf8').split('\n').forEach((text,i)=>{
    const at=`${name}:${i+1}`;
    for(const [match] of text.matchAll(address)){
      const domain=match.slice(match.lastIndexOf('@')+1);
      if(!reservedDomain.test(domain)&&!allowed.has(sha256(match.toLowerCase())))
        findings.push(`${at}: address ${redact(match)} is outside example.invalid and example.com`);
    }
    for(const [label,pattern] of credentials)if(pattern.test(text))findings.push(`${at}: looks like a ${label}`);
    for(const rule of rules)if(rule.test?.(text))findings.push(`${at}: matches deny-list entry ${rule.entry}`);
  });
  return findings;
}

export function scan({directories=[],env=process.env}={}){
  const tracked=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
  const findings=[];
  if(tracked.includes(localDenylist))findings.push(`${localDenylist}: the deny-list must never be committed`);
  const files=[...tracked.filter(name=>existsSync(join(root,name))&&statSync(join(root,name)).isFile()),
    ...directories.flatMap(dir=>walk(join(root,dir)).map(path=>relative(root,path)))];
  const {source,rules}=loadDenylist(env);
  for(const name of files)findings.push(...scanFile(name,readFileSync(join(root,name)),rules));
  return {files:files.length,source,rules:rules.length,findings};
}

if(import.meta.url===`file://${process.argv[1]}`){
  const result=scan({directories:process.argv.slice(2)});
  const markers=result.source?`${result.rules} deny-list entries from ${result.source}`:'no deny-list configured, private-marker check not run';
  if(!result.source){
    const message='No private-marker deny-list configured. Set PRIVACY_DENYLIST, PRIVACY_DENYLIST_FILE or .privacy-denylist.';
    console.log(process.env.GITHUB_ACTIONS?`::warning::${message}`:message);
    if(process.env.PRIVACY_DENYLIST_REQUIRED==='1')process.exitCode=1;
  }
  for(const finding of result.findings)console.log(finding);
  console.log(`Privacy scan: ${result.files} files, ${markers}, ${result.findings.length} findings.`);
  if(result.findings.length)process.exitCode=1;
}
