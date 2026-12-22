// Station training ops: the trainer's day, the board, one assignment, and the
// writes that record what happened (observe, move, approve, reopen, assign).
// Access starts from nothing. A person sees an assignment as its trainee, as a
// current trainer on it whose grant still covers the station, or as a leader
// whose scope covers the station. That rule lives in SQL (`view` below), so a
// trainer who is not on an assignment gets 404 and no data. Writes check it
// again inside their transaction, after locking the actor's grants.
import {comms,commsOps} from './comms.js';
import {accessOf,requireCapability} from './access.js';
import {command,updateAtRev} from './commands.js';
import {ensureShift,shiftWindow} from './shifts.js';
import {publishTemplates,templateStatus} from './templates.js';
import {cardLanes,effective,latestOrder,levelNames,levelLabels,progress,visibleLanes} from './training-rules.js';
import {transaction} from './transaction.js';
import {reasonText,requireValue,validUuid} from './values.js';

export const trainingOps={...commsOps,coverage:'GET',today:'GET',board:'GET',assignment:'GET',observe:'POST',move:'POST',approve:'POST',
  reopen:'POST',assign:'POST',shift:'POST',templates:'POST'};

const leadRoles='{shift_leader,owner}',staffRoles='{trainer,shift_leader,owner}';
const notFound='Assignment not found.';
const noAccess='You do not have access to this.';
const stationPattern=/^station_[0-9a-f]{32}$/,lanePattern=/^list_[0-9a-f]{32}$/,stepPattern=/^step_[0-9a-f]{32}$/;
// Assigning serializes per person and station; distinct from every other lock.
const assignLock=61723096;

// SQL: how person $1 sees assignment `a` (migration 025). Nobody leads or trains their own.
const view='orientation.assignment_view($1,a.id)';
const cardColumns=`a.id,a.person_id,a.station,a.version_id,a.cycle,a.stage,a.position,a.rev,a.assigned_at,
  v.version,v.body AS station_body,src.key AS station_key,src.board,orientation.person_name(a.person_id) AS person_name,${view} AS view`;
const cardFrom=`orientation.training_assignments a JOIN orientation.training_versions v ON v.id=a.version_id
  JOIN orientation.training_sources src ON src.import_id=a.station`;

export const isStaff=access=>access.capabilities.has('training.observe')||access.capabilities.has('training.lead');
function requireStaff(access){requireValue(isStaff(access),403,noAccess)}

// List screens need the most recent effective level per step, not the
// history, notes, observers, reminders and reopened approvals of every card.
// Gate the rows before reading evidence, in the same statement snapshot.
async function cards(client,personId,scope='all'){
  const self=scope==='self';
  const filters={all:'av.audience IS NOT NULL',staff:"av.audience IN ('staff','lead')",lead:"av.audience='lead'",self:'a.person_id=$1'};
  const {rows}=await client.query(`WITH visible AS MATERIALIZED (
    SELECT a.id,a.person_id,a.station,a.version_id,a.cycle,a.stage,a.position,a.rev,a.assigned_at,
      ${self?"'self'":'av.audience'} AS view
    FROM orientation.training_assignments a
    ${self?'':'JOIN orientation.assignment_views($1) av ON av.assignment_id=a.id'}
    WHERE ${filters[scope]}
  ), latest AS (
    SELECT DISTINCT ON (assignment_id,step) assignment_id,step,level,observed_at
    FROM orientation.training_effective_observations WHERE assignment_id IN (SELECT id FROM visible)
    ORDER BY assignment_id,step,${latestOrder}
  )
  SELECT a.*,v.version,v.body AS station_body,src.key AS station_key,acct.display_name AS person_name,
    p.approved_at,obs.levels,obs.last_seen
  FROM visible a JOIN orientation.training_versions v ON v.id=a.version_id
    JOIN orientation.training_sources src ON src.import_id=a.station
    LEFT JOIN orientation.logins l ON l.person_id=a.person_id AND l.valid_until IS NULL
    LEFT JOIN orientation.accounts acct ON acct.email=l.email
    LEFT JOIN orientation.training_approvals p ON p.assignment_id=a.id AND p.reopened_at IS NULL
    LEFT JOIN (SELECT assignment_id,json_agg(json_build_object('step',step,'level',level)) AS levels,
      max(observed_at) AS last_seen FROM latest GROUP BY assignment_id) obs ON obs.assignment_id=a.id
  ORDER BY ${self?'':'a.stage NULLS LAST,a.position,'}a.assigned_at,a.id`,[personId]);
  return rows.map(row=>summary(row,row.levels||[],row.approved_at,row.last_seen));
}
export async function assignmentFor(client,personId,id,lock){
  if(!validUuid(id))return null;
  if(lock)await client.query(`SELECT id FROM orientation.training_assignments WHERE id=$1 FOR ${lock}`,[id]);
  const {rows:[row]}=await client.query(`SELECT ${cardColumns} FROM ${cardFrom} WHERE a.id=$2`,[personId,id]);
  return row||null;
}

