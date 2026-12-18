// Runs a staging step with the settings `npm run staging:up` wrote, and nothing
// else: it refuses to start beside DATABASE_URL, POSTGRES_URL or VERCEL_ENV.
//   node staging/with-env.mjs migrate|seed|start
import {loadStagingEnv} from './up.mjs';

const steps={
  migrate:()=>import('../orientation/scripts/db-migrate.mjs'),
  seed:()=>import('../orientation/scripts/db-seed.mjs'),
  start:async()=>(await import('./server.mjs')).main(),
};
const step=steps[process.argv[2]];
if(!step){console.error('Choose migrate, seed or start.');process.exit(1)}
try{
  await loadStagingEnv();
}catch(error){
  console.error(error.code==='ORIENTATION_ENVIRONMENT'?error.message:`Staging settings failed to load: ${error.code||error.name}`);
  process.exit(1);
}
await step();
