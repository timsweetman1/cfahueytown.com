// With-trainee messages and staff handoffs. Membership is always derived in SQL;
// even a command replay must pass today's assignment access check first.
import {createHmac,timingSafeEqual} from 'node:crypto';
import {enqueue} from './notifications.js';
import {accessOf} from './access.js';
import {command,updateAtRev} from './commands.js';
import {transaction} from './transaction.js';
import {requireValue,validUuid} from './values.js';

export const commsOps={sync:'GET',messageIndex:'GET',thread:'GET',inbox:'GET',threadSend:'POST',threadRead:'POST',handoffs:'GET',handoff:'POST',channels:'GET',channel:'GET',channelSend:'POST',channelRead:'POST'};
const denied='You do not have access to this.',missing='Assignment not found.';
const staff=actor=>actor.capabilities.has('training.observe')||actor.capabilities.has('training.lead');
const uuid=value=>{requireValue(validUuid(value),400,'Choose a valid item.');return value.toLowerCase()};
function plain(value){
  const text=typeof value==='string'?value.trim():'';
  requireValue(text.length>=1&&text.length<=2000&&!/[\p{Cc}\p{Cf}]/u.test(text.replace(/\r?\n/g,' ')),400,
    'Use 1 to 2,000 characters of plain text.');
  return text;
}
const handoffColumns=`id,assignment_id AS "assignmentId",kind,step,note,author,posted_at AS "postedAt",
  next_owner AS "nextOwner",due_shift AS "dueShift",acknowledged_at AS "acknowledgedAt",
  acknowledged_by AS "acknowledgedBy",acknowledged_shift AS "acknowledgedShift",rev`;
const threadColumns=`t.id,t.assignment_id AS "assignmentId",t.last_seq AS "lastSeq",
  coalesce(r.last_seq,0) AS "expectedRev",t.last_seq-coalesce(r.last_seq,0) AS unread`;

async function membership(client,actor,id,handoff,write){
  requireValue(validUuid(id),404,missing);
  // Staffing changes take this same assignment lock. Read membership in a new
  // statement after waiting, so a removal that committed first is visible.
  await client.query(`SELECT id FROM orientation.training_assignments WHERE id=$1 FOR ${write?'UPDATE':'SHARE'}`,[id]);
  const {rows:[row]}=await client.query('SELECT orientation.assignment_view($1,$2) AS view',[actor.personId,id]);
  if(handoff&&row?.view==='self')requireValue(false,403,denied);
  requireValue(row?.view&&(!handoff||['staff','lead'].includes(row.view)),404,missing);
}