const observation=r=>({id:r.id,assignmentId:r.assignment_id,step:r.step,level:r.level,levelName:levelNames[r.level]??null,retracted:r.level===null,
  observedAt:r.observed_at,recordedAt:r.recorded_at,observer:{id:r.observer,name:r.observer_name},seen:r.seen,toRepeat:r.to_repeat,
  nextOwner:r.next_owner?{id:r.next_owner,name:r.next_owner_name}:null,
  dueShift:r.due_shift?{id:r.due_shift,businessDate:r.due_date,label:r.due_label}:null,corrects:r.corrects});
async function observationsFor(client,ids){
  if(!ids.length)return [];
  const {rows}=await client.query(`SELECT o.*,orientation.person_name(o.observer) AS observer_name,
      orientation.person_name(o.next_owner) AS next_owner_name,t.business_date::text AS due_date,t.label AS due_label
    FROM orientation.training_observations o LEFT JOIN orientation.training_shifts t ON t.id=o.due_shift
    WHERE o.assignment_id=ANY($1::uuid[]) ORDER BY o.observed_at,o.recorded_at,o.id`,[ids]);
  return rows.map(observation);
}
const approval=r=>({id:r.id,assignmentId:r.assignment_id,approvedAt:r.approved_at,approvedBy:{id:r.approved_by,name:r.approved_by_name},
  reason:r.reason,reopenedAt:r.reopened_at,reopenedBy:r.reopened_by?{id:r.reopened_by,name:r.reopened_by_name}:null,reopenReason:r.reopen_reason});
async function approvalsFor(client,ids){
  if(!ids.length)return [];
  const {rows}=await client.query(`SELECT p.*,orientation.person_name(p.approved_by) AS approved_by_name,
      orientation.person_name(p.reopened_by) AS reopened_by_name
    FROM orientation.training_approvals p WHERE p.assignment_id=ANY($1::uuid[]) ORDER BY p.approved_at,p.id`,[ids]);
  return rows.map(approval);
}

// Pure: the summary every list shows. Counts come from levels, never from stored states.
function summary(row,observations,approvedAt,last){
  const body=row.station_body;
  const {counts,ready,steps}=progress(body.sections,observations);
  const titles=body.sections.flatMap(section=>section.steps.map(step=>step.title));
  return {id:row.id,view:row.view,person:{id:row.person_id,name:row.person_name},cycle:row.cycle,
    station:{id:row.station,key:row.station_key,title:body.title,version:row.version,lane:body.lane??null,...(body.duty?{duty:body.duty}:{})},
    steps:steps.map((s,i)=>({key:s.key,title:titles[i],level:s.latest?.level??null})),
    stage:row.stage,position:Number(row.position),rev:row.rev,counts,ready,approved:approvedAt?{at:approvedAt}:null,lastObservedAt:last};
}
async function today(db,access){
  const staff=isStaff(access);
  const [all,window]=await Promise.all([cards(db,access.personId,staff?'all':'self'),staff?shiftWindow(db):null]);
  const mine=all.filter(c=>c.view==='self').map(({view,rev,position,stage,...c})=>c);
  if(!staff)return {mine};
  return {mine,...window,training:all.filter(c=>c.view==='staff'),leading:all.filter(c=>c.view==='lead')};
}

