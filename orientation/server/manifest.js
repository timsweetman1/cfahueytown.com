import {createHash} from 'node:crypto';

// A course version's manifest, checked before it is stored. It names every step
// in order, the sha256 of each file the step plays or shows, and the rule that
// decides who takes the version. Pure: nothing here touches a database or a store.
export const manifestFormat=1;
export const versionName=/^[a-z0-9][a-z0-9-]{0,62}$/;
export const fileName=/^[a-z0-9][a-z0-9-]*\.(vtt|txt)$/;
const clipKey=/^courses\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9_-]*\.mp4$/;
const imageKey=/^courses\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9_-]*\.(webp|png|jpg)$/;
const sha=/^[0-9a-f]{64}$/;
// Films play before or between lessons; lessons carry the narration. Both have a clip.
// A card is a short text with one photo, or a placeholder where the photo will go.
const kinds=['film','lesson','card','quiz','finish'];
export const imageTypes={webp:'image/webp',png:'image/png',jpg:'image/jpeg'};
export const maxImageBytes=5_000_000;
// A missing photo is a `placeholder` field instead of `image`; a missing fact is
// the token below in any text. Either kind keeps a version from being released.
export const placeholderTypes=['photo'];
const token=/\[PLACEHOLDER: [^\]\n]{1,200}\]/g;
const tokenStart=/\[\s*PLACEHOLDER/gi;

function invalid(message){const error=new Error('Invalid course manifest: '+message);error.code='ORIENTATION_MANIFEST';throw error}
const text=(value,max=2000)=>typeof value==='string'&&value.length>=1&&value.length<=max;
const seconds=value=>Number.isFinite(value)&&value>0&&value<3600;

// Key order never changes the hash.
const canonical=value=>Array.isArray(value)?value.map(canonical)
  :value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]))
  :value;
export const manifestHash=manifest=>createHash('sha256').update(JSON.stringify(canonical(manifest))).digest('hex');
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

function checkFile(ref,where,ext){
  if(!ref||!fileName.test(ref.name||'')||!ref.name.endsWith('.'+ext)||!sha.test(ref.sha256||''))invalid(`${where} needs a .${ext} file name and its sha256.`);
}
function checkTokens(value,where){
  if(typeof value!=='string')return;
  // Every opening must be a whole token, so a typo can never hide a missing fact from the release check.
  if((value.match(tokenStart)||[]).length!==(value.match(token)||[]).length)invalid(`${where} has a malformed [PLACEHOLDER: …] token.`);
}
const dimension=value=>value===undefined||(Number.isInteger(value)&&value>0&&value<=8000);
function checkCard(step,i,version){
  const where=`step ${i}`;
  if(!text(step.title,120))invalid(`${where} needs a title of at most 120 characters.`);
  if(!text(step.body,1200))invalid(`${where} needs a short body of at most 1,200 characters.`);
  for(const field of ['clip','captions','transcript','chapters'])if(step[field]!==undefined)invalid(`${where} is a card and has no ${field}.`);
  const {image,placeholder}=step;
  if((image===undefined)===(placeholder===undefined))invalid(`${where} needs either an image or a placeholder.`);
  if(placeholder!==undefined){
    if(!placeholderTypes.includes(placeholder?.type)||!text(placeholder.note,120))invalid(`${where} placeholder needs a type and a short note.`);
    return;
  }
  if(!imageKey.test(image?.key||'')||!image.key.startsWith(`courses/${version}/`))invalid(`${where} needs an image key under courses/${version}/.`);
  if(!sha.test(image.sha256||'')||!Number.isInteger(image.size)||image.size<1||image.size>maxImageBytes)invalid(`${where} image needs its sha256 and a size up to ${maxImageBytes} bytes.`);
  if(!text(image.alt,250))invalid(`${where} image needs alt text of at most 250 characters.`);
  if(!dimension(image.width)||!dimension(image.height)||(image.width===undefined)!==(image.height===undefined))invalid(`${where} image width and height go together.`);
}

function checkMedia(step,i,version){
  const where=`step ${i}`;
  const clip=step.clip;
  if(!clip||!clipKey.test(clip.key||'')||!clip.key.startsWith(`courses/${version}/`))invalid(`${where} needs a clip key under courses/${version}/.`);
  if(!sha.test(clip.sha256||'')||!Number.isInteger(clip.size)||clip.size<1||!seconds(clip.duration))invalid(`${where} clip needs its sha256, size and duration.`);
  checkFile(step.captions,where+' captions','vtt');
  if(step.transcript!==undefined)checkFile(step.transcript,where+' transcript','txt');
  if(step.chapters!==undefined){
    if(!Array.isArray(step.chapters)||!step.chapters.length||step.chapters.length>20)invalid(`${where} chapters must be a short list.`);
    step.chapters.forEach((c,j)=>{
      if(!text(c?.title,120)||!Number.isFinite(c.start)||c.start<0||c.start>=clip.duration)invalid(`${where} chapter ${j} needs a title and a start inside the clip.`);
      if(j?c.start<=step.chapters[j-1].start:c.start!==0)invalid(`${where} chapters must start at 0 and run in order.`);
    });
  }
}

