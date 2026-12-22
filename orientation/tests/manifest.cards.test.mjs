import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findPlaceholders,maxImageBytes,publicCourse,validateManifest} from '../server/manifest.js';
import {writeVersion} from '../server/course-versions.js';
import {imageSignature,scanFile} from '../../scripts/privacy-scan.mjs';
import {cardSection,cardTitle,solidPng,syntheticCardCourse} from '../../staging/card-course.mjs';
import {call,signIn} from './support/fixtures.mjs';
import {cardDatabase,cardVersion} from './support/video.mjs';

// K01: the card step in the course manifest, and what a learner's browser gets.
const alex='alex@example.invalid';
const clone=value=>JSON.parse(JSON.stringify(value));
const cardIndex=manifest=>manifest.steps.findIndex(s=>s.kind==='card');

test('the synthetic card sits in its own section after the lessons and before the finish',()=>{
  const {manifest}=syntheticCardCourse();
  validateManifest(manifest);
  const count=kind=>manifest.steps.filter(s=>s.kind===kind).length;
  assert.deepEqual([count('film'),count('lesson'),count('card'),count('quiz'),count('finish')],[1,42,1,20,1]);
  const at=cardIndex(manifest),card=manifest.steps[at];
  assert.equal(card.title,cardTitle);
  assert.equal(manifest.modules[card.module].title,cardSection);
  // Every lesson comes before the card; only its two questions and the finish come after.
  assert.ok(manifest.steps.slice(0,at).filter(s=>s.kind==='lesson').length===42);
  assert.deepEqual(manifest.steps.slice(at+1).map(s=>s.kind),['quiz','quiz','finish']);
  assert.ok(manifest.steps.slice(at+1,-1).every(s=>s.module===card.module));
});

test('a card takes either an image with alt text or a typed placeholder',()=>{
  const photo=syntheticCardCourse().manifest;
  const missing=syntheticCardCourse({photo:false}).manifest;
  validateManifest(photo);validateManifest(missing);
  assert.equal(missing.steps[cardIndex(missing)].image,undefined);
  assert.deepEqual(missing.steps[cardIndex(missing)].placeholder,{type:'photo',note:'Synthetic photo needed'});
  // An image without its optional width and height is still a card.
  const bare=clone(photo);const card=bare.steps[cardIndex(bare)];delete card.image.width;delete card.image.height;
  validateManifest(bare);
});

test('manifest validation refuses a malformed card',()=>{
  const {manifest}=syntheticCardCourse();
  const at=cardIndex(manifest);
  const broken=[
    c=>{delete c.title},
    c=>{c.title='x'.repeat(121)},
    c=>{delete c.body},
    c=>{c.body='x'.repeat(1201)},
    c=>{c.body=''},
    c=>{delete c.image},
    c=>{c.placeholder={type:'photo',note:'Both at once'}},
    c=>{delete c.image.alt},
    c=>{c.image.alt=''},
    c=>{c.image.alt='x'.repeat(251)},
    c=>{c.image.key='courses/other-version/card-01.png'},
    c=>{c.image.key=`courses/${cardVersion}/card-01.mp4`},
    c=>{c.image.key=`courses/${cardVersion}/card-01.svg`},
    c=>{c.image.sha256='x'},
    c=>{c.image.size=0},
    c=>{c.image.size=maxImageBytes+1},
    c=>{delete c.image.height},
    c=>{c.image.width=-4},
    c=>{c.clip={...c.image,key:`courses/${cardVersion}/card-01.mp4`,duration:2}},
    c=>{c.captions={name:'card-01.vtt',sha256:'0'.repeat(64)}},
    c=>{c.module=99},
    c=>{c.body='Missing [PLACEHOLDER no colon] here'},
    c=>{c.body='Unclosed [PLACEHOLDER: shoe brand'},
  ];
  for(const [i,change] of broken.entries()){
    const m=clone(manifest);change(m.steps[at]);
    assert.throws(()=>validateManifest(m),{code:'ORIENTATION_MANIFEST'},'case '+i);
  }
  for(const placeholder of [{type:'video',note:'Wrong type'},{type:'photo'},{type:'photo',note:''},{type:'photo',note:'x'.repeat(121)}]){
    const m=syntheticCardCourse({photo:false}).manifest;m.steps[cardIndex(m)].placeholder=placeholder;
    assert.throws(()=>validateManifest(m),{code:'ORIENTATION_MANIFEST'},JSON.stringify(placeholder));
  }
  // Two steps can never point at one object, whether clip or image.
  const shared=clone(manifest);shared.steps.splice(at+1,0,clone(shared.steps[at]));
  assert.throws(()=>validateManifest(shared),/share a clip or an image/);
});