// Check eligible people once per distinct visible station. Assignment-specific
// exclusions and current staffing still apply to each individual card.
async function coverage(db,access){
  requireCapability(access,'training.lead');
  const [assignments,window]=await Promise.all([cards(db,access.personId,'lead'),shiftWindow(db)]);
  if(assignments.length){
    const {rows}=await db.query(`WITH visible AS MATERIALIZED (
        SELECT id,person_id,station FROM orientation.training_assignments WHERE id=ANY($1::uuid[])
      ), candidates AS MATERIALIZED (
        SELECT DISTINCT l.person_id AS id,a.display_name AS name FROM orientation.active_grants g
        JOIN orientation.logins l USING(person_id) JOIN orientation.accounts a ON a.email=l.email
        WHERE l.valid_until IS NULL AND a.active AND g.role=ANY($2::text[])
      ), eligible AS MATERIALIZED (
        SELECT s.station,c.* FROM candidates c CROSS JOIN LATERAL orientation.covered_stations(c.id,$2::text[]) s
        WHERE s.station IN (SELECT station FROM visible)
      )
      SELECT v.id AS assignment,e.id,e.name,EXISTS(SELECT 1 FROM orientation.training_current_staff cs
        WHERE cs.assignment_id=v.id AND cs.person_id=e.id) AS assigned
      FROM visible v JOIN eligible e USING(station) WHERE e.id<>v.person_id ORDER BY e.name,e.id`,
      [assignments.map(a=>a.id),staffRoles]);
    const trainers=new Map(assignments.map(a=>[a.id,a.trainers=[]]));
    for(const {assignment,...trainer} of rows)trainers.get(assignment).push(trainer);
  }
  return {...window,assignments};
}

async function lanes(db){
  const {rows}=await db.query(`SELECT p.import_id,src.key,src.board,p.version,p.body FROM orientation.training_published p
    JOIN orientation.training_sources src USING (import_id) WHERE src.kind='lane' AND NOT p.retired
    ORDER BY src.board,(p.body->>'position')::numeric,p.import_id`);
  return rows.filter(r=>visibleLanes.has(r.body.role)).map(r=>({id:r.import_id,key:r.key,board:r.board,title:r.body.title,
    role:r.body.role,position:r.body.position,takesCards:cardLanes.has(r.body.role)}));
}
async function board(db,access){
  requireStaff(access);
  const [list,items]=await Promise.all([lanes(db),cards(db,access.personId,'staff')]);
  return {lanes:list,cards:items};
}

async function assignment(db,access,query){
  const row=await assignmentFor(db,access.personId,query.id);
  requireValue(row?.view,404,notFound);
  const [observations,approvals]=await Promise.all([observationsFor(db,[row.id]),approvalsFor(db,[row.id])]);
  const last=effective(observations).reduce((latest,o)=>!latest||o.observedAt>latest?o.observedAt:latest,null);
  const base=summary(row,observations,approvals.find(a=>!a.reopenedAt)?.approvedAt,last);
  const {steps}=progress(row.station_body.sections,observations);
  const state=new Map(steps.map(s=>[s.key,s]));
  const self=row.view==='self';
  const sections=row.station_body.sections.map(section=>({checklist:section.checklist,title:section.title,
    steps:section.steps.map(step=>({key:step.key,title:step.title,status:state.get(step.key).status,
      level:state.get(step.key).latest?.level??null,...(!self&&step.review?{review:step.review}:{})}))}));
  // The trainee sees their steps and levels. Notes, names and history stay with staff.
  if(self){const {view,rev,position,stage,...mine}=base;return {assignment:{...mine,sections}}}
  const {rows:staff}=await db.query(`SELECT person_id AS id,orientation.person_name(person_id) AS name,added_at AS "addedAt"
    FROM orientation.training_current_staff WHERE assignment_id=$1 ORDER BY added_at,id`,[row.id]);
  const corrected=new Set(observations.map(o=>o.corrects).filter(Boolean));
  return {levelLabels,assignment:{...base,sections,staff,approvals,
    observations:observations.map(o=>({...o,corrected:corrected.has(o.id)})).reverse()}};
}