async function send(client,actor,request){
  await client.query('INSERT INTO orientation.threads(assignment_id) VALUES ($1) ON CONFLICT (assignment_id) DO NOTHING',[request.assignmentId]);
  const {rows:[thread]}=await client.query(`UPDATE orientation.threads SET last_seq=last_seq+1
    WHERE assignment_id=$1 RETURNING id,last_seq`,[request.assignmentId]);
  const {rows:[message]}=await client.query(`INSERT INTO orientation.thread_messages(thread_id,seq,author,body)
    VALUES ($1,$2,$3,$4) RETURNING id,thread_id AS "threadId",seq,author,body,sent_at AS "sentAt"`,
    [thread.id,thread.last_seq,actor.personId,request.body]);
  await enqueue(client,'thread',message.id,actor.personId);
  return {message};
}
async function markRead(client,actor,request){
  const {rows:[thread]}=await client.query('SELECT id,last_seq FROM orientation.threads WHERE assignment_id=$1',[request.assignmentId]);
  requireValue(thread,404,'Thread not found.');
  const current=async()=>({lastSeq:(await client.query('SELECT last_seq FROM orientation.thread_reads WHERE person_id=$1 AND thread_id=$2',
    [actor.personId,thread.id])).rows[0]?.last_seq||0});
  // last_seq is the marker's monotone revision. A no-op does not change read_at.
  const marker=await updateAtRev(request.expectedRev,async rev=>{
    const now=await current();
    if(now.lastSeq!==rev)return {rowCount:0,rows:[]};
    requireValue(Number.isInteger(request.lastSeq)&&request.lastSeq>=rev&&request.lastSeq<=thread.last_seq,400,'Choose a message already in this thread.');
    if(request.lastSeq===rev)return {rowCount:1,rows:[now]};
    return client.query(`INSERT INTO orientation.thread_reads(person_id,thread_id,last_seq) VALUES ($1,$2,$3)
      ON CONFLICT (person_id,thread_id) DO UPDATE SET last_seq=excluded.last_seq,read_at=now()
      RETURNING last_seq AS "lastSeq"`,[actor.personId,thread.id,request.lastSeq]);
  },current);
  return {read:{threadId:thread.id,lastSeq:marker.lastSeq,expectedRev:marker.lastSeq,unread:thread.last_seq-marker.lastSeq}};
}
async function post(client,actor,request){
  requireValue(['follow_up','observation'].includes(request.kind),400,'Choose a handoff kind.');
  const {rows:[next]}=await client.query('SELECT orientation.assignment_view($1,$2) AS view',[request.nextOwner,request.assignmentId]);
  requireValue(['staff','lead'].includes(next?.view),400,'Choose a trainer or leader on this assignment.');
  if(request.step){
    const {rows:[row]}=await client.query(`SELECT v.body FROM orientation.training_assignments a
      JOIN orientation.training_versions v ON v.id=a.version_id WHERE a.id=$1`,[request.assignmentId]);
    requireValue(row.body.sections.some(s=>s.steps.some(step=>step.key===request.step)),400,'That step is not on this station.');
  }
  if(request.dueShift)requireValue((await client.query('SELECT 1 FROM orientation.training_shifts WHERE id=$1',[request.dueShift])).rowCount===1,400,'Choose a shift.');
  const {rows:[handoff]}=await client.query(`INSERT INTO orientation.handoffs(assignment_id,kind,step,note,author,next_owner,due_shift)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${handoffColumns}`,
    [request.assignmentId,request.kind,request.step,request.note,actor.personId,request.nextOwner,request.dueShift]);
  await client.query("INSERT INTO orientation.handoff_events(handoff_id,rev,actor,kind) VALUES ($1,0,$2,'post')",[handoff.id,actor.personId]);
  await enqueue(client,'handoff',handoff.id,actor.personId);
  return {handoff};
}
async function acknowledge(client,actor,request){
  const current=async()=>(await client.query(`SELECT ${handoffColumns} FROM orientation.handoffs WHERE id=$1 AND assignment_id=$2`,
    [request.handoffId,request.assignmentId])).rows[0];
  const before=await current();
  requireValue(before,404,'Handoff not found.');
  requireValue(before.nextOwner===actor.personId,403,denied);
  const handoff=await updateAtRev(request.expectedRev,rev=>client.query(`UPDATE orientation.handoffs
    SET acknowledged_at=now(),acknowledged_by=$3,rev=rev+1
    WHERE id=$1 AND rev=$2 AND acknowledged_at IS NULL RETURNING ${handoffColumns}`,[request.handoffId,rev,actor.personId]),current);
  await client.query("INSERT INTO orientation.handoff_events(handoff_id,rev,actor,kind) VALUES ($1,$2,$3,'acknowledge')",
    [handoff.id,handoff.rev,actor.personId]);
  return {handoff};
}

export async function comms(db,user,op,input){
  return transaction(db,async client=>{
    const write=commsOps[op]==='POST',isHandoff=op==='handoff'||op==='handoffs';
    const actor=await accessOf(client,user.email,{lock:write});
    requireValue(actor?.personId,403,denied);
    if(op==='sync')return sync(client,actor,input.cursor);
    // Before parsing ids, actions or command ids: learners get only this error.
    if(isHandoff||op==='messageIndex'||op.startsWith('channel'))requireValue(staff(actor),403,denied);
    if(op==='messageIndex')return messageIndex(client,actor,input);
    if(op.startsWith('channel'))return channels(client,actor,op,input,write);
    if(op==='inbox'){
      const {rows:threads}=await client.query(`SELECT ${threadColumns},m.body AS preview,m.sent_at AS "sentAt"
        FROM orientation.threads t JOIN orientation.assignment_views($1) av ON av.assignment_id=t.assignment_id
        LEFT JOIN orientation.thread_reads r ON r.thread_id=t.id AND r.person_id=$1
        LEFT JOIN orientation.thread_messages m ON m.thread_id=t.id AND m.seq=t.last_seq
        WHERE av.audience IS NOT NULL ORDER BY t.created_at,t.id`,[actor.personId]);
      return {threads,unread:threads.reduce((n,t)=>n+t.unread,0)};
    }
    await membership(client,actor,input.assignmentId,isHandoff,write);
    const assignmentId=input.assignmentId.toLowerCase();
    if(op==='handoffs')return {handoffs:(await client.query(`SELECT ${handoffColumns} FROM orientation.handoffs
      WHERE assignment_id=$1 ORDER BY posted_at,id`,[assignmentId])).rows};
    if(op==='thread'){
      const {rows:[thread]}=await client.query(`SELECT ${threadColumns} FROM orientation.threads t
        LEFT JOIN orientation.thread_reads r ON r.thread_id=t.id AND r.person_id=$1 WHERE t.assignment_id=$2`,[actor.personId,assignmentId]);
      if(!thread)return {thread:null,messages:[],unread:0};
      const {rows:messages}=await client.query(`SELECT id,seq,author,body,sent_at AS "sentAt" FROM orientation.thread_messages WHERE thread_id=$1 ORDER BY seq`,[thread.id]);
      return {thread,messages,unread:thread.unread};
    }
    let request,run,commandOp=op;
    if(op==='threadSend'){request={assignmentId,body:plain(input.body)};run=send}
    else if(op==='threadRead'){request={assignmentId,lastSeq:input.lastSeq,expectedRev:input.expectedRev};run=markRead}
    else{
      requireValue(['post','acknowledge'].includes(input.action),400,'Choose a handoff action.');
      commandOp='handoff.'+input.action;
      if(input.action==='post'){
        request={assignmentId,kind:input.kind,note:plain(input.note),nextOwner:uuid(input.nextOwner),step:input.step??null,dueShift:input.dueShift==null?null:uuid(input.dueShift)};
        run=post;
      }else{request={assignmentId,handoffId:uuid(input.handoffId),expectedRev:input.expectedRev};run=acknowledge}
    }
    return command(client,{personId:actor.personId,commandId:input.commandId,op:commandOp,request},()=>run(client,actor,request));
  });
}

