// A fresh, in-memory synthetic database; never reads a configured database URL.
import {memoryDatabase,markDisposable} from '../tests/support/disposable.mjs';
import {migrate} from '../server/migrate.js';
import {seed} from '../../staging/seed.mjs';
import {createStagingServer} from '../../staging/server.mjs';
import {learnerFixture} from './learner-fixture.mjs';
import {blockOutbound} from '../../staging/network-guard.mjs';
process.env.ORIENTATION_STAGING='1';
blockOutbound();
const db=await memoryDatabase();
await markDisposable(db,'staging');
await migrate(db);
await seed(db,{training:false});
const fixture=await learnerFixture(db);
const {server}=createStagingServer({getDb:async()=>db,store:fixture.store,mailIntervalMs:0});
const [handle]=server.listeners('request');
server.removeAllListeners('request');
server.on('request',async(req,res)=>{
 try{if(!await fixture.route(req,res))handle(req,res)}catch(error){console.error(error);res.statusCode=500;res.end('{}')}
});
server.listen(8796,'127.0.0.1');
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{
  server.close(async()=>{await db.close();await fixture.cleanup();process.exit(0)});
  server.closeAllConnections();
});
