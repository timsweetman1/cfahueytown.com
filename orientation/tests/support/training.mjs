// A migrated, seeded database for the training suites: the staging people, the
// synthetic board (published by the staging owner) and Maya's three assignments
// with Alex and Jo as trainers. Everything is synthetic.
import {randomUUID} from 'node:crypto';
import {migrate} from '../../server/migrate.js';
import {stationId} from '../../server/template-plan.js';
import {seed} from '../../../staging/seed.mjs';
import {ids} from '../../../staging/synthetic-board.mjs';
import {stagingPeople} from '../../../staging/synthetic.mjs';
import {call,disposable,signIn} from './fixtures.mjs';

export const labels=stagingPeople.map(p=>p.email.split('@')[0]);
export const stations={
  dayOne:stationId(ids.lane['day-one']+':'+ids.card.foh),
  dayOneKitchen:stationId(ids.lane['day-one']+':'+ids.card.kitchen),
  lobby:stationId(ids.lane.lobby),
  shakes:stationId(ids.lane.shakes),
  register:stationId(ids.lane.register),
  fries:stationId(ids.lane.fries),
  dish:stationId('checklist:'+ids.checklist.dish),
  cash:stationId('checklist:'+ids.checklist.cash),
  cleaning:stationId('checklist:'+ids.checklist.cleaning),
};
export const steps={
  dayOne:[1,2,3].map(n=>ids.step('dining',n)),
  lobby:[...[1,2].map(n=>ids.step('hosting',n)),...[1,2,3].map(n=>ids.step('dining',n))],
  shakes:[1,2,3].map(n=>ids.step('shakes',n)),
};

export async function personOf(db,label){
  const {rows:[row]}=await db.query('SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[label+'@example.invalid']);
  return row.person_id;
}

// `training:false` seeds the people only; the test imports the board itself.
export async function trainingDatabase(t,{engine='pglite',training=true}={}){
  const db=await disposable(t,engine);
  await migrate(db);
  await seed(db,{training});
  const tokens={},people={};
  for(const label of labels){tokens[label]=await signIn(db,label+'@example.invalid');people[label]=await personOf(db,label)}
  if(!training)return {db,tokens,people,assignments:{}};
  const assignment=async station=>(await db.query('SELECT id FROM orientation.training_assignments WHERE person_id=$1 AND station=$2',
    [people.maya,station])).rows[0].id;
  const assignments={dayOne:await assignment(stations.dayOne),lobby:await assignment(stations.lobby),shakes:await assignment(stations.shakes)};
  return {db,tokens,people,assignments};
}

// The real handler, as a signed-in browser calls it. Writes carry a fresh command id.
export const read=(db,token,op,query={})=>call(db,op,{token,query});
export const write=(db,token,op,body)=>call(db,op,{token,body:{commandId:randomUUID(),...body}});
export const observe=(db,token,assignmentId,step,level,extra={})=>write(db,token,'observe',{assignmentId,step,level,...extra});
export async function revOf(db,assignmentId){
  return (await db.query('SELECT rev FROM orientation.training_assignments WHERE id=$1',[assignmentId])).rows[0].rev;
}
export const count=async(db,table,where='true',params=[])=>
  (await db.query(`SELECT count(*)::int AS n FROM orientation.${table} WHERE ${where}`,params)).rows[0].n;

// Postgres 16 only. Runs `requests` while a holder connection has the assignment
// row locked, waits until `queued` sessions are blocked behind it inside
// Postgres, then releases them together.
async function waiting(db,n){
  for(let i=0;i<400;i++){
    const {rows:[row]}=await db.query(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock'`);
    if(row.n>=n)return;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw new Error(`Expected ${n} sessions to be waiting on a lock.`);
}
export async function released(db,assignmentId,queued,requests){
  // Released here, not in t.after: the pool's own cleanup waits for every client.
  const holder=await db.connect();
  try{
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM orientation.training_assignments WHERE id=$1 FOR UPDATE',[assignmentId]);
    const pending=requests.map(request=>request());
    await waiting(db,queued);
    await holder.query('COMMIT');
    return await Promise.all(pending);
  }finally{holder.release()}
}
