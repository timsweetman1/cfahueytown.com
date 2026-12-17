// Pure planning for the training-template import: the reviewed board snapshot
// (templates + board map) and the owner's decisions become the list of objects
// the database should hold. Titles are kept exactly as the source has them,
// typos included. Errors name keys and counts, never source text.
import {createHash} from 'node:crypto';
import {canonical} from './commands.js';

export const bodyHash=body=>createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex');
const sourceId=(type,source)=>`${type}_`+createHash('sha256').update(`${type}:${source}`).digest('hex').slice(0,32);
// A station is named after what it trains: a lane, or a checklist placed by a decision.
export const stationId=source=>sourceId('station',source);

const pattern={list:/^list_[0-9a-f]{32}$/,card:/^card_[0-9a-f]{32}$/,checklist:/^checklist_[0-9a-f]{32}$/,step:/^step_[0-9a-f]{32}$/};
// What each board-map purpose makes of a lane. A station lane trains the
// checklists it links; review lanes stay visible but take no cards; workflow
// lanes take cards and grant no credit.
const laneRoles={templates:'library',milestone:'station',station:'station','shift duties':'station',
  owner_review:'review','graduation conversation':'workflow','workflow state':'workflow',archived:'archived'};
const restrictedAudience='leadership_restricted';

export function importError(message){const error=new Error(message);error.code='ORIENTATION_IMPORT';return error}
const need=(ok,message)=>{if(!ok)throw importError(message)};
const short=id=>id.slice(0,id.indexOf('_')+9);
const title=(value,what)=>{need(typeof value==='string'&&value.length>=1&&value.length<=500,`${what} needs a title of 1 to 500 characters.`);return value};

// Pure. Same-id objects must be identical; an exact repeat is dropped and counted.
function unique(items,what,counts){
  const seen=new Map();
  for(const item of items){
    const prior=seen.get(item.importId);
    if(!prior){seen.set(item.importId,item);continue}
    need(JSON.stringify(canonical(prior))===JSON.stringify(canonical(item)),`${what} ${short(item.importId)} appears twice with different content.`);
    counts[`duplicate${what[0].toUpperCase()+what.slice(1)}s`]++;
  }
  return [...seen.values()];
}

