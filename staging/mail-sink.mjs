// The staging stand-in for the restaurant's Apps Script mail worker. It speaks
// the same worker contract (list, prepare, mark sent) with staging's own synthetic
// key, and where the real worker would send an email it writes one sink row.
// It never sends anything and never opens a network connection.
import {authorizeNotifier,invitationMail} from '../orientation/server/alerts.js';
import {recordSink} from '../orientation/server/staging.js';

export const inviteTemplate='learner-invite';

// Pure: the link the real worker puts in the email, relative to the site.
export const inviteLink=token=>'/orientation/activate#invite='+token;

// Delivers every pending invitation to the sink. Returns how many were recorded.
export async function deliverPending(db,{workerKey,env=process.env,onDelivery=()=>{}}){
  // The same check the alerts op makes, so a wrong key fails here as it would there.
  const key=authorizeNotifier('Bearer '+workerKey,env);
  const {ids}=await invitationMail(db,{action:'listInvitations'},key);
  let recorded=0;
  for(const id of ids){
    const {invitation}=await invitationMail(db,{action:'prepareInvitation',id},key);
    if(!invitation)continue;
    const {rows:[person]}=await db.query(
      'SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[invitation.email]);
    try{await onDelivery({id,email:invitation.email,link:inviteLink(invitation.token)})}
    catch(error){await recordSink(db,{template:inviteTemplate,jobId:id,audience:'learner',recipientId:person?.person_id??null,link:inviteLink(invitation.token),outcome:'failed'});throw error}
    recorded+=await recordSink(db,{template:inviteTemplate,jobId:id,audience:'learner',
      recipientId:person?.person_id??null,link:inviteLink(invitation.token)});
    await invitationMail(db,{action:'invitationSent',id},key);
  }
  return recorded;
}
