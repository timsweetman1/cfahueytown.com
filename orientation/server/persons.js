// Whether `npm run db:migrate` has added people, grants and the command ledger
// (orientation.commands is the last D1 table). Until it has, every query runs
// exactly the SQL it ran before. A yes is remembered for good. A no is
// remembered for ten seconds, so an unmigrated database pays one catalog lookup
// per connection per ten seconds and a migration run elsewhere is picked up soon
// after. A migration run in this process is picked up at once.
const known=new WeakMap();
const recheckAfter=10000;
let generation=0;
export async function hasPeople(db){
  const cached=known.get(db);
  if(cached&&(cached.ready||(cached.generation===generation&&Date.now()-cached.at<recheckAfter)))return cached.ready;
  const {rows:[row]}=await db.query("SELECT to_regclass('orientation.commands') IS NOT NULL AS ready");
  known.set(db,{ready:row.ready,at:Date.now(),generation});
  return row.ready;
}
export function forgetSchema(){generation++}

// SQL condition: `column` holds an address whose course records belong to whoever
// signs in as `address` now. After a login change that includes the person's
// earlier address, so their progress, receipts and cycles stay with them.
export const ownedBy=(people,column,address)=>people
  ?`${column}=ANY(orientation.person_emails(${address}))`
  :`${column}=${address}`;
// SQL expression: when the person signing in as `address` first had an account.
// A login change makes a new account row, but the person's start date stays.
export const personSince=(people,address,fallback)=>people
  ?`coalesce((SELECT pp.created_at FROM orientation.logins pl JOIN orientation.people pp USING (person_id)
      WHERE pl.email=${address} AND pl.valid_until IS NULL),${fallback})`
  :fallback;
