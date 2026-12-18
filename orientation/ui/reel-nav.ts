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
// The clip a swipe down returns to: the last clip before this step, or -1 on the first.
export const previousClip=(steps:Step[],pos:number)=>steps.findLastIndex((s,i)=>i<pos&&isClip(s));
// After a passed step, the server's next step; a learner who went back moves one clip on, never past it.
export function nextPosition(steps:Step[],pos:number,next:number){
 const clip=steps.findIndex((s,i)=>i>pos&&isClip(s));
 return clip>pos&&clip<next?clip:next;
}
