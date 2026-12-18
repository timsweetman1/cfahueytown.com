// The staging seed's training step: the synthetic board imported and published
// by the staging owner, and Maya's front-of-house assignments with her trainers.
// Runs inside the seed's transaction and writes nothing on a second run.
import {planImport} from '../orientation/server/template-plan.js';
import {publishTemplates,writePlan} from '../orientation/server/templates.js';
import {stationId} from '../orientation/server/template-plan.js';
import {ids,syntheticBoard} from './synthetic-board.mjs';
import {stagingPeople} from './synthetic.mjs';

const email=label=>stagingPeople.find(p=>p.email.startsWith(label+'@')).email;
// Maya trains on the first-day FOH checklists, Lobby (separate evidence from
// day one) and Shakes (version 2, with the curbside wording). Alex trains her
// on all three; Jo picks up Shakes on the next shift.
export const mayaStations=[
  {station:stationId(ids.lane['day-one']+':'+ids.card.foh),staff:['alex']},
  {station:stationId(ids.lane.lobby),staff:['alex']},
  {station:stationId(ids.lane.shakes),staff:['alex','jo']},
];

async function personOf(client,address){
  const {rows:[row]}=await client.query('SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[address]);
  if(!row)throw Object.assign(new Error('A staging person has no open login.'),{code:'ORIENTATION_SCHEMA'});
  return row.person_id;
}

export async function seedTraining(client){
  const imported=await writePlan(client,planImport(syntheticBoard()));
  const owner=await personOf(client,email('owner'));
  const {published}=await publishTemplates(client,{personId:owner,board:imported.board,reason:'Staging seed: synthetic templates'});
  const [maya,leader]=await Promise.all([personOf(client,email('maya')),personOf(client,email('riley'))]);
  let assignments=0,staff=0;
  for(const {station,staff:trainers} of mayaStations){
    const {rows:[made]}=await client.query(`INSERT INTO orientation.training_assignments(person_id,station,version_id,cycle,stage,position,assigned_by)
      SELECT $1,p.import_id,p.version_id,1,p.body->>'lane',
        coalesce((SELECT max(a.position) FROM orientation.training_assignments a WHERE a.stage=p.body->>'lane'),0)+1,$2
      FROM orientation.training_published p WHERE p.import_id=$3
      ON CONFLICT (person_id,station,cycle) DO NOTHING RETURNING id`,[maya,leader,station]);
    if(made){
      assignments++;
      await client.query(`INSERT INTO orientation.training_events(assignment_id,rev,actor,kind,detail) VALUES ($1,0,$2,'assign',$3)`,
        [made.id,leader,JSON.stringify({station,cycle:1})]);
    }
    const {rows:[assignment]}=await client.query('SELECT id FROM orientation.training_assignments WHERE person_id=$1 AND station=$2 AND cycle=1',[maya,station]);
    for(const trainer of trainers){
      staff+=(await client.query(`INSERT INTO orientation.training_staff(assignment_id,person_id,added_by)
        SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM orientation.training_current_staff WHERE assignment_id=$1 AND person_id=$2)`,
        [assignment.id,await personOf(client,email(trainer)),leader])).rowCount;
    }
  }
  return {templates:imported.written,published,assignments,staff};
}
