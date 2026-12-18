import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
// The UI is TypeScript: bundle the pure module in memory so this runs on every supported Node.
const {outputFiles:[out]}=await build({entryPoints:[fileURLToPath(new URL('../ui/reel-nav.ts',import.meta.url))],bundle:true,format:'esm',platform:'neutral',write:false});
const {segmentState,canAutoAdvance,swipeDirection,previousClip,nextPosition,positionKey,pressKind,tapDirection,pressDirection}=await import('data:text/javascript;base64,'+Buffer.from(out.text).toString('base64'));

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

test('a press is a tap when short and still, a hold when long and still, and a drag once it strays',()=>{
  assert.equal(pressKind(0,80),'tap');
  assert.equal(pressKind(10,250),'tap','the slop and the 250 ms limit are both inclusive');
  assert.equal(pressKind(0,251),'hold');
  assert.equal(pressKind(3,900),'hold','a still finger that wobbles a little is still a hold');
  assert.equal(pressKind(11,80),'drag','any press that strays is a drag, however quick');
  assert.equal(pressKind(40,900),'drag');
});

test('a tap on the left third goes back, the middle third pauses or plays, the right third goes forward',()=>{
  assert.equal(tapDirection(0,390),-1);
  assert.equal(tapDirection(129,390),-1);
  assert.equal(tapDirection(130,390),'toggle','the first boundary belongs to the middle');
  assert.equal(tapDirection(195,390),'toggle','the centre pauses or plays');
  assert.equal(tapDirection(259,390),'toggle');
  assert.equal(tapDirection(260,390),1,'the second boundary belongs to forward');
  assert.equal(tapDirection(389,390),1);
  assert.equal(tapDirection(200,844),-1,'landscape uses the same thirds of the wider video');
  assert.equal(tapDirection(422,844),'toggle');
});

test('a released press navigates as a tap or a swipe; holds and stray drags do nothing',()=>{
  assert.equal(pressDirection(0,0,90,0,50,390),-1,'left tap is back');
  assert.equal(pressDirection(0,0,90,0,300,390),1,'right tap is forward');
  assert.equal(pressDirection(0,0,90,0,195,390),'toggle','middle tap pauses or plays');
  assert.equal(pressDirection(0,0,600,0,195,390),0,'a hold in the middle does not also toggle');
  assert.equal(pressDirection(0,0,600,0,50,390),0,'a hold on the left does not go back');
  assert.equal(pressDirection(0,0,600,0,300,390),0,'a hold on the right does not go forward');
  assert.equal(pressDirection(0,-120,300,120,50,390),1,'a swipe up on the left third is still next');
  assert.equal(pressDirection(0,120,300,120,300,390),-1,'a swipe down on the right is still previous');
  assert.equal(pressDirection(0,0,120,40,300,390),0,'a drag that returns to where it started is neither tap nor swipe');
  assert.equal(pressDirection(0,-20,400,20,300,390),0,'a short slow drag is neither');
});

// film, lesson, lesson, quiz, quiz, lesson, finish
const steps=['film','lesson','lesson','quiz','quiz','lesson','finish'].map(kind=>({kind}));

test('swipe down returns to the clip before the one on screen, and never before the first',()=>{
  assert.equal(previousClip(steps,0),-1);
  assert.equal(previousClip(steps,1),0);
  assert.equal(previousClip(steps,2),1,'lesson 2 goes back to lesson 1');
  assert.equal(previousClip(steps,5),2,'back over checkpoints lands on the last clip');
});

test('after saving, the next position follows the server unless the learner is rewatching',()=>{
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

test('story segments show completed, live current and upcoming steps',()=>{
 assert.deepEqual(segmentState(0,1,.4),{state:'done',fill:1});
 assert.deepEqual(segmentState(1,1,.4),{state:'current',fill:.4});
 assert.deepEqual(segmentState(2,1,.4),{state:'upcoming',fill:0});
 assert.equal(segmentState(1,1,2).fill,1);assert.equal(segmentState(1,1,-1).fill,0);
});
test('automatic playback progression stops at checkpoints and while saving',()=>{
 for(const kind of ['film','lesson']){assert.equal(canAutoAdvance(kind,true),true);assert.equal(canAutoAdvance(kind,false),false)}
 for(const kind of ['quiz','finish'])for(const ready of [true,false])assert.equal(canAutoAdvance(kind,ready),false);
 assert.equal(nextPosition(steps,2,3),3,'clip ends at the unanswered checkpoint');
});