// --- Writes -------------------------------------------------------------

// Inside the write transaction: the actor's access now, with their account and
// grants share-locked until commit, so a revocation waits for this write.
export async function actorFor(client,user,capabilities){
  const access=await accessOf(client,user.email,{lock:true});
  requireValue(access&&capabilities.some(c=>access.capabilities.has(c)),403,noAccess);
  return access;
}
async function currentState(client,id,since){
  const {rows:[a]}=await client.query('SELECT stage,position,rev FROM orientation.training_assignments WHERE id=$1',[id]);
  if(!a)return null;
  const {rows:events}=await client.query(`SELECT rev,kind,detail,at,orientation.person_name(actor) AS "by"
    FROM orientation.training_events WHERE assignment_id=$1 AND rev>$2 ORDER BY rev`,[id,since]);
  const active=(await client.query('SELECT approved_at FROM orientation.training_approvals WHERE assignment_id=$1 AND reopened_at IS NULL',[id])).rows[0];
  return {stage:a.stage,position:Number(a.position),rev:a.rev,approved:active?{at:active.approved_at}:null,since:events};
}
// Bumps rev when it still matches, or answers 409 with what changed since.
async function bump(client,row,expectedRev,set='',params=[]){
  return updateAtRev(expectedRev,
    rev=>client.query(`UPDATE orientation.training_assignments SET rev=rev+1${set} WHERE id=$1 AND rev=$2 RETURNING stage,position,rev`,
      [row.id,rev,...params]),
    ()=>currentState(client,row.id,Number.isInteger(expectedRev)?expectedRev:0));
}
const event=(client,id,rev,actor,kind,detail={})=>client.query(
  'INSERT INTO orientation.training_events(assignment_id,rev,actor,kind,detail) VALUES ($1,$2,$3,$4,$5)',[id,rev,actor,kind,JSON.stringify(detail)]);
const activeApproval=async(client,id)=>(await client.query(
  'SELECT id FROM orientation.training_approvals WHERE assignment_id=$1 AND reopened_at IS NULL',[id])).rows[0]||null;
const covers=async(client,personId,roles,station,areaOnly=false)=>(await client.query(
  'SELECT orientation.training_covers($1,$2::text[],$3,$4) AS ok',[personId,roles,station,areaOnly])).rows[0].ok;
// A unique index lost a race: the other writer got there first.
async function unlessRaced(write,message){
  try{return await write()}catch(error){if(error.code==='23505')requireValue(false,409,message);throw error}
}

function note(value,what){
  if(value==null||value==='')return null;
  const text=typeof value==='string'?value.trim():'';
  requireValue(text.length>=1&&text.length<=1000&&!/[\p{Cc}\p{Cf}]/u.test(text.replace(/\r?\n/g,' ')),400,
    `Keep ${what} to 1,000 characters of plain text.`);
  return text;
}
const optionalUuid=(value,message)=>{
  if(value==null)return null;
  requireValue(validUuid(value),400,message);
  return value.toLowerCase();
};
const twoWeeks=14*24*3600*1000,clockSkew=5*60*1000;
function instant(value){
  if(value==null)return null;
  const ms=typeof value==='string'?Date.parse(value):NaN;
  requireValue(Number.isFinite(ms)&&ms<=Date.now()+clockSkew&&ms>=Date.now()-twoWeeks,400,'Choose when you saw it, within the last two weeks.');
  return new Date(ms).toISOString();
}
const assignmentId=input=>{requireValue(validUuid(input.assignmentId),404,notFound);return input.assignmentId.toLowerCase()};

