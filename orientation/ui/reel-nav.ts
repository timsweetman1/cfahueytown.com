// Pure gesture and step rules for the full-screen player, kept apart so they can be unit tested.
export type Swipe=1|-1;
type Step={kind:string};
export const positionKey=(version:string,step:number)=>'orientation-player-position:'+version+':'+step;
const isClip=(s:Step)=>s.kind==='film'||s.kind==='lesson';
// A swipe is a mostly vertical drag that is long, or short and quick. Up (1) is next, down (-1) is previous.
export function swipeDirection(dx:number,dy:number,ms:number):Swipe|0{
 const far=Math.abs(dy)>=60||Math.abs(dy)>=30&&Math.abs(dy)/Math.max(ms,1)>=.5;
 return far&&Math.abs(dy)>Math.abs(dx)*1.5?dy<0?1:-1:0;
}
// A press that strays further than slop pixels is a drag; a still press longer than tapMs is a hold.
export const slop=10,tapMs=250;
export const pressKind=(far:number,ms:number)=>far>slop?'drag':ms>tapMs?'hold':'tap';
// A tap on the left third goes back, the middle third pauses or plays, the right third goes forward.
export type Press=Swipe|'toggle';
export const tapDirection=(x:number,width:number):Press=>x<width/3?-1:x<width*2/3?'toggle':1;
// What a released press on the full-screen player does: a tap zone or swipe direction, or 0 for holds and stray drags.
// far is the furthest the press strayed from where it started; x is measured from the video's left edge.
export function pressDirection(dx:number,dy:number,ms:number,far:number,x:number,width:number):Press|0{
 const kind=pressKind(far,ms);
 return kind==='tap'?tapDirection(x,width):kind==='drag'?swipeDirection(dx,dy,ms):0;
}
// The clip a swipe down returns to: the last clip before this step, or -1 on the first.
export const previousClip=(steps:Step[],pos:number)=>steps.findLastIndex((s,i)=>i<pos&&isClip(s));
// After a saved step, the server's next step; a learner who went back moves one clip on, never past it.
export function nextPosition(steps:Step[],pos:number,next:number){
 const clip=steps.findIndex((s,i)=>i>pos&&isClip(s));
 return clip>pos&&clip<next?clip:next;
}

export function segmentState(index:number,current:number,fraction:number){
 return {state:index<current?'done':index===current?'current':'upcoming',fill:index<current?1:index===current?Math.max(0,Math.min(1,fraction)):0};
}
export const canAutoAdvance=(kind:string,ready:boolean)=>ready&&(kind==='film'||kind==='lesson');
