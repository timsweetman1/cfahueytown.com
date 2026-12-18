// B10: shifts in America/Chicago across midnight and both 2027 changeovers
// (spring forward 2027-03-14, fall back 2027-11-07). A shift belongs to the local
// date it starts on; its instants are stored in UTC. Follow-up reminders found by
// scanning back-to-back windows are never lost or repeated, whatever the window
// edges are. Runs on PGlite and, where configured, Postgres 16. All synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {remindersBetween,shiftsAt,nextShift} from '../server/shifts.js';
import {postgresSkip} from './support/postgres.mjs';
import {count,observe,steps,trainingDatabase,write} from './support/training.mjs';

const hour=3600_000;
// [businessDate, label, start, end, startsAt UTC, endsAt UTC]
const shifts=[
  ['2027-06-10','overnight','22:00','06:00','2027-06-11T03:00:00.000Z','2027-06-11T11:00:00.000Z'],
  // Spring forward: the overnight shift is 7 hours, and 02:30 does not exist, so it starts at 03:30 CDT.
  ['2027-03-13','overnight','22:00','06:00','2027-03-14T04:00:00.000Z','2027-03-14T11:00:00.000Z'],
  ['2027-03-14','open','02:30','10:00','2027-03-14T08:30:00.000Z','2027-03-14T15:00:00.000Z'],
  ['2027-03-14','close','16:00','23:00','2027-03-14T21:00:00.000Z','2027-03-15T04:00:00.000Z'],
  // Fall back: the overnight shift is 9 hours, and 01:30 happens twice, read as standard time.
  ['2027-11-06','overnight','22:00','06:00','2027-11-07T03:00:00.000Z','2027-11-07T12:00:00.000Z'],
  ['2027-11-07','open','01:30','09:00','2027-11-07T07:30:00.000Z','2027-11-07T15:00:00.000Z'],
];
const iso=value=>new Date(value).toISOString();
const makeShift=(db,token,[businessDate,label,start,end],commandId=randomUUID())=>
  write(db,token,'shift',{commandId,businessDate,label,start,end});

