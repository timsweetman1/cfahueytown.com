// The synthetic card fixture: the synthetic video course with a "Before your
// first shift" section of one card and two one-try questions, after the lessons
// and before the acknowledgment. Nothing in it is real course text. The photo is
// a small solid-colour PNG drawn at run time and never committed.
import {deflateSync,crc32} from 'node:zlib';
import {sha256} from '../orientation/server/manifest.js';
import {placeholderClip,syntheticVideoCourse} from './video-course.mjs';

export const cardVersion='synthetic-cards-1';
export const cardSection='Before your first shift';
export const cardTitle='Synthetic card 1';

// A width x height PNG of one colour. Pure.
export function solidPng(width=4,height=3,[r,g,b]=[46,125,50]){
  const chunk=(type,data)=>{
    const body=Buffer.concat([Buffer.from(type,'latin1'),data]);
    const out=Buffer.alloc(8+data.length+4);
    out.writeUInt32BE(data.length,0);body.copy(out,4);out.writeUInt32BE(crc32(body),8+data.length);
    return out;
  };
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);
  header.set([8,2,0,0,0],8); // 8-bit RGB, no interlace
  const row=Buffer.concat([Buffer.from([0]),Buffer.from(Array.from({length:width},()=>[r,g,b]).flat())]);
  return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.concat(Array.from({length:height},()=>row)))),chunk('IEND',Buffer.alloc(0))]);
}

// `photo:false` leaves a typed placeholder where the photo goes, as a real card
// does while its photo is still missing. Returns the manifest, its caption and
// transcript files, the clips and the images to put in the store.
export function syntheticCardCourse({version=cardVersion,clipOf=placeholderClip,photo=true}={}){
  const {manifest,files,clips}=syntheticVideoCourse({version,clipOf});
  const images=[];
  const module=manifest.modules.length;
  let media;
  if(photo){
    const key=`courses/${version}/card-01.png`,bytes=solidPng();
    images.push({key,bytes});
    media={image:{key,sha256:sha256(bytes),size:bytes.length,alt:'Synthetic photo for card 1',width:4,height:3}};
  }else media={placeholder:{type:'photo',note:'Synthetic photo needed'}};
  const card={kind:'card',module,title:cardTitle,body:'Synthetic card body. It contains no course text.',...media};
  const questions=[1,2].map(q=>({kind:'quiz',module,prompt:`Synthetic card question 1.${q}`,
    choices:['Synthetic answer one','Synthetic answer two','Synthetic answer three'],answer:q%3,explanation:'Synthetic explanation.'}));
  const finish=manifest.steps.pop();
  manifest.steps.push(card,...questions,finish);
  manifest.modules.push({title:cardSection});
  manifest.title='Synthetic course with a card';
  return {manifest,files,clips,images};
}
