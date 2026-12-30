import {ensureSignupSchema} from './signup.js';
import {requireValue,validUuid} from './values.js';

// Only the private mail worker can obtain jobs. Applicant details stay in Records.
export async function signupAlertMail(db,input) {
  await ensureSignupSchema(db);
  if(input.action==='listSignupAlerts'){
    const {rows}=await db.query(`SELECT id FROM orientation.signup_requests
      WHERE status='pending' AND notified_at IS NULL ORDER BY requested_at,id LIMIT 25`);
    return {ids:rows.map(row=>row.id)};
  }
  requireValue(validUuid(input.id),400,'Invalid signup notification.');
  if(input.action==='signupAlertSent'){
    const result=await db.query(`UPDATE orientation.signup_requests
      SET notified_at=coalesce(notified_at,now()) WHERE id=$1 RETURNING id`,[input.id]);
    requireValue(result.rowCount,404,'Signup notification not found.');
    return {ok:true};
  }
  requireValue(input.action==='prepareSignupAlert',400,'Invalid notification action.');
  const {rows}=await db.query(`SELECT id FROM orientation.signup_requests
    WHERE id=$1 AND status='pending' AND notified_at IS NULL`,[input.id]);
  return {alert:rows.length?{id:rows[0].id}:null};
}
