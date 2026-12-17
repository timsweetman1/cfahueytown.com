import {markNewDatabase} from '../../server/environment.js';

// In-memory PostgreSQL shaped like a pg.Pool. PGlite is one session, so every
// "client" shares it: fine for sequential tests, useless for races (those run
// on Postgres 16, see postgres.mjs).
export async function memoryDatabase(){
  const {PGlite}=await import('@electric-sql/pglite');
  const pg=new PGlite();
  const query=async(sql,params)=>{
    // Migration files hold several statements, which only the simple protocol accepts.
    if(!params?.length&&sql.includes(';')){
      const results=await pg.exec(sql);
      const last=results.at(-1)||{rows:[],affectedRows:0};
      return {...last,rowCount:last.affectedRows||last.rows.length};
    }
    const result=await pg.query(sql,params);
    return {...result,rowCount:result.affectedRows||result.rows.length};
  };
  return {pg,query,connect:async()=>({query,release(){}}),close:()=>pg.close()};
}

// Marks a brand-new database as disposable so migrate and seed accept it. It
// refuses any database that already holds orientation tables.
export const markDisposable=(db,kind='test')=>markNewDatabase(db,kind);