// The dashboard searches locally. Never send the search text to the server.
// Re-evaluate both audiences on every bounded page. No handoffs, read markers,
// notes or sender metadata enter the client-side index.
async function messageIndex(client,actor,{offset='0'}){
  requireValue(/^\d{1,10}$/.test(offset),400,'Choose a valid page.');
  const limit=128;
  const {rows}=await client.query(`WITH visible_channels AS MATERIALIZED (
      SELECT c.id,c.created_at FROM orientation.channels c JOIN orientation.channel_scopes($1) scope
        ON scope.station IS NOT DISTINCT FROM c.station
    )
    SELECT id,body,"channelId","assignmentId" FROM (
      SELECT 0 AS kind,c.created_at,c.id AS container,m.seq,m.id,m.body,c.id AS "channelId",NULL::uuid AS "assignmentId"
      FROM visible_channels c JOIN orientation.channel_messages m ON m.channel_id=c.id
      UNION ALL
      SELECT 1,t.created_at,t.id,m.seq,m.id,m.body,NULL::uuid,t.assignment_id
      FROM orientation.threads t JOIN orientation.assignment_views($1) av ON av.assignment_id=t.assignment_id
        JOIN orientation.thread_messages m ON m.thread_id=t.id WHERE av.audience IS NOT NULL
    ) hits ORDER BY kind,created_at,container,seq LIMIT $2 OFFSET $3`,[actor.personId,limit+1,Number(offset)]);
  return {messages:rows.slice(0,limit),next:rows.length>limit?Number(offset)+limit:null};
}

async function sync(client,actor,cursor){
  const invalid='Invalid sync cursor.';
  const {rows:[{key}]}=await client.query('SELECT key FROM orientation.sync_key WHERE singleton');
  const sign=position=>createHmac('sha256',key).update(`sync:1:${actor.personId}:${position}`).digest('base64url');
  let lower='0';
  if(cursor!==undefined){
    requireValue(typeof cursor==='string'&&cursor.length<=100,400,invalid);
    const decoded=Buffer.from(cursor,'base64url').toString('utf8');
    const match=/^1:([0-9]{1,20}):([A-Za-z0-9_-]{43})$/.exec(decoded);
    requireValue(match&&Buffer.from(decoded).toString('base64url')===cursor,400,invalid);
    lower=match[1];
    requireValue(timingSafeEqual(Buffer.from(match[2]),Buffer.from(sign(lower))),400,invalid);
  }
  // xmin, not the largest id (or xmax): a later id can commit while an earlier
  // writer is still open. No future commit can add rows below this boundary.
  const {rows:[{upper}]}=await client.query('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS upper');
  requireValue(BigInt(lower)<=BigInt(upper),400,invalid);
  const {rows:changes}=await client.query(`SELECT c.id,c.audience,c.assignment_id AS "assignmentId",c.container,c.at
    FROM orientation.changes c
    WHERE c.txid >= $2::xid8 AND c.txid < $3::xid8
      AND (c.audience <> 'read' OR c.person_id=$1)
      AND (
        (c.assignment_id IS NOT NULL AND (
          orientation.assignment_view($1,c.assignment_id) IN ('staff','lead')
          OR (c.audience IN ('shared','progress','thread','read')
            AND orientation.assignment_view($1,c.assignment_id)='self')))
        OR (c.assignment_id IS NULL AND c.audience IN ('channel','read') AND EXISTS (
          SELECT 1 FROM orientation.channels ch WHERE ch.id=c.container AND orientation.channel_member($1,ch.station)))
      ) ORDER BY c.txid,c.id`,[actor.personId,lower,upper]);
  return {changes,cursor:Buffer.from(`1:${upper}:${sign(upper)}`).toString('base64url')};
}