test('every placeholder is found, typed, and located',()=>{
  assert.deepEqual(findPlaceholders(syntheticCardCourse().manifest),[]);
  const m=syntheticCardCourse({photo:false}).manifest;
  const at=cardIndex(m);
  m.steps[at].body='Synthetic body with [PLACEHOLDER: synthetic fact] and [PLACEHOLDER: another].';
  m.steps[at+1].choices[1]='[PLACEHOLDER: synthetic answer]';
  m.acknowledgments[0]='I understand [PLACEHOLDER: synthetic policy].';
  validateManifest(m);
  assert.deepEqual(findPlaceholders(m),[
    {type:'photo',where:`step ${at} image`,step:at},
    {type:'text',where:'acknowledgment 0'},
    {type:'text',where:`step ${at} body`,step:at},
    {type:'text',where:`step ${at} body`,step:at},
    {type:'text',where:`step ${at+1} choice 1`,step:at+1},
  ]);
});

test('the public view of a card never carries an image key, hash or size',()=>{
  for(const photo of [true,false]){
    const {manifest}=syntheticCardCourse({photo});
    const view=publicCourse(manifest);
    const shown=JSON.stringify(view);
    assert.doesNotMatch(shown,/"answer"|explanation|courses\/|sha256|"size"|"key"|[0-9a-f]{64}|card-01/);
    const card=view.steps.find(s=>s.kind==='card');
    assert.equal(card.step,cardIndex(manifest));
    if(photo)assert.deepEqual(card.image,{alt:'Synthetic photo for card 1',width:4,height:3});
    else assert.deepEqual(card.placeholder,{type:'photo',note:'Synthetic photo needed'});
    assert.deepEqual(Object.keys(card).sort(),['body','kind','module',photo?'image':'placeholder','step','title'].sort());
  }
});

test('the course op gives a pinned learner the card without its storage key or hash',async t=>{
  const {db,course}=await cardDatabase(t);
  const res=await call(db,'course',{token:await signIn(db,alex)});
  assert.equal(res.status,200);
  assert.equal(res.body.version,cardVersion);
  assert.equal(res.body.total,course.manifest.steps.length);
  assert.ok(res.body.names.includes(cardSection));
  const shown=JSON.stringify(res.body);
  const {image}=course.manifest.steps[cardIndex(course.manifest)];
  assert.ok(!shown.includes(image.key)&&!shown.includes(image.sha256));
  assert.doesNotMatch(shown,/courses\/|sha256|[0-9a-f]{64}/);
});

test('a card version is written like any other, and a changed photo is a new version',async t=>{
  const {db,course}=await cardDatabase(t,{pinned:[]});
  // Images live in the object store, not in course_files.
  const rows=(await db.query('SELECT count(*)::int AS n FROM orientation.course_files WHERE version=$1',[cardVersion])).rows[0].n;
  assert.equal(rows,course.files.length);
  const changed=clone(course.manifest);changed.steps[cardIndex(changed)].image.alt='Changed synthetic alt';
  await assert.rejects(writeVersion(db,{manifest:changed,files:course.files,reason:'Test'}),/different manifest/);
});

// K14: the repository carries no course photo. The fixture draws its photo at run
// time, and the privacy scan refuses image bytes or names anywhere in app code.
test('the privacy scan refuses an image in app code by name or by content',()=>{
  const png=solidPng();
  assert.equal(imageSignature(png),'PNG image');
  for(const [bytes,label] of [[Buffer.from([0xff,0xd8,0xff,0xe0,0,0]),'JPEG image'],[Buffer.from('RIFF\0\0\0\0WEBPVP8 '),'WebP image'],[Buffer.from('GIF89a'),'GIF image']])
    assert.equal(imageSignature(bytes),label);
  assert.equal(imageSignature(Buffer.from('Synthetic text')),null);
  for(const name of ['orientation/fixtures/card-01.png','staging/shoe.jpg','docs/od2/card.webp','public/orientation-ui/assets/photo.jpeg']){
    assert.ok(scanFile(name,Buffer.from('not really an image'),[]).some(f=>/image file extension in app code/.test(f)),name);
  }
  assert.ok(scanFile('staging/card-photo.bin',png,[]).some(f=>/PNG image content in app code/.test(f)));
  // The marketing site's own logos and the app icons stay where they are.
  assert.deepEqual(scanFile('assets/orientation/icon-192.png',png,[]),[]);
  assert.deepEqual(scanFile('img-team-kitchen.jpg',Buffer.from([0xff,0xd8,0xff,0xe0]),[]),[]);
});
