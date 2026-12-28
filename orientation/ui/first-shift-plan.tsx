type Item={title:string;detail:string};
const reminders:Item[]=[
  {title:'Before your shift',detail:'Check your schedule. Ask your trainer where to park and how to clock in before you start.'},
  {title:'Meet your trainer',detail:'Ask who to contact if your plans change. Watch a demonstration, try the task together and ask for feedback.'}
];

export default function FirstShiftPlan({displayName,shiftPlan,cycle}:{
  email:string;displayName?:string;shiftPlan?:Item[];cycle:number;
}){
  const name=displayName?.trim();
  const greeting=name&&!name.includes('@')?name.split(/\s+/)[0]+', here’s':'Here’s';
  const items=shiftPlan?.length?shiftPlan:reminders;
  return <section className="shift-plan" aria-labelledby="plan-heading">
    <p className="eyebrow">{cycle>1?'Round '+cycle+' complete':'Next steps'}</p>
    <h2 id="plan-heading">{greeting} your {cycle>1?'next':'first'} shift plan</h2>
    <ol>{items.map(({title,detail},i)=><li key={i}>
      <h3>{title}</h3><p>{detail}</p>
    </li>)}</ol>
    <p className="signature-note">Your receipt confirms orientation. Complete the separate handbook signature in Workstream and practice each station with your trainer.</p>
  </section>;
}
