import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
// The UI is TypeScript: bundle the pure module in memory so this runs on every supported Node.
const {outputFiles:[out]}=await build({entryPoints:[fileURLToPath(new URL('../ui/reel-nav.ts',import.meta.url))],bundle:true,format:'esm',platform:'neutral',write:false});
const {swipeDirection,previousClip,nextPosition,positionKey}=await import('data:text/javascript;base64,'+Buffer.from(out.text).toString('base64'));

test('a swipe is a long or quick mostly vertical drag; taps, holds and sideways drags are not',()=>{
  assert.equal(swipeDirection(0,-120,300),1,'long drag up is next');
  assert.equal(swipeDirection(4,90,600),-1,'long slow drag down is previous');
  assert.equal(swipeDirection(0,-40,50),1,'short quick flick up');
  assert.equal(swipeDirection(0,-40,400),0,'short slow drag is not a swipe');
  assert.equal(swipeDirection(0,-8,40),0,'a tap that wobbles is not a swipe');
  assert.equal(swipeDirection(0,0,900),0,'a hold is not a swipe');
  assert.equal(swipeDirection(120,-70,200),0,'mostly sideways is not a swipe');
  assert.equal(swipeDirection(0,-60,0),1,'a zero-length interval does not divide by zero');
});

// film, lesson, lesson, quiz, quiz, lesson, finish
const steps=['film','lesson','lesson','quiz','quiz','lesson','finish'].map(kind=>({kind}));

test('swipe down returns to the clip before the one on screen, and never before the first',()=>{
  assert.equal(previousClip(steps,0),-1);
  assert.equal(previousClip(steps,1),0);
  assert.equal(previousClip(steps,2),1,'a checkpoint shows lesson 2, so back is lesson 1');
  assert.equal(previousClip(steps,5),2,'back over checkpoints lands on the last clip');
});

test('after a pass, the next position follows the server unless the learner is rewatching',()=>{
  assert.equal(nextPosition(steps,0,1),1,'normal progress');
  assert.equal(nextPosition(steps,2,3),3,'a clip moves on to its checkpoint');
  assert.equal(nextPosition(steps,3,4),4,'a checkpoint moves on to the next one');
  assert.equal(nextPosition(steps,0,4),1,'rewatching the film moves one clip on');
  assert.equal(nextPosition(steps,1,4),2);
  assert.equal(nextPosition(steps,2,4),4,'the last rewatched clip returns to the reached step, never past it');
  assert.equal(nextPosition(steps,5,6),6,'the last clip moves on to finish');
});

test('the resume position key keeps its stored format',()=>{
  assert.equal(positionKey('synthetic-video-1',3),'orientation-player-position:synthetic-video-1:3');
});
