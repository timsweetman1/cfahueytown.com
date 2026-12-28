import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readShiftPlan} from '../server/shift-plan.js';
test('optional shift guidance includes only display fields and degrades safely',()=>{
  const item={title:'Check your shift',detail:'Test guidance'};
  assert.deepEqual(readShiftPlan(JSON.stringify([{...item,other:'discard'}])),[item]);
  for(const invalid of [undefined,'{','{}','[null]','[]','[{"title":"test"}]',JSON.stringify([{...item,detail:' '}]),JSON.stringify(Array(11).fill(item))]){
    assert.equal(readShiftPlan(invalid),undefined);
  }
});
