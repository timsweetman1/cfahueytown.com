// Shifts in America/Chicago. A shift belongs to the local business date it
// starts on, so an overnight shift belongs to its start date. Its instants are
// computed once, in SQL, from the local wall times and stored in UTC. A wall time
// that does not exist (spring forward) moves an hour later; one that happens
// twice (fall back) is read as standard time, as Postgres reads both.
import {latestOrder} from './training-rules.js';
import {requireValue} from './values.js';

export const zone='America/Chicago';
const wallTime=/^([01]\d|2[0-3]):[0-5]\d$/;
const shiftLabel=/^[a-z0-9][a-z0-9-]{0,31}$/;
const isoDate=/^\d{4}-\d{2}-\d{2}$/;

// Pure: whether an ISO date names a real calendar day. Date.parse rolls
// 2027-02-30 over into March and rejects month 13, so the date must parse and
// read back unchanged.
function realDate(value){
  if(typeof value!=='string'||!isoDate.test(value))return false;
  const ms=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value;
}

// Pure: validates a shift request.
export function shiftRequest({businessDate,label,start,end}){
  requireValue(realDate(businessDate),400,'Choose the shift\'s date.');
  requireValue(typeof label==='string'&&shiftLabel.test(label),400,'Name the shift with lower-case letters, digits and dashes.');
  requireValue(wallTime.test(start||'')&&wallTime.test(end||'')&&start!==end,400,'Choose a start and end time as HH:MM.');
  return {businessDate,label,start,end};
}

// The UTC instants for local wall times on a business date. An end at or before
// the start is on the next local day.
const instants=`SELECT ($1::date + $2::time) AT TIME ZONE '${zone}' AS starts_at,
  ((CASE WHEN $3::time <= $2::time THEN $1::date + 1 ELSE $1::date END) + $3::time) AT TIME ZONE '${zone}' AS ends_at`;
// Qualified with a table alias where the computed instants are joined in, so the
// names never collide with `i.starts_at` and `i.ends_at`.
const columnsOf=(t='')=>`${t}id,${t}business_date::text AS "businessDate",${t}label,${t}starts_at AS "startsAt",${t}ends_at AS "endsAt"`;
const columns=columnsOf();

// Idempotent: the same date, label and times give back the same shift. The same
// date and label with other times is refused.
export async function ensureShift(client,input){
  const s=shiftRequest(input);
  const {rows:[made]}=await client.query(`INSERT INTO orientation.training_shifts(business_date,label,starts_at,ends_at)
    SELECT $1::date,$4,i.starts_at,i.ends_at FROM (${instants}) i
    ON CONFLICT (business_date,label) DO NOTHING RETURNING ${columns}`,[s.businessDate,s.start,s.end,s.label]);
  if(made)return {shift:made,written:1};
  const {rows:[existing]}=await client.query(`SELECT ${columnsOf('t.')},(t.starts_at,t.ends_at)=(i.starts_at,i.ends_at) AS same
    FROM orientation.training_shifts t,(${instants}) i WHERE t.business_date=$1::date AND t.label=$4`,
    [s.businessDate,s.start,s.end,s.label]);
  requireValue(existing?.same,409,'That shift already exists on that date with different times.');
  const {same,...shift}=existing;
  return {shift,written:0};
}

// Both parts of Today and Coverage use the same instant and snapshot.
export async function shiftWindow(client,at=new Date()){
  const {rows}=await client.query(`(SELECT ${columns} FROM orientation.training_shifts
      WHERE starts_at<=$1 AND ends_at>$1)
    UNION ALL (SELECT ${columns} FROM orientation.training_shifts
      WHERE starts_at>$1 ORDER BY starts_at,label LIMIT 1)
    ORDER BY "startsAt",label`,[at]);
  const next=rows.at(-1)?.startsAt>at?rows.pop():null;
  return {shift:rows,next};
}

// Shifts under way at an instant (there can be more than one).
export async function shiftsAt(client,at=new Date()){
  return (await client.query(`SELECT ${columns} FROM orientation.training_shifts
    WHERE starts_at<=$1 AND ends_at>$1 ORDER BY starts_at,label`,[at])).rows;
}
// The first shift that starts after an instant: what "due next shift" points to.
export async function nextShift(client,after=new Date()){
  return (await client.query(`SELECT ${columns} FROM orientation.training_shifts
    WHERE starts_at>$1 ORDER BY starts_at,label LIMIT 1`,[after])).rows[0]||null;
}

// Follow-ups due on shifts that start in [from, to): the latest effective
// observation of a step, below level 3, pointing at that shift. Scanning
// back-to-back windows finds each follow-up exactly once, whatever the clocks do.
export async function remindersBetween(client,from,to){
  return (await client.query(`SELECT o.assignment_id AS "assignmentId",o.step,o.id AS "observationId",
      t.id AS "shiftId",t.business_date::text AS "businessDate",t.starts_at AS "startsAt"
    FROM (SELECT DISTINCT ON (assignment_id,step) * FROM orientation.training_effective_observations
      ORDER BY assignment_id,step,${latestOrder}) o
    JOIN orientation.training_shifts t ON t.id=o.due_shift
    WHERE o.level<3 AND t.starts_at>=$1 AND t.starts_at<$2 ORDER BY t.starts_at,o.assignment_id,o.step`,[from,to])).rows;
}