// Pure: snapshot + map + decisions to {board, objects, counts}. Objects are in
// source order: lanes by position, then templates, checklists and stations.
export function planImport({templates,map,decisions}){
  need(templates?.format==='training-templates-v1','The templates file is not training-templates-v1.');
  need(map?.format==='hueytown-board-map-v1','The board map is not hueytown-board-map-v1.');
  need(decisions?.format==='hueytown-training-decisions-v1','The decisions file is not hueytown-training-decisions-v1.');
  need(Array.isArray(templates.lists)&&templates.lists.length===1,'The templates file holds exactly one template lane.');
  const counts={lanes:0,archivedLanes:0,templates:0,checklists:0,steps:0,restrictedChecklists:0,stations:0,
    checkedIgnored:0,duplicateCards:0,duplicateLinks:0,unplacedChecklists:0};
  const board=templates.lists[0].importId;
  need(pattern.list.test(board||''),'The template lane has no valid importId.');

  const audiences=new Map((map.templates||[]).map(t=>[t.importId,t]));
  const cards=unique(templates.lists[0].cards||[],'card',counts);
  const checklists=new Map(),steps=new Set(),objects=[];
  for(const card of cards){
    need(pattern.card.test(card.importId||''),'A template card has no valid importId.');
    const meta=audiences.get(card.importId);
    need(meta,`Template ${short(card.importId)} is missing from the board map.`);
    const restricted=meta.audience===restrictedAudience;
    need(restricted||Object.hasOwn(decisions.areas||{},meta.audience),`Template ${short(card.importId)} has an audience with no area.`);
    const own=[];
    for(const list of card.checklists||[]){
      need(pattern.checklist.test(list.importId||'')&&!checklists.has(list.importId),`Checklist ${short(list.importId||'?')} is missing or repeated.`);
      const body={title:title(list.title,'A checklist'),template:card.importId,steps:(list.steps||[]).map(step=>{
        need(pattern.step.test(step.importId||'')&&!steps.has(step.importId),`Step ${short(step.importId||'?')} is missing or repeated.`);
        steps.add(step.importId);
        // A template never carries anyone's progress: checked boxes are ignored.
        if(step.completed!==false)counts.checkedIgnored++;
        return {key:step.importId,title:title(step.title,'A step')};
      })};
      checklists.set(list.importId,{importId:list.importId,restricted,area:restricted?null:decisions.areas[meta.audience],body});
      own.push(list.importId);
      if(restricted)counts.restrictedChecklists++;
    }
    objects.push({importId:card.importId,kind:'template',namespace:restricted?'restricted':'training',
      body:{title:title(card.title,'A template'),audience:meta.audience,status:meta.status??null,sourceLabel:meta.sourceLabel??null,checklists:own}});
  }
  counts.templates=cards.length;counts.checklists=checklists.size;counts.steps=steps.size;

  // Lanes in board order. Equal positions keep the map's order.
  const lanes=(map.lists||[]).map((lane,i)=>({lane,i})).sort((a,b)=>a.lane.position-b.lane.position||a.i-b.i).map(x=>x.lane);
  need(new Set(lanes.map(l=>l.importId)).size===lanes.length,'The board map lists a lane twice.');
  const laneObjects=[],stations=[],placed=new Set();
  for(const lane of lanes){
    need(pattern.list.test(lane.importId||'')&&Number.isFinite(lane.position),'A lane has no valid importId or position.');
    const role=lane.archived?'archived':laneRoles[lane.proposedPurpose];
    need(role,`Lane ${short(lane.importId)} has an unknown purpose.`);
    if(role==='archived')counts.archivedLanes++;else counts.lanes++;
    laneObjects.push({importId:lane.importId,kind:'lane',namespace:'training',
      body:{title:title(lane.title,'A lane'),position:lane.position,purpose:lane.proposedPurpose,role}});
    const links=[...new Set(lane.proposedChecklistKeys||[])];
    counts.duplicateLinks+=(lane.proposedChecklistKeys||[]).length-links.length;
    for(const key of links)need(checklists.has(key),`Lane ${short(lane.importId)} links checklist ${short(key)}, which is not in the snapshot.`);
    if(role!=='station'&&role!=='archived')need(!links.length,`Lane ${short(lane.importId)} links checklists but is not a station.`);
    if(role==='station'&&links.length){
      for(const key of links)need(!checklists.get(key).restricted,`Lane ${short(lane.importId)} links a restricted checklist.`);
      const duty=lane.proposedPurpose==='shift duties'?{duty:'shift'}:{};
      if(lane.proposedPurpose==='milestone'){
        // A first-day milestone gives each trainee the checklists from their own
        // template, one station per template, so overlapping steps from different
        // templates are never merged into one assignment.
        const byTemplate=new Map();
        for(const key of links){
          const template=checklists.get(key).body.template;
          byTemplate.set(template,[...(byTemplate.get(template)||[]),key]);
        }
        for(const [template,keys] of byTemplate){
          stations.push({source:lane.importId+':'+template,title:lane.title,lane:lane.importId,template,checklists:keys,...duty});
        }
      }else stations.push({source:lane.importId,title:lane.title,lane:lane.importId,checklists:links,...duty});
      links.forEach(key=>placed.add(key));
    }
  }
  const laneRole=new Map(laneObjects.map(l=>[l.importId,l.body.role]));
  for(const decision of decisions.stations||[]){
    const list=checklists.get(decision.checklist);
    need(list&&!list.restricted,`Decision checklist ${short(decision.checklist||'?')} is missing or restricted.`);
    need(decision.lane==null||laneRole.get(decision.lane)==='station',`Decision lane ${short(decision.lane||'?')} is not a station lane.`);
    need(decision.assignScope==null||decision.assignScope==='area','A decision can only narrow who assigns to a whole area.');
    need(decision.duty==null||decision.duty==='shift','A decision duty can only be a shift duty.');
    stations.push({source:'checklist:'+decision.checklist,title:list.body.title,lane:decision.lane??null,checklists:[decision.checklist],
      ...(decision.duty?{duty:decision.duty}:{}),...(decision.assignScope?{assignScope:decision.assignScope}:{})});
    placed.add(decision.checklist);
  }
  counts.unplacedChecklists=[...checklists.values()].filter(c=>!c.restricted&&!placed.has(c.importId)).length;

  // Revisions reword one step everywhere it appears, as a new version on top of
  // the source wording, and flag it for the owner's review.
  const revisions=new Map();
  for(const revision of decisions.revisions||[]){
    need(steps.has(revision.step)&&!revisions.has(revision.step),`Revision step ${short(revision.step||'?')} is missing or repeated.`);
    need(typeof revision.append==='string'&&revision.append.length>=1&&revision.append.length<=200,'A revision appends 1 to 200 characters.');
    revisions.set(revision.step,revision);
  }
  const revise=list=>list.map(step=>{
    const revision=revisions.get(step.key);
    return revision?{...step,title:step.title+revision.append,...(revision.review?{review:title(revision.review,'A review note')}:{})}:step;
  });
  const withRevisions=object=>{
    const body=object.kind==='checklist'?{...object.body,steps:revise(object.body.steps)}
      :object.kind==='station'?{...object.body,sections:object.body.sections.map(s=>({...s,steps:revise(s.steps)}))}:object.body;
    return bodyHash(body)===bodyHash(object.body)?object:{...object,sourceBody:object.body,body};
  };

  const checklistObjects=[...checklists.values()].map(c=>({importId:c.importId,kind:'checklist',
    namespace:c.restricted?'restricted':'training',body:c.body}));
  const stationObjects=stations.map(s=>{
    const sections=s.checklists.map(key=>({checklist:key,title:checklists.get(key).body.title,steps:checklists.get(key).body.steps}));
    const areas=[...new Set(s.checklists.map(key=>checklists.get(key).area))].sort();
    const {source,checklists:_,...rest}=s;
    return {importId:stationId(source),kind:'station',namespace:'training',body:{...rest,title:title(s.title,'A station'),areas,sections}};
  });
  need(new Set(stationObjects.map(s=>s.importId)).size===stationObjects.length,'Two decisions place the same checklist.');
  counts.stations=stationObjects.length;
  return {board,counts,objects:[...laneObjects,...objects,...checklistObjects,...stationObjects].map(withRevisions)};
}

