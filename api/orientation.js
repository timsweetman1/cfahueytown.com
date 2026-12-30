import {readShiftPlan} from '../orientation/server/shift-plan.js';
import {ownerRead} from '../orientation/server/owner.js';
import {adminRead} from '../orientation/server/admin.js';
import {authorizeNotifier,completionAlerts,invitationMail,dispatchInvitation} from '../orientation/server/alerts.js';
import {database} from '../orientation/server/store.js';
import {sessionAccess,activate,digest,limit,login,manage,normalize,requireValue} from '../orientation/server/accounts.js';
import {requireCapability} from '../orientation/server/access.js';
import {grants} from '../orientation/server/grants.js';
import {identity} from '../orientation/server/identity.js';
import {people} from '../orientation/server/people.js';
import {canReviewSignups,requestAccess,reviewSignup,signupRequests} from '../orientation/server/signup.js';
import {signupAlertMail} from '../orientation/server/signup-notification.js';
import {requestPasswordReset} from '../orientation/server/password-recovery.js';
import {currentCycle,history,recertify,roster,evidence} from '../orientation/server/cycles.js';
import {baseline,config,course,fetchBytes,importFile,progress,released,version,total} from '../orientation/server/course.js';
import {requireStaging,sinkEntries,stagingLogin,stagingOps,stagingRequested} from '../orientation/server/staging.js';
import {pinnedVersion,versionedCourse,versionedProgress} from '../orientation/server/course-versions.js';
import {managerCoursePreview,publishedPreviewVersion} from '../orientation/server/course-preview.js';
import {previewMedia,versionedMedia} from '../orientation/server/media.js';
import {mediaStore} from '../orientation/server/media-store.js';
import {training,trainingOps} from '../orientation/server/training.js';
const cookieName='__Host-hueytown-orientation';
const cookie=(token='')=>cookieName+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+(token?604800:0);
function send(res,status,data){return res.status(status).json(data)}
const managerOnly='Manager sign-in required.';
async function courseFor(db,user,access){
  const owner=access.capabilities.has('roster.read');
  const pin=await pinnedVersion(db,user.email);
  if(pin)return {...await versionedCourse(db,user.email,pin),owner};
  const [result,round]=await Promise.all([course(db),currentCycle(db,user.email,version)]);
  const initial=await baseline(db,user.email,round.cycleKey);
  const signoff=initial===total?await evidence(db,user.email,round.cycleKey,total):null;
  return {...result.public,...round,version,initial,signoff,owner};
}
// `getStore` returns the private media store, or null where none is configured.
export async function handle(req,res,getDb=database,getStore=mediaStore){
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Vary','Cookie');
  try {
    const op=req.query.op,method=req.method;
    const allowed={owner:'GET',admin:'GET',state:'GET',requestAccess:'POST',requestPasswordReset:'POST',signupRequests:'GET',reviewSignup:'POST',login:'POST',activate:'POST',logout:'POST',course:'GET',media:'GET',previewCourse:'GET',previewMedia:'GET',progress:'POST',roster:'GET',people:'POST',manage:'POST',import:'POST',alerts:'POST',grants:'POST',identity:'POST',...trainingOps,
      // Outside a staging run these ops do not exist, and answer like any unknown op.
      ...(stagingRequested()?stagingOps:{})};
    requireValue(Object.hasOwn(allowed,op)&&allowed[op]===method,405,'Unsupported request.');
    if(method==='POST'){
      const host=req.headers.host;
      if(op!=='alerts')requireValue(req.headers.origin==='https://'+host,403,'Open the Hueytown orientation page to continue.');
      requireValue((req.headers['content-type']||'').startsWith('application/json'),415,'JSON required.');
    }
    const input=method==='POST'?(typeof req.body==='string'?JSON.parse(req.body):req.body)||{}:{};
    const token=(req.headers.cookie||'').split(';').map(c=>c.trim()).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1);
    if(op==='state'&&!token)return send(res,200,{user:null});
    if(op==='alerts'){
      const workerKey=authorizeNotifier(req.headers.authorization);
      const db=await getDb();
      if(['listSignupAlerts','prepareSignupAlert','signupAlertSent'].includes(input.action))
        return send(res,200,await signupAlertMail(db,input));
      return send(res,200,['list','sent'].includes(input.action)
        ?await completionAlerts(db,input):await invitationMail(db,input,workerKey));
    }
    const db=await getDb();
    if(op==='import'){
      requireValue(typeof input.name==='string'&&typeof input.bytes==='string'&&input.bytes.length<=3000000,400,'Invalid file.');
      await importFile(db,input.token,input.name,Buffer.from(input.bytes,'base64'));
      return send(res,200,{ok:true});
    }
    // Before any session check, so a staging op on a non-staging database answers like no op at all.
    if(Object.hasOwn(stagingOps,op))await requireStaging(db);
    if(op==='stagingLogin'){
      res.setHeader('Set-Cookie',cookie(await stagingLogin(db,input)));
      return send(res,200,{ok:true});
    }
    if(op==='login'||op==='activate'||op==='requestAccess'||op==='requestPasswordReset'){
      const ip=String(req.headers['x-vercel-forwarded-for']||req.headers['x-real-ip']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
      if(op==='requestPasswordReset'){
        await limit(db,'reset-ip:'+ip,35);
        await limit(db,'reset-total',120);
        await limit(db,'reset-address:'+normalize(input.email),5);
        const job=await requestPasswordReset(db,input,config);
        // The visitor gets the same result before the mailer's network work.
        // The scheduled sender can pick up a job if the immediate wake fails.
        send(res,200,{ok:true});
        if(job){
          if(job.bootstrap)console.info('Queued initial manager password setup');
          await dispatchInvitation(db,job,{recovery:true});
        }
        return;
      }
      if(op==='requestAccess'){
        // Allow a new-hire class to share restaurant Wi-Fi while limiting
        // both single-source submissions and floods from many addresses.
        await limit(db,'signup-ip:'+ip,35);
        await limit(db,'signup-total',120);
        await requestAccess(db,input,config);
        return send(res,200,{ok:true});
      }
      await limit(db,'ip:'+ip,100);
      await limit(db,'email:'+op+':'+normalize(input.email),15);
      const session=op==='login'?await login(db,input,config):await activate(db,input,config);
      res.setHeader('Set-Cookie',cookie(session));
      return send(res,200,{ok:true});
    }
    if(op==='logout'){
      if(token)await db.query('DELETE FROM orientation.sessions WHERE token_hash=$1',[digest(token)]);
      res.setHeader('Set-Cookie',cookie());
      return send(res,200,{ok:true});
    }
    const {user,access=null}=await sessionAccess(db,token);
    // A learner's state names no staff route and carries no staff counts.
    if(op==='state'){
      const session=access&&{email:user.email,manager:access.capabilities.has('roster.read'),
        capabilities:[...access.capabilities].sort(),home:access.home,
        ...(canReviewSignups(user,access)?{canReviewSignups:true}:{})};
      // Only the course and learner landing routes opt in. Keep the normal
      // state response small and never include a media link or an answer key.
      const open=req.query.open;
      const learner=session&&!session.manager&&!access.capabilities.has('training.observe')&&!access.capabilities.has('training.lead');
      if(session&&(open==='course'||(open==='start'&&learner))){
        const [material,profile]=await Promise.all([
          courseFor(db,user,access),
          db.query('SELECT display_name FROM orientation.accounts WHERE email=$1',[user.email])
        ]);
        return send(res,200,{user:session,course:{
          ...material,displayName:profile.rows[0]?.display_name||undefined,
          shiftPlan:readShiftPlan(process.env.ORIENTATION_SHIFT_PLAN)
        }});
      }
      return send(res,200,{user:session});
    }
    requireValue(access,401,'Sign in to continue.');
    if(op==='previewCourse'||op==='previewMedia'){
      requireCapability(access,'roster.read',managerOnly);
      requireValue(user.manager,403,managerOnly);
      if(op==='previewCourse')return send(res,200,await managerCoursePreview(db));
    }
    if(op==='signupRequests'||op==='reviewSignup'){
      requireValue(canReviewSignups(user,access),403,'You do not have access to review signup requests.');
      if(op==='signupRequests')return send(res,200,await signupRequests(db,user,{summary:req.query.summary==='1'}));
      const {invitation,...result}=await reviewSignup(db,user,input,config);
      if(invitation)result.delivery=(await dispatchInvitation(db,invitation)).status;
      return send(res,200,result);
    }
    // Station training. GET ops read their parameters from the query string.
    if(Object.hasOwn(trainingOps,op))return send(res,200,await training(db,user,access,op,method==='GET'?req.query:input));
    if(op==='owner')return send(res,200,await ownerRead(db,user,access,req.query));
    if(op==='admin')return send(res,200,await adminRead(db,access,req.query));
    if(op==='sink'){
      requireCapability(access,'roster.read',managerOnly);
      return send(res,200,await sinkEntries(db));
    }
    if(op==='grants'){
      requireCapability(access,'grants.staff','You do not have access to change this.');
      return send(res,200,await grants(db,user,input));
    }
    if(op==='identity'){
      requireCapability(access,'identity.update','Only an owner can change someone\'s sign-in address.');
      return send(res,200,await identity(db,user,input,config));
    }
    if(op==='roster'||op==='manage'||op==='people'){
      const reads=op==='roster'||input.action==='history';
      requireCapability(access,reads?'roster.read':'roster.write',managerOnly);
      requireValue(user.manager,403,managerOnly);
      if(op==='roster')return send(res,200,{rows:await roster(db,version,total),total});
      if(op==='people'){
        if(input.action==='history')return send(res,200,await history(db,input,version,total));
        if(input.action==='recertify')return send(res,200,await recertify(db,user,input,{version,total,config}));
        return send(res,200,await people(db,user,input,config));
      }
      // Only individual mailbox addresses can be grant targets.
      requireValue(!/[,;<>\s]/.test(normalize(input.email)),400,'Enter one learner email address.');
      const job=await manage(db,user,input,config);
      return send(res,200,job.id?await dispatchInvitation(db,job):job);
    }
    // A learner pinned to a newer version takes it; everyone else takes 2026-11-16.1 exactly as before.
    if(op==='course')return send(res,200,await courseFor(db,user,access));
    const pin=['progress','media'].includes(op)?await pinnedVersion(db,user.email):null;
    if(op==='progress'&&pin)return send(res,200,await versionedProgress(db,user.email,pin,input));
    if(op==='previewMedia'||(op==='media'&&req.query.version!==undefined)){
      const media=op==='previewMedia'
        ?await previewMedia(db,await publishedPreviewVersion(db),req.query,await getStore())
        :await versionedMedia(db,user.email,pin,req.query,await getStore());
      if(media.json)return send(res,200,media.json);
      res.setHeader('Content-Type',media.type);res.setHeader('Content-Length',media.bytes.length);
      return res.status(200).end(media.bytes);
    }
    if(op==='progress')return send(res,200,await progress(db,user.email,input));
    const file=req.query.file;
    requireValue(typeof file==='string'&&/^slide-(0[1-9]|[1-3][0-9]|4[0-2])\.(mp3|webp)$/.test(file),404,'File unavailable.');
    requireValue(await released(db),503,'Course is being prepared.');
    const bytes=await fetchBytes(db,file);
    res.setHeader('Content-Type',file.endsWith('.mp3')?'audio/mpeg':'image/webp');
    res.setHeader('Accept-Ranges','bytes');
    if(req.headers.range){
      const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      const start=range?.[1]?Number(range[1]):Math.max(0,bytes.length-Number(range?.[2]||0));
      const end=range?.[1]&&range[2]?Math.min(Number(range[2]),bytes.length-1):bytes.length-1;
      if(!range||start>end||start>=bytes.length){res.setHeader('Content-Range','bytes */'+bytes.length);return res.status(416).end()}
      res.setHeader('Content-Range',`bytes ${start}-${end}/${bytes.length}`);res.setHeader('Content-Length',end-start+1);
      return res.status(206).end(bytes.subarray(start,end+1));
    }
    res.setHeader('Content-Length',bytes.length);return res.status(200).end(bytes);
  } catch(error) {
    if(!error.status)console.error('Orientation request failed',error.code||error.name);
    // A stale write (409) also says what is there now, so the client can keep the draft.
    return send(res,error.status||503,{error:error.status?error.message:'Orientation is temporarily unavailable. Please try again shortly.',
      ...(error.status&&error.detail)});
  }
}
export default handle;
