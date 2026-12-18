import test from 'node:test';
import assert from 'node:assert/strict';
import {trainingDatabase,read,write,observe,steps,revOf} from './support/training.mjs';
for(const engine of ['pglite','postgres'])test(`${engine}: coverage and admin capability boundaries and dated decisions`,async t=>{
 const {db,tokens,assignments}=await trainingDatabase(t,{engine});
 for(const who of ['alex','maya'])for(const op of ['coverage','admin'])assert.equal((await read(db,tokens[who],op)).status,403);
 assert.equal((await read(db,tokens.riley,'admin')).status,403);
 for(const who of ['alex','maya','riley'])assert.equal((await read(db,tokens[who],'admin',{action:'audit'})).status,403);
 const coverage=await read(db,tokens.riley,'coverage');assert.equal(coverage.status,200);assert.equal(coverage.body.assignments.length,3);
 assert.ok(coverage.body.assignments.every(a=>a.view==='lead'&&a.trainers.length));
 for(const step of steps.dayOne)assert.equal((await observe(db,tokens.alex,assignments.dayOne,step,3)).status,200);
 const decision={assignmentId:assignments.dayOne,expectedRev:await revOf(db,assignments.dayOne),reason:'2026-12-17: Synthetic readiness review'};
 assert.equal((await write(db,tokens.riley,'approve',decision)).status,200);
 assert.equal((await write(db,tokens.riley,'reopen',{...decision,expectedRev:await revOf(db,assignments.dayOne),reason:''})).status,400);
 assert.equal((await write(db,tokens.riley,'reopen',{...decision,expectedRev:await revOf(db,assignments.dayOne)})).status,200);
 assert.equal((await read(db,tokens.owner,'admin')).status,200);
 const audit=await read(db,tokens.owner,'admin',{action:'audit'});assert.equal(audit.status,200);assert.ok(audit.body.rows.length);
 for(const who of ['alex','maya']){
  assert.equal((await write(db,tokens[who],'templates',{action:'status'})).status,403);
  assert.equal((await write(db,tokens[who],'grants',{action:'list'})).status,403);
 }
});
