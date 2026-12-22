// Synthetic people and a synthetic course for staging. Nothing here is real: every
// address is @example.invalid, and the course has the real course's shape (42
// lessons in six modules, three questions per module, one final acknowledgment)
// with none of its text.

// Who a reviewer can sign in as. `grant` is the scoped access the seed gives them;
// the owner's access comes from the manager flag, as every manager's does.
// Scope keys are placeholders until D3 imports the station board.
export const stagingPeople=[
  {email:'owner@example.invalid',name:'Olivia Owner',label:'Owner',role:'owner',manager:true,
    summary:'Sees every learner, invites people and grants trainer and leader access.'},
  {email:'admin@example.invalid',name:'Adrian Admin',label:'Admin',role:'admin',
    grant:{role:'admin',scope:{kind:'restaurant',key:''}},summary:'Grants access and releases courses. No roster.'},
  {email:'riley@example.invalid',name:'Riley Leader',label:'Shift leader',role:'shift_leader',
    grant:{role:'shift_leader',scope:{kind:'area',key:'front-of-house'}},summary:'Leads front of house.'},
  {email:'alex@example.invalid',name:'Alex Trainer',label:'Trainer',role:'trainer',
    grant:{role:'trainer',scope:{kind:'area',key:'front-of-house'}},summary:'Trains Maya at front of house.'},
  {email:'jo@example.invalid',name:'Jo Trainer',label:'Trainer',role:'trainer',
    grant:{role:'trainer',scope:{kind:'area',key:'front-of-house'}},summary:'Picks up Maya\'s training on the next shift.'},
  {email:'sam@example.invalid',name:'Sam Trainer',label:'Unrelated trainer',role:'trainer',
    grant:{role:'trainer',scope:{kind:'area',key:'kitchen'}},summary:'Trains in the kitchen. Not one of Maya\'s trainers.'},
  {email:'maya@example.invalid',name:'Maya Learner',label:'Learner',role:'learner',
    summary:'A new team member starting orientation.'},
  // Pinned to no course version, so the owner can assign one (a draft, say) and
  // walk it without disturbing Maya. Stays after Maya: code that wants "the
  // seeded learner" takes the first learner here.
  {email:'casey@example.invalid',name:'Casey Learner',label:'Course reviewer',role:'learner',
    summary:'A new team member with no course assigned yet. The owner assigns one to review it.'},
];

const ends=[6,15,24,28,35,42];
export const lessonCount=42;
export const pad=n=>String(n).padStart(2,'0');
// One practice scenario, so the follow-along path the player supports is exercised.
const followAlong=10;

function slide(n){
  const id=pad(n),module=ends.findIndex(end=>n<=end)+1;
  if(n===followAlong)return {id,title:`Synthetic practice scenario ${n}`,
    display:['FOLLOW-ALONG · SYNTHETIC',`Module ${module}`,'A synthetic guest asks a synthetic question. What would you do?',
      'A','Synthetic choice A','B','Synthetic choice B','C','Synthetic choice C'],
    body:`Synthetic transcript for practice scenario ${n}. It contains no course text.`};
  return {id,title:`Synthetic lesson ${n}`,
    display:['SYNTHETIC LESSON',`Module ${module}`,`This is synthetic lesson ${n} of ${lessonCount}.`,
      'It has the shape of a real lesson and contains no course text.'],
    body:`Synthetic transcript for lesson ${n}. It contains no course text.`};
}

// Pure. The two JSON files the course op reads, in the shape it expects.
export function syntheticCourse(){
  const slides=Array.from({length:lessonCount},(_,i)=>slide(i+1));
  const assessment={
    modules:ends.map((_,m)=>({title:`Synthetic module ${m+1}`,questions:[0,1,2].map(q=>({
      prompt:`Synthetic question ${m+1}.${q+1}`,choices:['Synthetic answer one','Synthetic answer two','Synthetic answer three'],
      answer:(m+q)%3,explanation:'Synthetic explanation.'}))})),
    acknowledgments:['I understand this is a synthetic practice course.',
      'I know nothing I enter in staging is a real record.','I will use the real course for real orientation.'],
  };
  const questions=assessment.modules.reduce((sum,m)=>sum+m.questions.length,0);
  if(slides.length+questions+1!==61)throw new Error('The synthetic course must have 61 steps.');
  return {slides,assessment};
}