// Pure: observations choose a level; Undo carries only a correction target.
export function observationRequest(input){
  requireValue(stepPattern.test(input.step||''),400,'Choose a step.');
  const undo=input.undo===true;
  if(undo){
    requireValue(validUuid(input.corrects),400,'Choose the observation to undo.');
    requireValue(input.level==null&&['seen','toRepeat','nextOwner','dueShift'].every(key=>input[key]==null),400,'Undo cannot include a level or notes.');
  }else requireValue([1,2,3].includes(input.level),400,'Choose level 1 (shown), 2 (with help) or 3 (on their own).');
  return {assignmentId:assignmentId(input),step:input.step,level:undo?null:input.level,observedAt:instant(input.observedAt),
    seen:note(input.seen,'what you saw'),toRepeat:note(input.toRepeat,'what to repeat'),
    nextOwner:optionalUuid(input.nextOwner,'Choose who takes it next.'),dueShift:optionalUuid(input.dueShift,'Choose the shift it is due.'),
    corrects:optionalUuid(input.corrects,'Choose the observation to correct.')};
}

async function observe(db,user,input){
  const request=observationRequest(input);
  return transaction(db,async client=>{
    const actor=await actorFor(client,user,['training.observe','training.lead']);
    // Check before command replay, after any in-flight staffing change commits.
    const row=await assignmentFor(client,actor.personId,request.assignmentId,'SHARE');
    requireValue(row&&['staff','lead'].includes(row.view),404,notFound);
    return command(client,{personId:actor.personId,commandId:input.commandId,op:'observe',request},async()=>{
      requireValue(!(await activeApproval(client,row.id)),409,'This station is signed off. Reopen it to record more.');
      requireValue(row.station_body.sections.some(s=>s.steps.some(step=>step.key===request.step)),400,'That step is not on this station.');
      const observedAt=request.observedAt||new Date().toISOString();
      if(request.corrects){
        const {rows:[prior]}=await client.query(`SELECT observer,level,EXISTS (SELECT 1 FROM orientation.training_observations c WHERE c.corrects=o.id) AS corrected
          FROM orientation.training_observations o WHERE o.id=$1 AND o.assignment_id=$2 AND o.step=$3`,[request.corrects,row.id,request.step]);
        requireValue(prior,404,'That observation is not on this step.');
        requireValue(prior.observer===actor.personId||row.view==='lead',403,'Only the trainer who recorded it, or a leader, can correct it.');
        requireValue(!prior.corrected,409,'That observation was already corrected.');
        requireValue(prior.level!==null,409,'A retraction cannot be corrected or retracted.');
      }
      if(request.nextOwner){
        const next=await assignmentFor(client,request.nextOwner,row.id);
        requireValue(next&&['staff','lead'].includes(next.view),400,'Choose a trainer or leader on this station to take it next.');
      }
      if(request.dueShift){
        const {rowCount}=await client.query('SELECT 1 FROM orientation.training_shifts WHERE id=$1 AND ends_at>$2',[request.dueShift,observedAt]);
        requireValue(rowCount===1,400,'Choose a shift that is still to come.');
      }
      const {rows:[made]}=await unlessRaced(()=>client.query(`INSERT INTO orientation.training_observations
          (assignment_id,step,performer,observer,observed_at,level,seen,to_repeat,next_owner,due_shift,corrects)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,observed_at,recorded_at`,
        [row.id,request.step,row.person_id,actor.personId,observedAt,request.level,request.seen,request.toRepeat,
          request.nextOwner,request.dueShift,request.corrects]),'That observation was already corrected.');
      return {observation:{id:made.id,assignmentId:row.id,step:request.step,level:request.level,levelName:levelNames[request.level]??null,retracted:request.level===null,
        observedAt:made.observed_at,recordedAt:made.recorded_at,corrects:request.corrects}};
    });
  });
}

