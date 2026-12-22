import {version} from '../server/course.js';
import {recordSink} from '../server/staging.js';
export async function ownerFixture(db){
 await db.query(`INSERT INTO orientation.accounts(email,display_name,invite_expires)
  VALUES ('expired@example.invalid','Expired Synthetic Invite',now()-interval '1 day') ON CONFLICT DO NOTHING`);
 await db.query(`INSERT INTO orientation.accounts(email,display_name,password_hash,created_at)
  VALUES ('stalled@example.invalid','Stalled Synthetic Learner','synthetic',now()-interval '10 days') ON CONFLICT DO NOTHING`);
 await db.query(`INSERT INTO orientation.recertifications(email,course_version,cycle,activity_key,assigned_by,assigned_at)
  VALUES ('stalled@example.invalid',$1,2,$1||':synthetic-repeat','owner@example.invalid',now()-interval '10 days') ON CONFLICT DO NOTHING`,[version]);
 await db.query(`INSERT INTO orientation.activity(email,version,request_id,step,passed,response,at)
  VALUES ('stalled@example.invalid',$1||':synthetic-repeat','10000000-0000-4000-a000-000000000001',0,true,'',now()-interval '8 days') ON CONFLICT DO NOTHING`,[version]);
 await recordSink(db,{template:'learner-invite',jobId:'synthetic-failed-delivery',audience:'learner',link:'/orientation/activate',outcome:'failed'});
}
