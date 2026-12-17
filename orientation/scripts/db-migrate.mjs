// npm run db:migrate. Applies pending migrations to the database named by
// ORIENTATION_DATABASE_URL, and only when that database carries an
// orientation.environment row marked staging or test. It never reads the
// DATABASE_URL or POSTGRES_URL fallbacks and never runs in production.
//
// A person marks a new staging database once, by hand, before the first run:
//   CREATE SCHEMA orientation;
//   CREATE TABLE orientation.environment (singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
//     kind text NOT NULL, marked_at timestamptz NOT NULL DEFAULT now());
//   INSERT INTO orientation.environment(kind) VALUES ('staging');
import {migrate} from '../server/migrate.js';
import {runTool} from './tool-database.mjs';

await runTool('Migration',async db=>{
  for(const {id,outcome} of await migrate(db))console.log(`${id}: ${outcome}`);
});
