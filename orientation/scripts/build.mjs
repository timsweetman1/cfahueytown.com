import {cp,mkdir,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {basename,join} from 'node:path';
import {build,transform} from 'esbuild';

const out='public/orientation-ui';
await rm(out,{recursive:true,force:true});
await mkdir(out+'/assets',{recursive:true});
for (const item of await readdir('.', {withFileTypes:true})) {
  if ((item.isFile() && /\.(html|css|js|png|jpg|jpeg|svg|ico|webmanifest|txt|xml)$/i.test(item.name))
      || ['assets','css','roles'].includes(item.name)) {
    await cp(item.name,'public/'+item.name,{recursive:true});
  }
}

async function stylesheet(name,...sources){
  const source=(await Promise.all(sources.map(path=>readFile('orientation/ui/'+path+'.css','utf8')))).join('\n');
  const {code}=await transform(source,{loader:'css',minify:true});
  const hash=createHash('sha256').update(code).digest('hex').slice(0,16);
  const path='/orientation-ui/assets/'+name+'-'+hash+'.css';
  await writeFile('public'+path,code);
  return path;
}
const [course,staff,records]=await Promise.all([
  stylesheet('course','globals','receipt','entry'),stylesheet('staff','staff/staff'),stylesheet('records','records')
]);
const {metafile}=await build({
  entryPoints:{app:'orientation/ui/boot.ts'},outdir:out,bundle:true,format:'esm',splitting:true,metafile:true,
  entryNames:'assets/[name]-[hash]',chunkNames:'assets/[name]-[hash]',
  // The two players are mutually exclusive. Bundle the small checkpoint UI
  // into each so opening one never waits for a second module round trip.
  plugins:[{name:'player-checkpoints',setup(build){
    build.onResolve({filter:/^\.\/checkpoint$/},({resolveDir,importer})=>({
      path:join(resolveDir,'checkpoint.tsx'),suffix:'?'+basename(importer)
    }));
  }}],
  minify:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"',
    STAFF_STYLES:JSON.stringify(staff),RECORDS_STYLES:JSON.stringify(records)}
});

// Discover shared chunks from the actual graph. Never preload a conditional
// screen (staff, owner, records, admin or either course) into every session.
const outputs=metafile.outputs;
const entry=file=>Object.keys(outputs).find(path=>outputs[path].entryPoint==='orientation/ui/'+file);
const preloads=new Set();
function preload(path){
  if(preloads.has(path))return;
  preloads.add(path);
  for(const dep of outputs[path].imports)if(dep.kind!=='dynamic-import')preload(dep.path);
}
const app=entry('boot.ts');
preload(app);
preload(entry('main.tsx'));
preloads.delete(app);
const url=path=>path.slice('public'.length);
const links=[...preloads].map(path=>`<link rel="modulepreload" href="${url(path)}">`).join('');
const html=(await readFile('orientation/ui/index.html','utf8'))
  .replace('/orientation-ui/course.css',course).replace('/orientation-ui/app.js',url(app))
  .replace('</head>',links+'</head>');
await writeFile(out+'/index.html',html);
await writeFile(out+'/meta.json',JSON.stringify(metafile));