// Pure: a public slug from a title, unique among `taken`.
export function slugFor(text,taken){
  const base=text.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-')
    .replace(/^-+/,'').slice(0,56).replace(/-+$/,'')||'item';
  let key=base;
  for(let n=2;taken.has(key);n++)key=`${base}-${n}`;
  taken.add(key);
  return key;
}

// Pure: what a reimport does to each object, given the newest version of every
// object already imported from this board, and the lane and station keys every
// board already uses (keys are unique across boards, so a station-scoped grant
// names one station). Unchanged objects write nothing; a changed one gets a new
// version; one the board no longer has is retired.
export function diffImport(plan,latest,keys=latest){
  const current=new Map(latest.map(row=>[row.import_id,row]));
  const taken={lane:new Set(),station:new Set()};
  for(const row of keys)if(row.key&&row.kind in taken)taken[row.kind].add(row.key);
  // A first-day station per template is told apart by its template's label.
  const labels=new Map(plan.objects.filter(o=>o.kind==='template').map(o=>[o.importId,o.body.sourceLabel||o.body.audience]));
  const slugText=object=>object.body.template?`${object.body.title} ${labels.get(object.body.template)||''}`:object.body.title;
  const changes=[];
  for(const object of plan.objects){
    const prior=current.get(object.importId);
    if(prior&&prior.namespace!==object.namespace)throw importError(`${short(object.importId)} would move between the training and restricted namespaces. That needs a person to review it.`);
    if(prior&&prior.kind!==object.kind)throw importError(`${short(object.importId)} changed kind.`);
    const hash=bodyHash(object.body);
    if(!prior){
      const key=object.kind in taken?slugFor(slugText(object),taken[object.kind]):null;
      const versions=object.sourceBody?[object.sourceBody,object.body]:[object.body];
      changes.push({action:'create',object,key,versions});
    }else if(prior.body_hash===hash)changes.push({action:'unchanged',object,from:prior.version});
    else changes.push({action:'version',object,from:prior.version,versions:[object.body]});
  }
  const desired=new Set(plan.objects.map(o=>o.importId));
  for(const row of latest)if(!desired.has(row.import_id)&&!row.retired){
    changes.push({action:'retire',object:{importId:row.import_id,kind:row.kind,namespace:row.namespace},from:row.version,
      versions:[{...row.body,retired:true}]});
  }
  return changes;
}

// Pure: a summary safe to print. Keys are shortened and no title appears.
export function summarize(changes){
  const out={create:{},version:{},retire:{},unchanged:{}};
  for(const change of changes)out[change.action][change.object.kind]=(out[change.action][change.object.kind]||0)+1;
  return {totals:out,changed:changes.filter(c=>c.action!=='unchanged').map(c=>({action:c.action,kind:c.object.kind,
    id:short(c.object.importId),from:c.from??0,to:(c.from??0)+(c.versions?.length||0)}))};
}
