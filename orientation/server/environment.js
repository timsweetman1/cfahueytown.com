// Outside production the database must be named explicitly. A Preview build that
// inherited DATABASE_URL or POSTGRES_URL from a storage integration could otherwise
// reach the production database and create schema there on its first request.
const fallbacks=['DATABASE_URL','POSTGRES_URL'];
function refuse(message){const error=new Error(message);error.code='ORIENTATION_ENVIRONMENT';throw error}
export const isProduction=env=>env.VERCEL_ENV==='production';
export function databaseUrl(env=process.env){
  if(isProduction(env))return env.ORIENTATION_DATABASE_URL||env.DATABASE_URL||env.POSTGRES_URL||refuse('Orientation database is not configured');
  if(env.ORIENTATION_DATABASE_URL)return env.ORIENTATION_DATABASE_URL;
  const inherited=fallbacks.filter(name=>env[name]);
  refuse(inherited.length
    ?`Outside production, set ORIENTATION_DATABASE_URL. ${inherited.join(' and ')} ${inherited.length>1?'are':'is'} never used as a fallback here.`
    :'Set ORIENTATION_DATABASE_URL to a staging or test database.');
}
// Database tools (migrate, seed) never fall back and never run in production.
export function toolDatabaseUrl(env=process.env){
  if(isProduction(env))refuse('Database tools do not run in production.');
  return databaseUrl(env);
}
// The marker a person or a test helper writes into a disposable database. Tools
// refuse any database without it, so a mistyped URL cannot migrate or seed production.
export const markerTable=`CREATE SCHEMA IF NOT EXISTS orientation;
CREATE TABLE IF NOT EXISTS orientation.environment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  kind text NOT NULL, marked_at timestamptz NOT NULL DEFAULT now()
)`;
export async function requireDisposable(db){
  const {rows:[table]}=await db.query("SELECT to_regclass('orientation.environment') IS NOT NULL AS marked");
  if(!table.marked)refuse('This database has no orientation.environment marker. Database tools only run on databases marked staging or test.');
  const {rows}=await db.query('SELECT kind FROM orientation.environment');
  if(rows.length!==1||!['staging','test'].includes(rows[0].kind))refuse('This database is not marked staging or test. Database tools only run on disposable databases.');
  return rows[0].kind;
}
