import {randomBytes} from 'node:crypto';
import {isProduction} from './environment.js';
import {digest,normalize,requireValue} from './values.js';

// Staging-only ops. They exist only when ORIENTATION_STAGING=1 is set outside
// production AND the database carries an orientation.environment row marked
// `staging`. Anywhere else they answer exactly like an op that does not exist.
export const stagingOps={stagingLogin:'POST',sink:'GET'};
const unsupported=[405,'Unsupported request.'];

// Decided from the environment alone, before any database is opened.
export const stagingRequested=(env=process.env)=>!isProduction(env)&&env.ORIENTATION_STAGING==='1';
export async function stagingMarked(db){
  const {rows:[table]}=await db.query("SELECT to_regclass('orientation.environment') IS NOT NULL AS marked");
  if(!table.marked)return false;
  const {rows}=await db.query('SELECT kind FROM orientation.environment');
  return rows.length===1&&rows[0].kind==='staging';
}
export async function requireStaging(db,env=process.env){
  requireValue(stagingRequested(env),...unsupported);
  requireValue(await stagingMarked(db),...unsupported);
}

// Written by `npm run db:seed`. Never part of the numbered migrations, so a
// production database never has these tables.
export const stagingSchema=`CREATE SCHEMA IF NOT EXISTS staging;
CREATE TABLE IF NOT EXISTS staging.role_logins (
  email text PRIMARY KEY REFERENCES orientation.accounts(email),
  label text NOT NULL, role text NOT NULL, summary text NOT NULL DEFAULT '', position integer NOT NULL
);
-- What the fake mail sender would have sent. It holds ids and a link path, never
-- message text, and never a setup token: a link that names one must be redacted.
CREATE TABLE IF NOT EXISTS staging.mail_sink (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  outcome text NOT NULL DEFAULT 'delivered' CHECK(outcome IN ('delivered','failed')),
  template text NOT NULL,
  job_id text NOT NULL,
  audience text NOT NULL,
  recipient_id uuid REFERENCES orientation.people(person_id),
  link_path text NOT NULL CHECK (link_path LIKE '/%'
    AND (position('invite=' in link_path)=0 OR link_path LIKE '%#invite=[redacted]')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template, job_id)
);
ALTER TABLE staging.mail_sink ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT 'delivered' CHECK(outcome IN ('delivered','failed'));`;

// Signs in as one of the seeded staging roles, with no password.
export async function stagingLogin(db,input){
  const email=normalize(input?.email);
  const {rows:[role]}=await db.query(`SELECT r.email FROM staging.role_logins r JOIN orientation.accounts a USING (email)
    WHERE r.email=$1 AND a.active`,[email]);
  requireValue(role,403,'Choose one of the staging roles.');
  const token=randomBytes(32).toString('base64url');
  await db.query("DELETE FROM orientation.sessions WHERE expires<=now()");
  await db.query("INSERT INTO orientation.sessions VALUES ($1,$2,now()+interval '1 day')",[digest(token),role.email]);
  return token;
}

// Pure. A link as the sink stores it: the path only, with any setup token replaced.
// The token travels in the fragment, so everything after `invite=` goes.
export function redactLink(link){
  const url=new URL(link,'https://staging.example.invalid');
  const fragment=url.hash.includes('invite=')?'#invite=[redacted]':'';
  return url.pathname+fragment;
}

// Records one would-be message. A replay of the same job records nothing.
export async function recordSink(db,{template,jobId,audience,recipientId=null,link,outcome='delivered'}){
  const result=await db.query(`INSERT INTO staging.mail_sink(template,job_id,audience,recipient_id,link_path,outcome)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (template,job_id) DO UPDATE SET outcome=EXCLUDED.outcome
    WHERE mail_sink.outcome='failed' AND EXCLUDED.outcome='delivered'`,[template,jobId,audience,recipientId,redactLink(link),outcome]);
  return result.rowCount;
}

export async function roleLogins(db){
  const {rows}=await db.query(`SELECT r.email,r.label,r.summary,a.display_name AS name FROM staging.role_logins r
    JOIN orientation.accounts a USING (email) WHERE a.active ORDER BY r.position,r.email`);
  return rows;
}

export async function sinkEntries(db){
  const {rows}=await db.query(`SELECT id::text,template,job_id AS "jobId",audience,recipient_id AS "recipientId",
      link_path AS "linkPath",recorded_at AS "recordedAt"
    FROM staging.mail_sink ORDER BY id DESC LIMIT 100`);
  return {entries:rows};
}
