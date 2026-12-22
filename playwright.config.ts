import {defineConfig} from '@playwright/test';
import {existsSync} from 'node:fs';
const executablePath=process.env.PLAYWRIGHT_CHROMIUM_PATH||
  (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined);
export default defineConfig({
  testDir:'orientation/e2e',workers:1,fullyParallel:false,
  outputDir:'/tmp/od1-d6a-test-results',
  use:{baseURL:'http://127.0.0.1:8796',launchOptions:{executablePath}},
  webServer:{command:'node orientation/e2e/server.mjs',url:'http://127.0.0.1:8796',reuseExistingServer:false,timeout:60000},
  projects:[
    {name:'390',use:{viewport:{width:390,height:844},deviceScaleFactor:2}},
    {name:'1366',use:{viewport:{width:1366,height:768},deviceScaleFactor:1}}
  ]
});
