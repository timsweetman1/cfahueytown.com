import {cp, mkdir, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {build} from 'esbuild';
await rm('public/orientation-ui',{recursive:true,force:true});
await mkdir('public/orientation-ui',{recursive:true});
for (const item of await readdir('.', {withFileTypes:true})) {
  if ((item.isFile() && /\.(html|css|js|png|jpg|jpeg|svg|ico|webmanifest|txt|xml)$/i.test(item.name))
      || ['assets','css','roles'].includes(item.name)) {
    await cp(item.name,'public/'+item.name,{recursive:true});
  }
}
await cp('orientation/ui/staff/staff.css','public/orientation-ui/staff.css');
await cp('orientation/ui/index.html','public/orientation-ui/index.html');
await writeFile('public/orientation-ui/course.css',(await Promise.all(
  ['globals','records','receipt'].map(name=>readFile('orientation/ui/'+name+'.css','utf8')))).join('\n'));
const result=await build({entryPoints:{app:'orientation/ui/main.tsx'}, outdir:'public/orientation-ui', bundle:true,
  format:'esm', splitting:true, metafile:true,
  minify:true, jsx:'automatic', define:{'process.env.NODE_ENV':'"production"'}});

await writeFile('public/orientation-ui/meta.json',JSON.stringify(result.metafile));
