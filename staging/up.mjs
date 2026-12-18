// `npm run staging:up`: a private Postgres 16 cluster for staging, its database
// marked `staging`, and an env file of synthetic keys. Everything lives in the
// staging home, outside the checkout. The cluster listens on a Unix socket only,
// so nothing off this machine can reach it. Safe to run again: each step checks
// what is already there.
import {execFile} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {chmod,mkdir,readFile,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import pg from 'pg';
import {markNewDatabase,requireDisposable} from '../orientation/server/environment.js';
import {requireOutsideCheckout} from './paths.mjs';

const run=promisify(execFile);
export const databaseName='orientation_staging';
export const roleName='orientation';
const defaultPort=5433;

function refuse(message){throw Object.assign(new Error(message),{code:'ORIENTATION_ENVIRONMENT'})}

export function stagingHome(env=process.env){
  return requireOutsideCheckout(env.ORIENTATION_STAGING_HOME||join(homedir(),'.hueytown-staging'),'ORIENTATION_STAGING_HOME');
}
const paths=home=>({data:join(home,'postgres'),socket:join(home,'run'),log:join(home,'postgres.log'),
  objects:join(home,'objects'),envFile:join(home,'staging.env')});

// Pure: a connection string for the cluster's socket. No password: the socket
// accepts only local connections from this machine's user.
export const socketUrl=(socket,port,database=databaseName)=>
  `postgresql://${roleName}@/${database}?host=${encodeURIComponent(socket)}&port=${port}`;

// Pure: KEY=value lines, as written by ensureEnvFile. Blank lines and # comments are skipped.
export function parseEnvFile(text){
  return Object.fromEntries(text.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'))
    .map(line=>{const at=line.indexOf('=');return [line.slice(0,at),line.slice(at+1)]}));
}

async function pgBin(env){
  const dir=env.ORIENTATION_STAGING_PG_BIN||'/usr/lib/postgresql/16/bin';
  if(!existsSync(join(dir,'pg_ctl')))refuse(`Postgres 16 was not found in ${dir}. Install postgresql-16, or set ORIENTATION_STAGING_PG_BIN.`);
  const {stdout}=await run(join(dir,'postgres'),['--version']);
  if(!/\b16\.\d+/.test(stdout))refuse(`Staging needs Postgres 16. ${dir} has ${stdout.trim()}.`);
  return dir;
}

async function ensureCluster(bin,{data,socket,log},port){
  await mkdir(socket,{recursive:true});
  if(!existsSync(join(data,'PG_VERSION'))){
    await run(join(bin,'initdb'),['-D',data,'-U',roleName,'--auth-local=trust','--auth-host=reject','-E','UTF8','--no-instructions']);
  }
  const status=await run(join(bin,'pg_ctl'),['-D',data,'status']).then(()=>'running',error=>{
    // pg_ctl status exits 3 when the server is stopped.
    if(error.code===3)return 'stopped';throw error;
  });
  if(status==='stopped'){
    await run(join(bin,'pg_ctl'),['-D',data,'-l',log,'-w','-t','30','start','-o',
      `-c listen_addresses='' -c unix_socket_directories='${socket}' -c port=${port} -c timezone=UTC`]);
  }
}

async function ensureDatabase(socket,port){
  const admin=new pg.Client({connectionString:socketUrl(socket,port,'postgres')});
  await admin.connect();
  try{
    const {rows}=await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[databaseName]);
    if(!rows.length)await admin.query(`CREATE DATABASE ${databaseName}`);
    return !rows.length;
  }finally{await admin.end()}
}

// A database this script just created is marked staging. One it did not create
// must already carry the marker; it is never marked after the fact.
async function ensureMarker(url,created){
  const pool=new pg.Pool({connectionString:url,max:1});
  try{return created?await markNewDatabase(pool,'staging'):await requireDisposable(pool)}
  finally{await pool.end()}
}

export async function ensureEnvFile(file,values){
  const existing=existsSync(file)?parseEnvFile(await readFile(file,'utf8')):{};
  const workerKey=existing.ORIENTATION_STAGING_WORKER_KEY||(randomUUID()+randomUUID());
  const env={
    ORIENTATION_STAGING:'1',
    ORIENTATION_STAGING_REVIEW_PASSCODE:existing.ORIENTATION_STAGING_REVIEW_PASSCODE||randomBytes(6).toString('hex').match(/.{4}/g).join('-'),
    ORIENTATION_DATABASE_URL:values.url,
    ORIENTATION_STAGING_OBJECTS:values.objects,
    ORIENTATION_STAGING_SIGNING_KEY:existing.ORIENTATION_STAGING_SIGNING_KEY||randomBytes(32).toString('base64url'),
    ORIENTATION_STAGING_WORKER_KEY:workerKey,
    ORIENTATION_WORKER_FINGERPRINT:createHash('sha256').update(workerKey).digest('hex'),
  };
  if(existsSync(file))await chmod(file,0o600);
  await writeFile(file,'# Staging only. Synthetic keys for a local database. Never copy these anywhere else.\n'+
    Object.entries(env).map(([key,value])=>`${key}=${value}`).join('\n')+'\n',{mode:0o600});
  await chmod(file,0o600);
  return env;
}

export async function stagingUp(env=process.env){
  if(env.VERCEL_ENV==='production')refuse('Staging never runs in production.');
  const home=stagingHome(env);
  const where=paths(home);
  const port=Number(env.ORIENTATION_STAGING_PG_PORT||defaultPort);
  await mkdir(home,{recursive:true,mode:0o700});
  const bin=await pgBin(env);
  await ensureCluster(bin,where,port);
  const created=await ensureDatabase(where.socket,port);
  const url=socketUrl(where.socket,port);
  const kind=await ensureMarker(url,created);
  if(kind!=='staging')refuse('The staging database is marked test, not staging. Choose a new ORIENTATION_STAGING_HOME.');
  await mkdir(where.objects,{recursive:true});
  const values=await ensureEnvFile(where.envFile,{url,objects:where.objects});
  return {home,envFile:where.envFile,created,env:values};
}

// Puts the staging env file into process.env, refusing to run beside any
// variable that could point the server somewhere else.
export async function loadStagingEnv(env=process.env){
  const file=paths(stagingHome(env)).envFile;
  if(!existsSync(file))refuse('Run npm run staging:up first.');
  const inherited=['DATABASE_URL','POSTGRES_URL','VERCEL_ENV'].filter(name=>env[name]);
  if(inherited.length)refuse(`Unset ${inherited.join(' and ')} before running staging.`);
  const values=parseEnvFile(await readFile(file,'utf8'));
  Object.assign(env,values);
  return values;
}

if(import.meta.url===pathToFileURL(process.argv[1]).href){
  stagingUp().then(({home,envFile,created})=>{
    console.log(`Staging database ${created?'created and marked staging':'is running and marked staging'}.`);
    console.log(`Staging home: ${home}`);
    // The file holds synthetic keys; only its path is printed, never its values.
    console.log(`Settings: ${envFile}`);
  },error=>{
    console.error(error.code==='ORIENTATION_ENVIRONMENT'?error.message:`Staging setup failed: ${error.code||error.name}`);
    process.exitCode=1;
  });
}
