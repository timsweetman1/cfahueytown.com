// Pure training rules shared by the server and the tests. A step's state comes
// from its observations alone: nothing about progress is stored.
//
// Levels: 1 shown, 2 with help, 3 on their own. A step is
//   awaiting  no effective observation yet ("awaiting observer"),
//   again     its latest effective observation is below 3 ("needs another rep"),
//   on_own    its latest effective observation is 3.
// A level-bearing observation is effective unless a later row corrects it. Retractions
// never become evidence. The latest is the
// one seen last; at the same instant the lower level wins, so the order rows
// were written in never changes a step's state. The SQL uses the same order.
export const levelLabels={1:'Shown',2:'With help',3:'On their own'};
export const levelNames={1:'shown',2:'with_help',3:'on_own'};
export const latestOrder='observed_at DESC, level ASC, id DESC';

const instant=value=>value instanceof Date?value.getTime():Date.parse(value);
// Pure: sorts observations latest first, matching `latestOrder`.
export function compareLatest(a,b){
  return instant(b.observedAt)-instant(a.observedAt)||a.level-b.level||(a.id<b.id?1:a.id>b.id?-1:0);
}
// Pure: level-bearing observations no other row corrects.
export function effective(observations){
  const corrected=new Set(observations.map(o=>o.corrects).filter(Boolean));
  return observations.filter(o=>o.level!=null&&!corrected.has(o.id));
}
// Pure: step key to its latest effective observation.
export function latestByStep(observations){
  const latest=new Map();
  for(const o of effective(observations)){
    const prior=latest.get(o.step);
    if(!prior||compareLatest(o,prior)<0)latest.set(o.step,o);
  }
  return latest;
}
export const statusOf=latest=>!latest?'awaiting':latest.level<3?'again':'on_own';

// Pure: every step of a station version, in order, with its state, plus the
// counts owners and leaders see. Ready means every step is on_own.
export function progress(sections,observations){
  const latest=latestByStep(observations);
  const steps=sections.flatMap(section=>section.steps.map(step=>({key:step.key,latest:latest.get(step.key)||null,
    status:statusOf(latest.get(step.key))})));
  const counts={steps:steps.length,onOwn:0,again:0,awaiting:0};
  for(const step of steps)counts[{on_own:'onOwn',again:'again',awaiting:'awaiting'}[step.status]]++;
  return {steps,counts,ready:counts.steps>0&&counts.onOwn===counts.steps};
}

// What a lane does on the board. Only station and workflow lanes take cards;
// a lane still in owner review (Side By Side) stays visible and takes none.
export const cardLanes=new Set(['station','workflow']);
export const visibleLanes=new Set(['station','workflow','review']);