// Channels are materialized from published stations and existing shifts. Their
// membership is derived, never copied from an assignment or a browser session.
async function channels(client,actor,op,input,write){
  const columns=`c.id,c.kind,c.station,c.shift_id AS "shiftId",c.last_seq AS "lastSeq",
    c.last_seq AS "expectedRev",coalesce(r.last_seq,0) AS "readRev",c.last_seq-coalesce(r.last_seq,0) AS unread`;
  if(op==='channels'){
    await client.query(`WITH scope AS MATERIALIZED (SELECT station FROM orientation.channel_scopes($1))
      INSERT INTO orientation.channels(kind,station,shift_id)
      SELECT 'station',p.import_id,NULL::uuid FROM orientation.training_published p JOIN scope ON scope.station=p.import_id
      WHERE NOT p.retired AND NOT EXISTS (SELECT 1 FROM orientation.channels c WHERE c.station=p.import_id)
      UNION ALL
      SELECT 'shift',NULL::text,t.id FROM orientation.training_shifts t
      WHERE NOT EXISTS (SELECT 1 FROM orientation.channels c WHERE c.shift_id=t.id)
        AND EXISTS (SELECT 1 FROM scope WHERE station IS NULL) ON CONFLICT DO NOTHING`,[actor.personId]);
    const {rows}=await client.query(`SELECT ${columns},m.body AS preview FROM orientation.channels c
      JOIN orientation.channel_scopes($1) scope ON scope.station IS NOT DISTINCT FROM c.station
      LEFT JOIN orientation.channel_reads r ON r.channel_id=c.id AND r.person_id=$1
      LEFT JOIN orientation.channel_messages m ON m.channel_id=c.id AND m.seq=c.last_seq
      ORDER BY c.created_at,c.id`,[actor.personId]);
    return {channels:rows,unread:rows.reduce((n,c)=>n+c.unread,0)};
  }
  requireValue(validUuid(input.channelId),404,'Channel not found.');
  const channelId=input.channelId.toLowerCase();
  await client.query(`SELECT id FROM orientation.channels WHERE id=$1 FOR ${write?'UPDATE':'SHARE'}`,[channelId]);
  const {rows:[channel]}=await client.query(`SELECT ${columns} FROM orientation.channels c
    LEFT JOIN orientation.channel_reads r ON r.channel_id=c.id AND r.person_id=$1
    WHERE c.id=$2 AND orientation.channel_member($1,c.station)`,[actor.personId,channelId]);
  requireValue(channel,404,'Channel not found.');
  if(op==='channel')return {channel,messages:(await client.query(`SELECT id,seq,author,body,sent_at AS "sentAt"
    FROM orientation.channel_messages WHERE channel_id=$1 ORDER BY seq`,[channelId])).rows,unread:channel.unread};
  const request=op==='channelSend'?{channelId,body:plain(input.body),expectedRev:input.expectedRev}
    :{channelId,lastSeq:input.lastSeq,expectedRev:input.expectedRev};
  return command(client,{personId:actor.personId,commandId:input.commandId,op,request},async()=>{
    if(op==='channelSend'){
      const counter=await updateAtRev(request.expectedRev,rev=>client.query(`UPDATE orientation.channels SET last_seq=last_seq+1
        WHERE id=$1 AND last_seq=$2 RETURNING last_seq`,[channelId,rev]),async()=>({expectedRev:channel.lastSeq}));
      const {rows:[message]}=await client.query(`INSERT INTO orientation.channel_messages(channel_id,seq,author,body)
        VALUES ($1,$2,$3,$4) RETURNING id,channel_id AS "channelId",seq,author,body,sent_at AS "sentAt"`,
        [channelId,counter.last_seq,actor.personId,request.body]);
      await enqueue(client,'channel',message.id,actor.personId);
      return {message};
    }
    const marker=await updateAtRev(request.expectedRev,async rev=>{
      if(rev!==channel.readRev)return {rowCount:0,rows:[]};
      requireValue(Number.isInteger(request.lastSeq)&&request.lastSeq>=rev&&request.lastSeq<=channel.lastSeq,400,'Choose a message already in this channel.');
      if(request.lastSeq===rev)return {rowCount:1,rows:[{lastSeq:rev}]};
      return client.query(`INSERT INTO orientation.channel_reads(person_id,channel_id,last_seq) VALUES ($1,$2,$3)
        ON CONFLICT (person_id,channel_id) DO UPDATE SET last_seq=excluded.last_seq,read_at=now()
        RETURNING last_seq AS "lastSeq"`,[actor.personId,channelId,request.lastSeq]);
    },async()=>({lastSeq:channel.readRev}));
    return {read:{channelId,lastSeq:marker.lastSeq,expectedRev:marker.lastSeq,unread:channel.lastSeq-marker.lastSeq}};
  });
}
