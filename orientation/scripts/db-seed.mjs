// npm run db:seed. Writes the synthetic staging people, grants, role logins and
// course to the database named by ORIENTATION_DATABASE_URL, and only when that
// database is marked staging or test (the same guarded runner as db:migrate).
// Running it again writes nothing new. When ORIENTATION_STAGING_OBJECTS names a
// directory outside the checkout, generated captions and clips go there too.
import {localObjectStore} from '../server/object-store.js';
import {seed} from '../../staging/seed.mjs';
import {requireOutsideCheckout} from '../../staging/paths.mjs';
import {runTool} from './tool-database.mjs';

await runTool('Seed',async db=>{
  const objects=process.env.ORIENTATION_STAGING_OBJECTS;
  const store=objects?localObjectStore({root:requireOutsideCheckout(objects,'ORIENTATION_STAGING_OBJECTS'),
    signingKey:process.env.ORIENTATION_STAGING_SIGNING_KEY}):null;
  const result=await seed(db,{store,log:message=>console.log(message)});
  const {objects:media,video,...rows}=result;
  console.log('Rows written: '+Object.entries(rows).map(([name,n])=>`${name} ${n}`).join(', '));
  if(media)console.log(`Objects written: captions ${media.captionsWritten}, clips ${media.clipsWritten}${media.clipsSkipped?' (clips skipped)':''}`);
  if(video)console.log(`Synthetic video course: rows ${video.written}, clips ${video.clipsWritten}, learners pinned ${video.pinned}`);
});