async function move(db,user,input){
  requireValue(lanePattern.test(input.stage||''),400,'Choose a lane.');
  requireValue(input.position==null||(typeof input.position==='number'&&Number.isFinite(input.position)&&Math.abs(input.position)<1e9),400,
    'Choose a place in the lane.');
  const request={assignmentId:assignmentId(input),stage:input.stage,position:input.position??null,expectedRev:input.expectedRev};
  return transaction(db,async client=>{
    const actor=await actorFor(client,user,['training.observe','training.lead']);
    const row=await assignmentFor(client,actor.personId,request.assignmentId,'UPDATE');
    requireValue(row&&['staff','lead'].includes(row.view),404,notFound);
    return command(client,{personId:actor.personId,commandId:input.commandId,op:'move',request},async()=>{
      const {rows:[lane]}=await client.query(`SELECT p.body,src.board FROM orientation.training_published p
        JOIN orientation.training_sources src USING (import_id) WHERE p.import_id=$1 AND src.kind='lane' AND NOT p.retired`,[request.stage]);
      requireValue(lane&&lane.board===row.board,400,'Choose a lane on this board.');
      // Side By Side (still in owner review) is visible but takes no cards yet.
      requireValue(cardLanes.has(lane.body.role),409,'Cards can\'t go in this lane yet.');
      const position=request.position??Number((await client.query(
        'SELECT coalesce(max(position),0)+1 AS p FROM orientation.training_assignments WHERE stage=$1',[request.stage])).rows[0].p);
      // Only the card's place changes. A workflow lane (Finished, Graduation) records no evidence.
      const moved=await bump(client,row,request.expectedRev,',stage=$3,position=$4',[request.stage,position]);
      await event(client,row.id,moved.rev,actor.personId,'move',{from:row.stage,to:request.stage,position});
      return {assignment:{id:row.id,stage:moved.stage,position:Number(moved.position),rev:moved.rev}};
    });
  });
}

// A leader signs off or reopens. Both carry expectedRev and a dated reason.
async function decide(db,user,input,kind){
  const request={assignmentId:assignmentId(input),reason:reasonText(input.reason),expectedRev:input.expectedRev};
  return transaction(db,async client=>{
    const actor=await actorFor(client,user,['training.lead']);
    return command(client,{personId:actor.personId,commandId:input.commandId,op:kind,request},async()=>{
      const row=await assignmentFor(client,actor.personId,request.assignmentId,'UPDATE');
      requireValue(row?.view,404,notFound);
      requireValue(row.view!=='self',403,'Nobody signs off their own training.');
      requireValue(row.view==='lead',403,'Only a leader over this station can do that.');
      if(row.station_body.assignScope==='area')requireValue(await covers(client,actor.personId,leadRoles,row.station,true),403,
        'Only a leader over this whole area can do that.');
      const bumped=await bump(client,row,request.expectedRev);
      const active=await activeApproval(client,row.id);
      if(kind==='reopen'){
        requireValue(active,409,'This station is not signed off.');
        await client.query(`UPDATE orientation.training_approvals SET reopened_at=now(),reopened_by=$2,reopen_reason=$3
          WHERE id=$1 AND reopened_at IS NULL`,[active.id,actor.personId,request.reason]);
        await event(client,row.id,bumped.rev,actor.personId,'reopen',{approval:active.id});
        return {reopened:{approval:active.id},assignment:{id:row.id,rev:bumped.rev}};
      }
      requireValue(!active,409,'This station is already signed off.');
      const {steps,counts,ready}=progress(row.station_body.sections,await observationsFor(client,[row.id]));
      if(!ready){
        const error=new Error('Every step needs a level 3 (on their own) observation before sign-off.');
        error.status=409;error.detail={counts};throw error;
      }
      const evidence=steps.map(s=>({step:s.key,observation:s.latest.id}));
      const {rows:[made]}=await unlessRaced(()=>client.query(`INSERT INTO orientation.training_approvals
          (assignment_id,version_id,approved_by,reason,evidence) VALUES ($1,$2,$3,$4,$5) RETURNING id,approved_at`,
        [row.id,row.version_id,actor.personId,request.reason,JSON.stringify(evidence)]),'This station is already signed off.');
      await event(client,row.id,bumped.rev,actor.personId,'approve',{approval:made.id});
      return {approval:{id:made.id,approvedAt:made.approved_at,version:row.version},assignment:{id:row.id,rev:bumped.rev}};
    });
  });
}

