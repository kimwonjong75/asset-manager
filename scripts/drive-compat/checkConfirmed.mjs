import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {memoryDrive} from './memory.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const code=await build({entryPoints:['scripts/drive-compat/confirmed.jsx'],bundle:true,write:false,
  globalName:'sample',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"',
    'import.meta.env':'{"PROD":true,"VITE_GOOGLE_CLIENT_ID":"offline","VITE_DRIVE_FOLDER_ID":"sandbox"}'}});
const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
try {
 const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false});
 await page.route('**/*',r=>r.request().url()==='https://local.invalid/'?
   r.fulfill({contentType:'text/html',body:'<body></body>'}):r.abort());
 await page.goto('https://local.invalid/');
 await page.setContent(`<meta http-equiv="Content-Security-Policy" content="connect-src 'none';img-src 'none'"><body></body>`);
 await page.addScriptTag({content:code.outputFiles[0].text});
 await page.addScriptTag({content:'window.memoryDrive='+memoryDrive.toString()});
 const result=await page.evaluate(async()=>{
   const {drive,checkConfirmed,sampleLedger}=window.sample;
   const mem=window.memoryDrive();
   drive.authenticatedFetch=mem.fetch;
   mem.put({name:'portfolio.json',id:'original'},JSON.stringify(sampleLedger('test').original));
   return (await checkConfirmed('test',()=>mem.writes.length,()=>{},async({b,capture,check,out})=>{
     const prev=b.backup.lastBackup.at;
     const ok=[...mem.files.values()].find(f=>f.name.endsWith('003.am2.ok'));
     ok.trashed=true;
     check(!await capture(b)&&b.error,'missing receipt');
     ok.trashed=false;
     const stored=mem.files.size;
     for(const mode of ['post','check']){
       drive.authenticatedFetch=async(url,opt)=>{
         const id=new URL(url).pathname.split('/').pop();
         if(mode==='post'&&opt?.method==='POST')throw Error('simulated failure');
         if(mode==='check'&&mem.files.get(id)?.name.endsWith('.pending')&&url.includes('alt=media'))return new Response('bad');
         return mem.fetch(url,opt);
       };
       await b.backup.performBackup(true);
       check(b.error&&b.backup.lastBackup.at===prev&&b.backup.backupList.length===3,'failure '+mode);
     }
     drive.authenticatedFetch=mem.fetch;
     check(mem.files.size===stored+1&&(await drive.listBackups()).length===3,'unpublished');
     let changed=false;
     drive.authenticatedFetch=async(url,opt)=>{
       const response=await mem.fetch(url,opt);
       if(!changed&&url.includes('alt=media')){changed=true;b.ledger.markLocal()}
       return response;
     };
     check(!await capture(b)&&changed&&b.error,'mid-export');
     drive.authenticatedFetch=mem.fetch;
     check(!await capture(b)&&b.error?.includes('편집'),'unsaved');
     Object.assign(out,{missingBlocked:true,uploadFailedSafely:true,verificationFailedSafely:true,localEditBlocked:true});
   })).out;
 });
 process.stdout.write(JSON.stringify(result)+'\n');
} finally {await browser.close()}
