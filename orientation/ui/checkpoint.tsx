import {useEffect,useRef,useState,type ReactNode} from 'react';

// Use the same layout for a narrow window and a phone held sideways.
const phoneQuery='(max-width: 767.98px), (pointer: coarse)';
export function usePhoneLayout(){
 const [phone,setPhone]=useState(()=>matchMedia(phoneQuery).matches);
 useEffect(()=>{
  const list=matchMedia(phoneQuery),update=()=>setPhone(list.matches);
  update();list.addEventListener('change',update);
  return ()=>list.removeEventListener('change',update);
 },[]);
 return phone;
}

export type Feedback={passed:boolean;answer:number;explanation?:string;selected?:number};
export const holdCorrect=()=>new Promise(resolve=>setTimeout(resolve,1000));

type Props={choices:string[];choice:number|null;feedback:Feedback|null;disabled:boolean;onChoose:(i:number)=>void};
export function CheckpointChoices({choices,choice,feedback,disabled,onChoose}:Props){
 return <>
  <fieldset className="answers" disabled={disabled||!!feedback}>
   <legend>Choose an answer</legend>
   {choices.map((text,i)=>{
    const picked=i===(feedback?.selected??choice);
    const correct=i===feedback?.answer,wrong=feedback&&!feedback.passed&&picked;
    return <label key={i} className={'option'+(correct?' correct':wrong?' wrong':'')}>
     <input type="radio" name="answer" checked={picked} onChange={()=>onChoose(i)}/>
     {(correct||wrong)&&<span aria-hidden="true" className="answer-mark">{correct?'✓':'✕'}</span>}
     <span>{text}{(correct||wrong)&&<strong>{wrong?'Not quite':feedback?.passed?'Correct':'Correct answer'}</strong>}</span>
    </label>;
   })}
  </fieldset>
  <div role="status" className="answer-result">
   {feedback&&<span className="sr">{feedback.passed?'Correct':`Not quite. Correct answer is ${choices[feedback.answer]}.`}</span>}
   {feedback&&!feedback.passed&&feedback.explanation&&<p className="feedback">{feedback.explanation}</p>}
  </div>
 </>;
}

// Separate from the player so no media, navigation surface or gesture handler
// is mounted while a phone is showing a question.
export function PhoneCheckpoint({moduleName,prompt,busy,error,onClose,onNext,onSave,storyProgress,...answers}:Props&{
 moduleName:string;prompt:string;busy:boolean;error:string;storyProgress?:ReactNode;onClose:()=>void;onNext:()=>void;onSave:()=>void;
}){
 const heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{heading.current?.focus({preventScroll:true})},[]);
 return <article className="checkpoint-card">{storyProgress}
  <div className="checkpoint-top">
   <div><p className="eyebrow">{moduleName}</p><h1 tabIndex={-1} ref={heading}>Checkpoint</h1></div>
   <button aria-label="Close player" onClick={onClose} disabled={busy}>✕</button>
  </div>
  <section className="checkpoint" aria-label="Checkpoint">
   <h2>{prompt}</h2>
   <CheckpointChoices {...answers}/>
   {answers.feedback&&!answers.feedback.passed&&<button className="primary" onClick={onNext}>Next</button>}
   {error&&<><p role="alert">{error}</p><button onClick={onSave} disabled={busy}>Save answer</button></>}
  </section>
 </article>;
}
