// npm run db:migrate:production -- --confirm-host=<host>
//
// The one-off production migration. It applies the same migration list as
// `npm run db:migrate` to ORIENTATION_PRODUCTION_DATABASE_URL, which carries no
// staging or test marker, so it needs --confirm-host repeating that URL's host.
// It refuses inside Vercel and prints migration ids and outcomes only. Rerunning
// it applies nothing new. db:migrate and db:seed are unchanged and still refuse
// any database that is not marked staging or test.
import {migrate} from '../server/migrate.js';
import {runProductionTool} from './production-database.mjs';

await runProductionTool('Production migration',async({target,connect})=>{
  for(const {id,outcome} of await migrate(connect(),{production:target}))console.log(`${id}: ${outcome}`);
});