for(const engine of ['pglite','postgres']){
  const skip=engine==='postgres'?postgresSkip:false;

  test(`${engine}: each shift is made once, on its start date, with stable UTC instants across midnight and both changeovers (B10)`,{skip},async t=>{
    const {db,tokens}=await trainingDatabase(t,{engine});
    for(const spec of shifts){
      const commandId=randomUUID();
      const made=await makeShift(db,tokens.riley,spec,commandId);
      assert.equal(made.status,200,made.body?.error);
      const {shift}=made.body;
      assert.deepEqual([shift.businessDate,shift.label,iso(shift.startsAt),iso(shift.endsAt)],[spec[0],spec[1],spec[4],spec[5]]);
      // A retry, a second leader asking for the same shift, and the owner all get the same one.
      assert.deepEqual((await makeShift(db,tokens.riley,spec,commandId)).body,made.body);
      const again=await makeShift(db,tokens.owner,spec);
      assert.equal(again.status,200,`${spec[0]} ${spec[1]}: ${again.body?.error}`);
      assert.equal(again.body.shift.id,shift.id);
    }
    assert.equal(await count(db,'training_shifts'),shifts.length);
    const length=spec=>(Date.parse(spec[5])-Date.parse(spec[4]))/hour;
    assert.deepEqual([length(shifts[0]),length(shifts[1]),length(shifts[4])],[8,7,9]);
    // The same date and label with other times is refused; so are malformed requests and trainers.
    const moved=await makeShift(db,tokens.riley,['2027-03-14','open','03:00','10:00']);
    assert.deepEqual([moved.status,moved.body.error],[409,'That shift already exists on that date with different times.']);
    for(const bad of [['2027-02-30','x','08:00','16:00'],['2027-13-01','x','08:00','16:00'],['2027-04-31','x','08:00','16:00'],
      ['2027-06-10','Open','08:00','16:00'],['2027-06-10','mid','08:00','08:00'],['2027-06-10','mid','8:00','16:00']]){
      assert.equal((await makeShift(db,tokens.riley,bad)).status,400,bad.join(' '));
    }
    assert.equal((await makeShift(db,tokens.alex,['2027-06-12','open','06:00','14:00'])).status,403);
    assert.equal(await count(db,'training_shifts'),shifts.length);
    // At 01:30 local on the night of each changeover, the overnight shift of the day before is under way.
    const under=async at=>(await shiftsAt(db,new Date(at))).map(s=>`${s.businessDate} ${s.label}`);
    assert.deepEqual(await under('2027-03-14T07:30:00Z'),['2027-03-13 overnight']);
    assert.deepEqual(await under('2027-11-07T06:30:00Z'),['2027-11-06 overnight']);
    assert.deepEqual(await under('2027-11-07T07:45:00Z'),['2027-11-06 overnight','2027-11-07 open']);
    assert.deepEqual(await under('2027-06-11T05:00:00Z'),['2027-06-10 overnight']);
    assert.equal((await nextShift(db,new Date('2027-03-14T04:00:00Z'))).label,'open');
  });

  test(`${engine}: follow-ups due on those shifts are each found exactly once, whatever the scan windows (B10)`,{skip},async t=>{
    const {db,tokens,assignments}=await trainingDatabase(t,{engine});
    const ids=[];
    for(const spec of shifts)ids.push((await makeShift(db,tokens.riley,spec)).body.shift.id);
    // Observations a minute apart, oldest first, so each later one is the step's latest.
    let minutes=shifts.length*4;
    const seen=(id,step,level,extra)=>observe(db,tokens.alex,id,step,level,{observedAt:new Date(Date.now()-(minutes--)*60_000).toISOString(),...extra});
    const slots=[...steps.shakes.map(s=>[assignments.shakes,s]),...steps.dayOne.map(s=>[assignments.dayOne,s])];
    const expected=new Set();
    for(const [i,dueShift] of ids.entries()){
      const [id,step]=slots[i];
      const first=await seen(id,step,i%2?1:2,{dueShift,toRepeat:'Synthetic: one more rep'});
      assert.equal(first.status,200,first.body?.error);
      expected.add(`${id} ${step} ${dueShift}`);
    }
    // A step moved to another shift, a step corrected onto another shift, and a step now on its own:
    // each leaves only what its latest effective observation says.
    const [movedId,movedStep]=slots[0];
    assert.equal((await seen(movedId,movedStep,2,{dueShift:ids[5]})).status,200);
    expected.delete(`${movedId} ${movedStep} ${ids[0]}`);expected.add(`${movedId} ${movedStep} ${ids[5]}`);
    const [fixedId,fixedStep]=slots[1];
    const {rows:[wrong]}=await db.query('SELECT id FROM orientation.training_observations WHERE assignment_id=$1 AND step=$2',[fixedId,fixedStep]);
    assert.equal((await seen(fixedId,fixedStep,1,{dueShift:ids[3],corrects:wrong.id})).status,200);
    expected.delete(`${fixedId} ${fixedStep} ${ids[1]}`);expected.add(`${fixedId} ${fixedStep} ${ids[3]}`);
    const [doneId,doneStep]=slots[2];
    assert.equal((await seen(doneId,doneStep,3)).status,200);
    expected.delete(`${doneId} ${doneStep} ${ids[2]}`);
    assert.equal(expected.size,5);

    // Local midnights: the spring-forward day is 23 hours long and the fall-back day 25.
    const midnights=['2027-03-13T06:00:00Z','2027-03-14T06:00:00Z','2027-03-15T05:00:00Z','2027-06-10T05:00:00Z','2027-06-11T05:00:00Z',
      '2027-06-12T05:00:00Z','2027-11-06T05:00:00Z','2027-11-07T05:00:00Z','2027-11-08T06:00:00Z'].map(Date.parse);
    assert.deepEqual([(midnights[2]-midnights[1])/hour,(midnights[8]-midnights[7])/hour],[23,25]);
    // Contiguous windows from before the first shift to after the last. Fine windows cover the
    // days around each changeover and the summer overnight; one window bridges each gap.
    const span=[Date.parse('2027-03-12T00:00:00Z'),Date.parse('2027-11-10T00:00:00Z')];
    const focus=[['2027-03-13T00:00:00Z','2027-03-16T00:00:00Z'],['2027-06-10T00:00:00Z','2027-06-12T12:00:00Z'],
      ['2027-11-06T00:00:00Z','2027-11-09T00:00:00Z']].map(r=>r.map(Date.parse));
    const stepped=size=>{
      const edges=[span[0]];
      for(const [from,to] of focus)for(let at=from;at<to;at+=size)edges.push(at);
      return [...edges,span[1]];
    };
    const windows=[['one window',span],['local midnights',[span[0],...midnights,span[1]]],['hours',stepped(hour)],
      ['17 minutes',stepped(17*60_000)]];
    for(const [name,edges] of windows){
      assert.ok(edges.every((at,i)=>i===0||at>edges[i-1]),name);
      const found=[];
      for(let i=0;i+1<edges.length;i++){
        for(const r of await remindersBetween(db,new Date(edges[i]),new Date(edges[i+1])))found.push(`${r.assignmentId} ${r.step} ${r.shiftId}`);
      }
      assert.deepEqual(found.slice().sort(),[...expected].sort(),name);
    }
  });
}
