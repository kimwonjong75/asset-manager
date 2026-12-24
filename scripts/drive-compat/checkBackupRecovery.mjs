// Run from the project root with Playwright on NODE_PATH. No Google sessions or network.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {memoryDrive} from './memory.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const contents=readFileSync('scripts/drive-compat/client.jsx','utf8')+`
import {PortfolioProvider,usePortfolio} from './contexts/PortfolioContext';
import {sampleLedger} from './scripts/drive-compat/sampleLedger.mjs';
import {localDateString} from './utils/localDate';
function View(){
 const {derived}=usePortfolio();
 return <span role="status">{derived.backupStatus}</span>;
}
const {original,after}=sampleLedger('synthetic-reconnect');
export async function start(){
 const mem=window.parent.mem;
 drive.authenticatedFetch=mem.fetch;
 if(!mem.files.size){
   mem.put({name:'portfolio.json',id:'original'},JSON.stringify(original));
   const tab=drive.createLedger();
   await tab.open();await tab.start();await tab.save(JSON.stringify(after));
   const manual=await drive.createBackup(localDateString(),await tab.readConfirmed(),true);
   localStorage.setItem('asset-manager-v2-last-verified-backup',JSON.stringify(manual));
   tab.close();
 }
 localStorage.setItem('asset-manager-last-price-refresh-at-v2',new Date().toISOString());
 createRoot(document.getElementById('root')).render(<PortfolioProvider><View/></PortfolioProvider>);
}
export async function recheck(){
 const tab=drive.createLedger();await tab.open();const copy=await tab.readConfirmed();
 const list=await drive.listBackups();
 if(copy.content!==JSON.stringify(after))throw Error('ledger changed');
 for(const x of list)if(await drive.readBackup(x.id)!==copy.content)throw Error('content mismatch');
 tab.close();return {list:list.length,generation:copy.generation};
}
export async function advance(){
 const tab=drive.createLedger();await tab.open();await tab.save(JSON.stringify({...after,extra:true}));tab.close();
}`;
const code=(await build({loader:{'.md':'text'},stdin:{contents,resolveDir:process.cwd(),loader:'jsx'},
 bundle:true,write:false,globalName:'ui',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"',
 'import.meta.env':'{"PROD":true,"VITE_DRIVE_FOLDER_ID":"sandbox","VITE_GOOGLE_CLIENT_ID":"offline","VITE_CLOUD_RUN_BASE_URL":"https://invalid.invalid"}'}})).outputFiles[0].text;
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
try{
 for(const mode of ['reload','lostPost','lostRename','hidden','badPending','afterPatch','normal','conflict']){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false});
  page.setDefaultTimeout(14000);
  await page.route('**/*',r=>r.request().url().startsWith('https://local.invalid/')?
   r.fulfill({contentType:'text/html',body:`<meta http-equiv="Content-Security-Policy" content="connect-src 'none'"><body><div id="root"></div></body>`}):r.abort());
  await page.goto('https://local.invalid/');
  // Parent holds the fake remote across real navigations of the app frame.
  await page.addScriptTag({content:'window.mem=('+memoryDrive.toString()+')()'});
  await page.evaluate(()=>{
    const mem=window.mem,fetch=mem.fetch;
    mem.fetch=async(url,opt={})=>{
     const hold=()=>{window.atBarrier=true;return new Promise(()=>{})};
     const target=new URL(url);
     const id=target.pathname.split('/').pop();
     const patch=opt.method==='PATCH'&&mem.files.get(id)?.name.startsWith('am-safecopy-');
     if(opt.method==='DELETE')throw Error('unexpected delete');
     if(patch&&window.mode==='beforePatch')return hold();
     if(window.mode==='hidden'&&target.searchParams.get('q')?.includes('am-safecopy-v2-')){
       if(window.hiddenOnce) window.mode='normal';
       window.hiddenOnce=true;
       return Response.json({files:[],incompleteSearch:false});
     }
     const res=await fetch(url,opt);
     const post=opt.method==='POST'&&mem.writes.at(-1)?.name.startsWith('am-safecopy-');
     if(post&&window.mode==='afterPost')return hold();
     if(post&&window.mode==='conflict'){
       window.mode='normal';
       await document.querySelector('iframe').contentWindow.ui.advance();
     }
     if(patch&&window.mode==='afterPatch')return hold();
     if((post&&window.mode==='lostPost')||(patch&&window.mode==='lostRename'))throw Error('response lost');
     return res;
    };
    const frame=document.createElement('iframe');frame.src='/app';document.body.appendChild(frame);
  });
  await page.frameLocator('iframe').locator('#root').waitFor({state:'attached'});
  const app=page.frames().find(f=>f.url()==='https://local.invalid/app');
  const start=async phase=>{
    await page.evaluate(m=>{window.mode=m;window.atBarrier=false},phase);
    await app.goto('https://local.invalid/app');
    await app.addScriptTag({content:code});
    await app.evaluate(()=>ui.start());
  };
  const stats=()=>page.evaluate(()=>{
   const files=[...mem.files.values()],auto=files.filter(f=>f.name.startsWith('am-safecopy-'));
   return {pending:auto.filter(f=>f.name.endsWith('.pending')).length,normal:auto.filter(f=>f.name.endsWith('.json')).length,
    manual:files.filter(f=>f.name.startsWith('am-manualcopy-')).length,
    ledgerWrites:mem.writes.filter(f=>f.name.startsWith('am-ledger-')).length,
    day:!!localStorage.getItem('asset-manager-v2-last-backup-date'),
    lastManual:JSON.parse(localStorage.getItem('asset-manager-v2-last-verified-backup')).manual};
  });
  if(mode==='conflict'){
    await start(mode);
    await app.getByText(/백업 확인 보류/).waitFor();
    assert.deepEqual(await stats(),{day:false,lastManual:true,manual:1,ledgerWrites:6,normal:0,pending:1});
    await page.close();
    process.stdout.write('PASS conflict before rename\n');
    continue;
  }
  const phases=mode==='reload'?['afterPost','beforePatch','beforePatch']:mode==='normal'?[]:
    [mode==='hidden'||mode==='badPending'?'afterPost':mode];
  for(const phase of phases){
    await start(phase);
    if(phase.startsWith('lost')) await app.getByText(/백업 확인 보류/).waitFor();
    else{
      await page.waitForFunction(()=>window.atBarrier);
      await app.getByText(/자동 백업 확인 중/).waitFor();
    }
    const renamed=phase==='afterPatch'||phase==='lostRename';
    assert.deepEqual(await stats(),{day:false,lastManual:true,manual:1,ledgerWrites:4,normal:+renamed,pending:+!renamed});
  }
  if(mode==='badPending')await page.evaluate(()=>{
    const file=[...mem.files.values()].find(f=>f.name.endsWith('.pending'));
    file.appProperties.jsonHash='0'.repeat(64);
    window.before=JSON.stringify(file);window.badId=file.id;
  });
  const expected={day:true,lastManual:false,manual:1,ledgerWrites:4,normal:1,pending:+(mode==='badPending')};
  for(let i=0;i<3;i++){
    if(mode==='normal'&&i===1)await page.evaluate(()=>{
      const already=[...mem.files.values()].find(f=>f.name.startsWith('am-safecopy-'));
      mem.put({name:already.name.replace(/[0-9a-f-]{36}\.json$/,'00000000-0000-4000-8000-000000000000.json.pending'),
        appProperties:already.appProperties},already.body);
      window.before=JSON.stringify([...mem.files.values()]);
    });
    if(mode==='normal'&&i===1)expected.pending=1;
    await start((!i&&mode==='hidden')||(mode==='normal'&&i===1)?'hidden':'normal');
    await app.getByText(/자동 백업 .*완료/).waitFor();
    assert.deepEqual(await stats(),expected);
    assert.deepEqual(await app.evaluate(()=>ui.recheck()),{list:2,generation:2});
  }
  if(mode==='normal')assert.ok(await page.evaluate(()=>window.before===JSON.stringify([...mem.files.values()])));
  if(mode==='badPending')assert.ok(await page.evaluate(()=>window.before===JSON.stringify(mem.files.get(window.badId))));
  if(mode==='afterPatch'){
    await app.evaluate(()=>ui.advance());
    await page.evaluate(()=>{localStorage.removeItem('asset-manager-v2-last-backup-date');localStorage.removeItem('asset-manager-v2-last-verified-backup')});
    await start('normal');
    await app.getByText(/자동 백업 재확인 완료 · 저장 번호 2/).waitFor();
    assert.deepEqual(await stats(),{...expected,ledgerWrites:6});
  }
  process.stdout.write('PASS '+mode+'\n');
  await page.close();
 }
}finally{await browser.close()}