const personRequest=input=>{requireValue(validUuid(input.personId),400,'Choose a person.');return input.personId.toLowerCase()};

async function createAssignment(client,actor,request){
  const {rows:[station]}=await client.query(`SELECT src.kind,src.namespace,src.board,p.version_id,p.body,p.retired
    FROM orientation.training_sources src LEFT JOIN orientation.training_published p USING (import_id) WHERE src.import_id=$1`,[request.station]);
  // Lanes (Side By Side included), templates and the restricted track are never stations.
  requireValue(station&&station.kind==='station'&&station.namespace==='training',404,'That station is not available to assign.');
  requireValue(station.version_id&&!station.retired,409,'That station has no published version to assign.');
  requireValue(await covers(client,actor.personId,leadRoles,request.station,station.body.assignScope==='area'),403,
    station.body.assignScope==='area'?'Only a leader over this whole area can assign this station.':noAccess);
  const {rows:[person]}=await client.query(`SELECT l.person_id FROM orientation.logins l JOIN orientation.accounts a ON a.email=l.email
    WHERE l.person_id=$1 AND l.valid_until IS NULL AND a.active`,[request.personId]);
  requireValue(person,404,'No active person matches that choice.');
  requireValue(request.personId!==actor.personId,403,'Nobody assigns training to themselves.');
  await client.query('SELECT pg_advisory_xact_lock($1,hashtext($2))',[assignLock,request.personId+':'+request.station]);
  const {rows:[open]}=await client.query(`SELECT a.id,a.cycle,EXISTS (SELECT 1 FROM orientation.training_approvals p
      WHERE p.assignment_id=a.id AND p.reopened_at IS NULL) AS approved
    FROM orientation.training_assignments a WHERE a.person_id=$1 AND a.station=$2 ORDER BY a.cycle DESC LIMIT 1`,[request.personId,request.station]);
  if(open&&!open.approved){
    const error=new Error('This person is already training on this station.');
    error.status=409;error.detail={assignmentId:open.id};throw error;
  }
  const lane=station.body.lane?(await client.query(`SELECT p.body FROM orientation.training_published p WHERE p.import_id=$1 AND NOT p.retired`,
    [station.body.lane])).rows[0]:null;
  const stage=lane&&cardLanes.has(lane.body.role)?station.body.lane:null;
  const {rows:[made]}=await client.query(`INSERT INTO orientation.training_assignments(person_id,station,version_id,cycle,stage,position,assigned_by)
    SELECT $1,$2,$3,$4,$5,coalesce(max(position),0)+1,$6 FROM orientation.training_assignments WHERE stage IS NOT DISTINCT FROM $5
    RETURNING id,cycle,stage,position,rev`,[request.personId,request.station,station.version_id,(open?.cycle||0)+1,stage,actor.personId]);
  await event(client,made.id,0,actor.personId,'assign',{station:request.station,cycle:made.cycle});
  return {assignment:{id:made.id,station:request.station,cycle:made.cycle,stage:made.stage,position:Number(made.position),rev:made.rev}};
}

