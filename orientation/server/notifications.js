// Jobs and fake deliveries contain identifiers only. No message text is loaded.
import {transaction} from './transaction.js';
import {recordSink} from './staging.js';
import {requireDisposable} from './environment.js';

const visible=`CASE j.kind
  WHEN 'thread' THEN EXISTS (SELECT 1 FROM orientation.thread_messages m JOIN orientation.threads t ON t.id=m.thread_id
    WHERE m.id=j.subject AND orientation.assignment_view(j.recipient,t.assignment_id) IS NOT NULL)
  WHEN 'handoff' THEN EXISTS (SELECT 1 FROM orientation.handoffs h WHERE h.id=j.subject
    AND orientation.assignment_view(j.recipient,h.assignment_id) IN ('staff','lead'))
  WHEN 'channel' THEN EXISTS (SELECT 1 FROM orientation.channel_messages m JOIN orientation.channels c ON c.id=m.channel_id
    WHERE m.id=j.subject AND orientation.channel_member(j.recipient,c.station)) ELSE false END`;
const active=`EXISTS (SELECT 1 FROM orientation.logins l JOIN orientation.accounts a ON a.email=l.email
  WHERE l.person_id=j.recipient AND l.valid_until IS NULL AND a.active)`;

export async function enqueue(client,kind,subject,author){
  await client.query(`INSERT INTO orientation.notification_jobs(kind,subject,recipient)
    SELECT j.kind,j.subject,j.recipient FROM (SELECT $1::text AS kind,$2::uuid AS subject,p.person_id AS recipient
      FROM orientation.people p WHERE p.person_id<>$3) j WHERE ${active} AND ${visible}
    ON CONFLICT DO NOTHING`,[kind,subject,author]);
}

// Staging worker only: delivery and settlement share a transaction. A retry or
// another worker cannot deliver the same job twice. Digest work is excluded.
export async function deliverNotifications(db){
  await requireDisposable(db);
  return transaction(db,async client=>{
    const {rows:jobs}=await client.query(`SELECT id,kind,subject,recipient FROM orientation.notification_jobs
      WHERE settled_at IS NULL AND kind IN ('thread','handoff','channel') ORDER BY queued_at,id FOR UPDATE SKIP LOCKED`);
    let delivered=0,dropped=0;
    for(const job of jobs){
      // Same locks as accessOf and assignment staffing: recheck in a fresh
      // statement after a concurrent removal/deactivation has committed.
      await client.query(`SELECT a.email FROM orientation.accounts a JOIN orientation.logins l ON l.email=a.email
        WHERE l.person_id=$1 AND l.valid_until IS NULL FOR SHARE OF a`,[job.recipient]);
      await client.query('SELECT id FROM orientation.grants WHERE person_id=$1 FOR SHARE',[job.recipient]);
      await client.query(`SELECT a.id FROM orientation.training_assignments a WHERE a.id IN (
        SELECT t.assignment_id FROM orientation.threads t JOIN orientation.thread_messages m ON m.thread_id=t.id WHERE m.id=$1
        UNION SELECT h.assignment_id FROM orientation.handoffs h WHERE h.id=$1) FOR SHARE`,[job.subject]);
      const {rows:[row]}=await client.query(`SELECT (${active} AND ${visible}) AS ok FROM orientation.notification_jobs j WHERE j.id=$1`,[job.id]);
      if(row.ok){
        await recordSink(client,{template:job.kind,jobId:job.id,audience:'person',recipientId:job.recipient,
          link:'/orientation/'+job.subject});
        delivered++;
      }else dropped++;
      await client.query(`UPDATE orientation.notification_jobs SET settled_at=now(),outcome=$2,drop_reason=$3 WHERE id=$1`,
        [job.id,row.ok?'delivered':'dropped',row.ok?null:'not_member']);
    }
    return {delivered,dropped};
  });
}
