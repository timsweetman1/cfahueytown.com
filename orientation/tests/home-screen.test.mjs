import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStagingServer} from '../../staging/server.mjs';

// npm test runs before build. The build copies assets/ unchanged.
test('orientation serves a standalone manifest and square home-screen icons',async t=>{
 const {server}=createStagingServer({publicDir:process.cwd(),mailIntervalMs:0});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const get=path=>fetch('http://127.0.0.1:'+server.address().port+path);
 const response=await get('/assets/orientation/app.webmanifest');
 assert.equal(response.status,200);
 assert.equal(response.headers.get('content-type'),'application/manifest+json');
 const {icons,...manifest}=await response.json();
 assert.deepEqual(manifest,{
  name:'Hueytown Orientation',short_name:'Hueytown',start_url:'/orientation/start',
  scope:'/orientation/',display:'standalone',theme_color:'#2D2926',background_color:'#FAF9F7'
 });
 assert.deepEqual(icons,[192,512].map(size=>({
  src:`/assets/orientation/icon-${size}.png`,sizes:`${size}x${size}`,type:'image/png'
 })));
 for(const size of [180,192,512]){
  const icon=await get(`/assets/orientation/icon-${size}.png`);
  assert.equal(icon.headers.get('content-type'),'image/png');
  const png=Buffer.from(await icon.arrayBuffer());
  assert.equal(png.readUInt32BE(16),size);
  assert.equal(png.readUInt32BE(20),size);
 }
});