// Throws on the first problem, so a bad manifest never reaches the database.
// Returns the list of caption and transcript files the steps refer to.
export function validateManifest(manifest){
  if(!manifest||typeof manifest!=='object')invalid('expected an object.');
  const {version,steps,modules,acknowledgments,assignment}=manifest;
  if(manifest.format!==manifestFormat)invalid(`format must be ${manifestFormat}.`);
  if(!versionName.test(version||''))invalid('the version name is lower-case letters, digits and dashes only.');
  if(!text(manifest.title,200))invalid('the version needs a title.');
  // Explicit: only people given a course_assignments row take this version. There is no other rule yet.
  if(assignment?.rule!=='explicit')invalid('the assignment rule must be explicit.');
  if(!Array.isArray(modules)||!modules.length||!modules.every(m=>text(m?.title,200)))invalid('each module needs a title.');
  if(!Array.isArray(acknowledgments)||!acknowledgments.length||!acknowledgments.every(a=>text(a,1000)))invalid('the finish needs acknowledgments.');
  if(!Array.isArray(steps)||steps.length<2||steps.length>500)invalid('expected between 2 and 500 steps.');
  const files=new Map();
  const note=(ref)=>{
    if(!ref)return;
    if(files.has(ref.name)&&files.get(ref.name)!==ref.sha256)invalid(`${ref.name} is listed with two different hashes.`);
    files.set(ref.name,ref.sha256);
  };
  steps.forEach((step,i)=>{
    if(!kinds.includes(step?.kind))invalid(`step ${i} has an unknown kind.`);
    if(step.kind==='finish'){if(i!==steps.length-1)invalid('the finish must be the last step.');return}
    if(!Number.isInteger(step.module)||step.module<0||step.module>=modules.length)invalid(`step ${i} names no module.`);
    if(step.kind==='quiz'){
      if(!text(step.prompt,1000)||!Array.isArray(step.choices)||step.choices.length<2||!step.choices.every(c=>text(c,500)))invalid(`step ${i} needs a prompt and choices.`);
      if(!Number.isInteger(step.answer)||step.answer<0||step.answer>=step.choices.length)invalid(`step ${i} answer is not one of its choices.`);
      return;
    }
    if(step.kind==='card'){checkCard(step,i,version);return}
    if(!text(step.title,200))invalid(`step ${i} needs a title.`);
    checkMedia(step,i,version);
    note(step.captions);note(step.transcript);
  });
  if(steps.at(-1).kind!=='finish')invalid('the last step must be the finish.');
  const objects=steps.flatMap(s=>[s.clip?.key,s.image?.key]).filter(Boolean);
  if(new Set(objects).size!==objects.length)invalid('two steps share a clip or an image.');
  for(const {where,value} of texts(manifest))checkTokens(value,where);
  return [...files].map(([name,hash])=>({name,sha256:hash}));
}

// Every learner-visible string in a manifest, with where it sits.
function texts(manifest){
  const out=[{where:'the title',value:manifest.title}];
  manifest.modules.forEach((m,i)=>out.push({where:`module ${i} title`,value:m.title}));
  manifest.acknowledgments.forEach((a,i)=>out.push({where:`acknowledgment ${i}`,value:a}));
  manifest.steps.forEach((s,i)=>{
    for(const field of ['title','body','prompt','explanation'])out.push({where:`step ${i} ${field}`,value:s[field]});
    (s.choices||[]).forEach((c,j)=>out.push({where:`step ${i} choice ${j}`,value:c}));
    (s.chapters||[]).forEach((c,j)=>out.push({where:`step ${i} chapter ${j}`,value:c?.title}));
    if(s.image)out.push({where:`step ${i} image alt`,value:s.image.alt});
    if(s.placeholder)out.push({where:`step ${i} placeholder note`,value:s.placeholder.note});
  });
  return out.filter(t=>typeof t.value==='string');
}

// Every placeholder left in a valid manifest: photo fields first by step, then
// text tokens, each with where it sits. Pure; the release check and the owner
// screen count these. An empty list means no fact is missing.
export function findPlaceholders(manifest){
  const photos=manifest.steps.flatMap((s,i)=>s.placeholder?[{type:s.placeholder.type,where:`step ${i} image`,step:i}]:[]);
  const tokens=texts(manifest).flatMap(({where,value})=>(value.match(token)||[]).map(()=>({type:'text',where,
    ...(where.startsWith('step ')?{step:Number(where.split(' ')[1])}:{})})));
  return [...photos,...tokens];
}

// What a learner's browser receives. The answer key, explanations, object keys
// and file hashes stay on the server.
export function publicCourse(manifest){
  const steps=manifest.steps.map((step,i)=>{
    if(step.kind==='finish')return {kind:'finish',module:manifest.modules.length-1};
    if(step.kind==='quiz')return {kind:'quiz',module:step.module,prompt:step.prompt,choices:step.choices};
    // The photo is fetched through the media op; only its alt text and shape travel here.
    if(step.kind==='card')return {kind:'card',module:step.module,title:step.title,body:step.body,step:i,
      ...(step.image?{image:{alt:step.image.alt,...(step.image.width?{width:step.image.width,height:step.image.height}:{})}}
        :{placeholder:{type:step.placeholder.type,note:step.placeholder.note}})};
    return {kind:step.kind,module:step.module,title:step.title,duration:step.clip.duration,
      ...(step.body?{body:step.body}:{}),...(step.transcript?{transcript:true}:{}),
      ...(step.chapters?{chapters:step.chapters.map(({start,title})=>({start,title}))}:{}),step:i};
  });
  return {steps,names:manifest.modules.map(m=>m.title),ack:manifest.acknowledgments};
}
