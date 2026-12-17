// A fresh, in-memory synthetic database; never reads a configured database URL.
import {memoryDatabase,markDisposable} from '../tests/support/disposable.mjs';
import {migrate} from '../server/migrate.js';
import {seed} from '../../staging/seed.mjs';
import {createStagingServer} from '../../staging/server.mjs';
import {blockOutbound} from '../../staging/network-guard.mjs';
process.env.ORIENTATION_STAGING='1';
blockOutbound();
const db=await memoryDatabase();
await markDisposable(db,'staging');
await migrate(db);
await seed(db,{training:false});
const {server}=createStagingServer({getDb:async()=>db,mailIntervalMs:0});
server.listen(8796,'127.0.0.1');
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{
  server.close(async()=>{await db.close();process.exit(0)});
  server.closeAllConnections();
});
