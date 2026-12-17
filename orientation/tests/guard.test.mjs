import {test} from 'node:test';
import assert from 'node:assert/strict';
import {databaseUrl,toolDatabaseUrl,requireDisposable} from '../server/environment.js';
import {memoryDatabase,markDisposable} from './support/disposable.mjs';

const staging='postgres://staging.example.invalid/orientation';
const other='postgres://other.example.invalid/orientation';
const refused={code:'ORIENTATION_ENVIRONMENT'};

test('outside production the server refuses a missing ORIENTATION_DATABASE_URL',()=>{
  for(const env of [{},{VERCEL_ENV:'preview'},{VERCEL_ENV:'development'},{NODE_ENV:'production'}]){
    assert.throws(()=>databaseUrl(env),{...refused,message:/ORIENTATION_DATABASE_URL/});
  }
});

test('outside production the server refuses DATABASE_URL and POSTGRES_URL fallbacks',()=>{
  for(const fallback of [{DATABASE_URL:other},{POSTGRES_URL:other},{DATABASE_URL:other,POSTGRES_URL:other}]){
    for(const VERCEL_ENV of [undefined,'preview','development']){
      const env={...fallback,...(VERCEL_ENV?{VERCEL_ENV}:{})};
      assert.throws(()=>databaseUrl(env),refused);
      // The refusal names the variables, never their values.
      assert.throws(()=>databaseUrl(env),error=>!error.message.includes(other));
    }
  }
  assert.equal(databaseUrl({ORIENTATION_DATABASE_URL:staging,DATABASE_URL:other,POSTGRES_URL:other}),staging);
});

test('production keeps its existing lookup order unchanged',()=>{
  const prod={VERCEL_ENV:'production'};
  assert.equal(databaseUrl({...prod,ORIENTATION_DATABASE_URL:staging,DATABASE_URL:other}),staging);
  assert.equal(databaseUrl({...prod,DATABASE_URL:other,POSTGRES_URL:'x'}),other);
  assert.equal(databaseUrl({...prod,POSTGRES_URL:other}),other);
  assert.throws(()=>databaseUrl(prod),refused);
});

test('database tools never run in production and never use a fallback',()=>{
  assert.throws(()=>toolDatabaseUrl({VERCEL_ENV:'production',ORIENTATION_DATABASE_URL:staging}),refused);
  assert.throws(()=>toolDatabaseUrl({DATABASE_URL:other}),refused);
  assert.throws(()=>toolDatabaseUrl({POSTGRES_URL:other}),refused);
  assert.throws(()=>toolDatabaseUrl({}),refused);
  assert.equal(toolDatabaseUrl({ORIENTATION_DATABASE_URL:staging}),staging);
});

test('database tools refuse a database without a staging or test marker',async t=>{
  const db=await memoryDatabase();
  t.after(()=>db.close());
  await assert.rejects(requireDisposable(db),{...refused,message:/no orientation.environment marker/});
  await db.query(`CREATE SCHEMA orientation; CREATE TABLE orientation.environment(
    singleton boolean PRIMARY KEY DEFAULT true, kind text NOT NULL, marked_at timestamptz NOT NULL DEFAULT now());`);
  await assert.rejects(requireDisposable(db),{...refused,message:/not marked staging or test/});
  for(const kind of ['production','Staging','']){
    await db.query('DELETE FROM orientation.environment');
    await db.query('INSERT INTO orientation.environment(kind) VALUES ($1)',[kind]);
    await assert.rejects(requireDisposable(db),refused);
  }
  for(const kind of ['staging','test']){
    await db.query('DELETE FROM orientation.environment');
    await db.query('INSERT INTO orientation.environment(kind) VALUES ($1)',[kind]);
    assert.equal(await requireDisposable(db),kind);
  }
});

test('the test marker helper refuses a database that already has orientation tables',async t=>{
  const db=await memoryDatabase();
  t.after(()=>db.close());
  await db.query('CREATE SCHEMA orientation; CREATE TABLE orientation.accounts(email text PRIMARY KEY);');
  await assert.rejects(markDisposable(db),/already has orientation tables/);
  await assert.rejects(requireDisposable(db),refused);
  const fresh=await memoryDatabase();
  t.after(()=>fresh.close());
  await markDisposable(fresh);
  assert.equal(await requireDisposable(fresh),'test');
});
