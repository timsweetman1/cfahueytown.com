// A synthetic training board with the real snapshot's shape and none of its
// text: a template-library lane, a first-day milestone, station lanes, a lane
// still in owner review, two workflow stages, an archived lane, four template
// cards (one restricted), checklists linked from two lanes, a duplicated card,
// a duplicated link, repeated step titles, fractional positions and checked
// steps. The importer, the staging seed and the tests all use it.
import {createHash} from 'node:crypto';

export const syntheticId=(type,name)=>`${type}_`+createHash('sha256').update(`synthetic-board:${type}:${name}`).digest('hex').slice(0,32);
const lane=name=>syntheticId('list',name);
const card=name=>syntheticId('card',name);
const list=name=>syntheticId('checklist',name);
const step=(name,n)=>syntheticId('step',`${name}:${n}`);

// Repeated across checklists on purpose: identity is the step key, never its title.
export const sharedStepTitle='Synthetic shared step';
// Appears only in the restricted card. No learner or trainer response may contain it.
export const restrictedCanary='SYNTHETIC-RESTRICTED-CANARY [synthetic marker] TBD';

const checklists={
  kitchen:[
    ['welcome','Synthetic Welcome',['Synthetic welcome step 1','Synthetic welcome step 2','Synthetic welcome step 3']],
    ['fries','Synthetic Fry Basics',['Synthetic fry step 1',sharedStepTitle,'Synthetic fry step 3']],
    ['prep','Synthetic Prep Basics',[sharedStepTitle,'Synthetic prep step 2']],
    ['dish','Synthetic Dish Basics',['Synthetic dish step 1','Synthetic dish step 2']],
  ],
  hosting:[['hosting','Synthetic Hosting Checklist',['Synthetic hosting step 1','Synthetic hosting step 2']]],
  foh:[
    ['dining','Synthetic Dining Room',['Synthetic dining step 1','Synthetic dining step 2','Synthetic dining step 3']],
    ['shakes','Synthetic Shakes',['Synthetic shakes step 1','Synthetic shake order step','Synthetic shakes step 3']],
    ['register','Synthetic Register',['Synthetic register step 1','Synthetic register step 2','Synthetic register step 3']],
    ['cash','Synthetic Cash Cart',['Synthetic cash step 1','Synthetic key custody step','Synthetic alarm step']],
    ['cleaning','Synthetic Cleaning',['Synthetic cleaning step 1','Synthetic cleaning step 2']],
  ],
  leadership:[
    ['money','Synthetic Leadership Money',['Synthetic leadership step 1',restrictedCanary]],
    ['close','Synthetic Leadership Close',['Synthetic leadership step 3','Synthetic leadership step 4']],
  ],
};
const cards=[
  ['kitchen','Synthetic Kitchen Card','kitchen','Kitchen'],
  ['hosting','Synthetic Hosting Card','hospitality',null],
  ['foh','Synthetic FOH Card','front_of_house','Front'],
  ['leadership','Synthetic Leadership Card','leadership_restricted',null],
];
// [name, title, board-map purpose, position, linked checklists, archived]
const lanes=[
  ['library','Synthetic Template Library','templates',1,[]],
  ['day-one','Synthetic Day One','milestone',2,['welcome','dining','hosting']],
  ['shakes','Synthetic Shakes Lane','station',2.5,['shakes']],
  // Linked twice on purpose: the importer keeps one.
  ['register','Synthetic Register Lane','station',3,['register','register']],
  // Shares two checklists with Day One, as the real board does.
  ['lobby','Synthetic Lobby','station',4,['hosting','dining']],
  ['pairing','Synthetic Pairing','owner_review',5,[]],
  ['wrap-up','Synthetic Wrap-up Talk','graduation conversation',6,[]],
  ['done','Synthetic Done','workflow state',7,[]],
  ['fries','Synthetic Fry Lane','station',8,['fries']],
  ['old','Synthetic Old Lane','archived',8.25,[],true],
  ['prep','Synthetic Prep Lane','station',9.125,['prep']],
];
// Steps the synthetic board shows as checked. A template never carries progress.
const checked=new Set([step('welcome',2),step('register',1)]);

export const ids={
  lane:Object.fromEntries(lanes.map(([name])=>[name,lane(name)])),
  card:Object.fromEntries(cards.map(([name])=>[name,card(name)])),
  checklist:Object.fromEntries(Object.values(checklists).flat().map(([name])=>[name,list(name)])),
  step:(name,n)=>step(name,n),
};

// Pure. Fresh copies every call, so a test can rename, reorder or drop things.
export function syntheticBoard(){
  const templates={format:'training-templates-v1',lists:[{importId:lane('library'),title:'Synthetic Template Library',
    cards:cards.map(([name,title])=>({importId:card(name),title,checklists:checklists[name].map(([key,ctitle,steps])=>({
      importId:list(key),title:ctitle,steps:steps.map((stitle,i)=>({importId:step(key,i+1),title:stitle,completed:checked.has(step(key,i+1))})),
    }))}))}]};
  // The kitchen card appears twice, identically, as an export can repeat a card.
  templates.lists[0].cards.push(structuredClone(templates.lists[0].cards[0]));
  const map={format:'hueytown-board-map-v1',timeZone:'America/Chicago',reviewOnly:true,
    lists:lanes.map(([name,title,purpose,position,links,archived=false])=>({position,title,importId:lane(name),archived,
      proposedPurpose:purpose,proposedChecklistKeys:links.map(list)})),
    templates:cards.map(([name,title,audience,label])=>({importId:card(name),title,audience,status:'draft_requires_owner_review',sourceLabel:label}))};
  const decisions={format:'hueytown-training-decisions-v1',
    areas:{kitchen:'kitchen',front_of_house:'front-of-house',hospitality:'front-of-house'},
    stations:[
      // E2: a kitchen station with no lane.
      {checklist:list('dish')},
      // E2: under the order-taking lane, assignable only by a leader over the whole area.
      {checklist:list('cash'),lane:lane('register'),assignScope:'area'},
      // E2: a shift duty.
      {checklist:list('cleaning'),duty:'shift'},
    ],
    // E9: a reworded step, waiting for the owner's wording review.
    revisions:[{step:step('shakes',2),append:', now naming curbside',review:'Owner to confirm the curbside wording'}],
  };
  return {templates,map,decisions};
}

// What the synthetic board must import as.
export const syntheticInventory={lanes:10,archivedLanes:1,templates:4,checklists:12,steps:30,
  restrictedChecklists:2,stations:11,checkedIgnored:2,duplicateCards:1,duplicateLinks:1,unplacedChecklists:0};
