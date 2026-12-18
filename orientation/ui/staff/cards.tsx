import {type Card,type Step} from './api';
export function Dots({steps}:{steps:Step[]}){
 return <span className="dots">{steps.map(s=><span key={s.key} className={'dot level-'+(s.level||0)} role="img" aria-label={`${s.title}: ${s.level===null?'Not yet seen':'Level '+s.level}`}/>)}</span>;
}
export function CardLink({card}:{card:Card}){
 return <a className="card-link" href={'/orientation/assignment?id='+card.id}><strong>{card.person.name}</strong><span>{card.station.title}</span><Dots steps={card.steps}/></a>;
}