async function staffing(client,actor,request){
  const row=await assignmentFor(client,actor.personId,request.assignmentId,'UPDATE');
  requireValue(row?.view,404,notFound);
  requireValue(row.view==='lead',403,'Only a leader over this station can change its trainers.');
  const {rows:[current]}=await client.query('SELECT id FROM orientation.training_current_staff WHERE assignment_id=$1 AND person_id=$2',
    [row.id,request.personId]);
  if(request.action==='unstaff'){
    requireValue(current,404,'That person is not training on this assignment.');
    await client.query('INSERT INTO orientation.training_staff_removals(staff_id,removed_by,reason) VALUES ($1,$2,$3)',
      [current.id,actor.personId,request.reason]);
    return {removed:{assignmentId:row.id,personId:request.personId}};
  }
  requireValue(request.personId!==row.person_id,400,'Nobody trains themselves.');
  requireValue(await covers(client,request.personId,staffRoles,row.station),403,'That person has no trainer access for this station.');
  if(current)return {staff:{assignmentId:row.id,personId:request.personId,added:false}};
  await client.query('INSERT INTO orientation.training_staff(assignment_id,person_id,added_by) VALUES ($1,$2,$3)',
    [row.id,request.personId,actor.personId]);
  return {staff:{assignmentId:row.id,personId:request.personId,added:true}};
}

async function assign(db,user,input){
  const action=input.action;
  requireValue(['create','staff','unstaff'].includes(action),400,'Choose an assignment action.');
  const request=action==='create'
    ?(requireValue(stationPattern.test(input.station||''),404,'That station is not available to assign.'),{action,personId:personRequest(input),station:input.station})
    :{action,assignmentId:assignmentId(input),personId:personRequest(input),...(action==='unstaff'?{reason:reasonText(input.reason)}:{})};
  return transaction(db,async client=>{
    const actor=await actorFor(client,user,['training.lead']);
    return command(client,{personId:actor.personId,commandId:input.commandId,op:'assign.'+action,request},
      ()=>action==='create'?createAssignment(client,actor,request):staffing(client,actor,request));
  });
}

async function shift(db,user,input){
  const request={businessDate:input.businessDate,label:input.label,start:input.start,end:input.end};
  return transaction(db,async client=>{
    const actor=await actorFor(client,user,['training.lead']);
    return command(client,{personId:actor.personId,commandId:input.commandId,op:'shift',request},
      async()=>({shift:(await ensureShift(client,request)).shift}));
  });
}

async function templates(db,user,input){
  requireValue(['status','publish'].includes(input.action),400,'Choose a template action.');
  return transaction(db,async client=>{
    const actor=await actorFor(client,user,['templates.publish']);
    if(input.action==='status')return templateStatus(client);
    const request={board:typeof input.board==='string'?input.board:null,importIds:Array.isArray(input.importIds)?[...input.importIds].sort():null,
      reason:reasonText(input.reason)};
    requireValue(request.board===null||lanePattern.test(request.board),400,'Choose a board.');
    requireValue(request.importIds===null||(request.importIds.length<=500&&request.importIds.every(id=>/^(list|card|checklist|station)_[0-9a-f]{32}$/.test(id))),
      400,'Choose the templates to publish.');
    return command(client,{personId:actor.personId,commandId:input.commandId,op:'templates.publish',request},
      ()=>publishTemplates(client,{personId:actor.personId,...request}));
  });
}

// The training ops. `access` was read for this request; writes read it again, locked.
export async function training(db,user,access,op,input){
  if(Object.hasOwn(commsOps,op))return comms(db,user,op,input);
  requireValue(access.personId,503,'Training is not set up yet.');
  if(op==='coverage')return coverage(db,access);
  if(op==='today')return today(db,access);
  if(op==='board')return board(db,access);
  if(op==='assignment')return assignment(db,access,input);
  if(op==='templates')requireCapability(access,'templates.publish',noAccess);
  else if(['approve','reopen','assign','shift'].includes(op))requireCapability(access,'training.lead',noAccess);
  else requireStaff(access);
  if(op==='observe')return observe(db,user,input);
  if(op==='move')return move(db,user,input);
  if(op==='approve'||op==='reopen')return decide(db,user,input,op);
  if(op==='assign')return assign(db,user,input);
  if(op==='shift')return shift(db,user,input);
  return templates(db,user,input);
}
