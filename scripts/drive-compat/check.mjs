// Run with an isolated a1964e7 source export and Playwright on NODE_PATH.
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {memoryDrive} from './memory.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
if (!process.argv[2]) throw Error('Provide a1964e7 source directory');
const client = async (root,name) => (await build({
  stdin:{contents:readFileSync('scripts/drive-compat/client.jsx','utf8')+(name==='current'?
    "\nexport {buildBuyRecord, buildSellMutation} from './utils/assetMutations';export {recordTrade} from './utils/stockLedger';export {googleDriveService as drive} from './services/googleDriveService';":'')+
    (existsSync(resolve(root,'components/LedgerNotice.tsx'))?"\nexport {default as Notice} from './components/LedgerNotice';":''), resolveDir:resolve(root),loader:'jsx'},
  nodePaths:[resolve('node_modules')], bundle:true,write:false,globalName:name,jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{"PROD":true,"VITE_GOOGLE_CLIENT_ID":"offline","VITE_DRIVE_FOLDER_ID":"sandbox"}'}
})).outputFiles[0].text;
const legacy = await client(process.argv[2],'legacy');
const current = await client(process.argv[3] || '.','current');
const browser=await chromium.launch({channel:process.env.TEST_BROWSER || 'chrome',headless:true,
  args:['--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
try {
 const page=await browser.newPage({offline:true,serviceWorkers:'block'});
 await page.route('**/*', r=>r.request().url()==='https://local.invalid/' ?
   r.fulfill({contentType:'text/html',body:'<body></body>'}) : r.abort());
 await page.goto('https://local.invalid/');
 await page.setContent(`<meta http-equiv="Content-Security-Policy" content="connect-src 'none'; img-src 'none'"><body></body>`);
 await page.addScriptTag({content:legacy});
 await page.addScriptTag({content:current});
 await page.addScriptTag({content:'window.memoryDrive='+memoryDrive.toString()});
 const report=await page.evaluate(async()=>{
  const pause=()=>new Promise(r=>setTimeout(r,50));
  const wait=async(fn,label)=>{for(let i=0;i<220;i++){if(fn())return;await pause()}throw Error('timeout '+label)};
  const storage=window.memoryDrive();
  const asset={id:'one',categoryId:2,ticker:'DEMO',name:'Demo',currency:'USD',exchange:'NASDAQ',owner:'WONJONG',quantity:3,purchasePrice:20,priceOriginal:30,currentPrice:30,purchaseExchangeRate:1000};
  const sell={id:'s',assetId:'one',ticker:'DEMO',name:'Demo',categoryId:2,sellDate:'2025-05-01',sellPrice:30000,sellQuantity:1,sellPriceOriginal:30,sellExchangeRate:1000,originalCurrency:'USD',originalPurchasePrice:20,originalPurchaseExchangeRate:900};
  const original={assets:[asset],sellHistory:[sell],buyHistory:[],portfolioHistory:[],future:{keep:true}};
  storage.put({name:'portfolio.json',id:'original'},JSON.stringify(original));
  const comparison={broker:'Mock',source:'Demo',year:2025,status:'provisional',scope:'all',version:1,asOf:'2025-05-10',
    rows:[{recordId:'s',sellDate:sell.sellDate,ticker:'DEMO',currency:'USD',quantity:1,proceedsKRW:30000,basisKRW:18000,feeKRW:100}]};
  async function connect(bundle){
    const api=bundle.mount(storage,bundle.Notice);
    await wait(()=>api.current?.assets.length===1,'load');
    return api;
  }
  const button=(api,label)=>[...api.node.querySelectorAll('button')].find(b=>b.textContent.includes(label));
  const approve=async(api,label)=>{
    if(!button(api,label)?.disabled)throw Error('approval must be explicit');
    api.node.querySelector('input[type=checkbox]').click();
    await wait(()=>!button(api,label)?.disabled,'confirmation');
    button(api,label).click();
  };
  const already=await connect(window.legacy);
  const next=await connect(window.current);
  if(next.current.ledger?.storageNotice?.kind==='start')await approve(next,'분리 저장 시작');
  await wait(()=>!next.current.ledger?.storageNotice,'ready '+next.current.ledger?.storageNotice?.kind);
  const n=storage.writes.length;
  const position={...asset,id:'new-holding',ticker:'NEW',quantity:2,taxAccount:{owner:'WONJONG',broker:'Demo',account:'A',method:'FIFO'}};
  const buy=window.current.buildBuyRecord(position,{id:'new-buy',buyDate:'2025-06-02',buyQuantity:2,buyPrice:20,buyExchangeRate:1000});
  const sold=window.current.buildSellMutation({asset:position,assets:[asset,position],sellHistory:[sell],
    sellExchangeRate:1000,sellPrice:25,sellQuantity:2,sellDate:'2025-06-04',settlementCurrency:'USD',transactionId:'new-sell'});
  const cost={feeKRW:0,taxKRW:0,costsIncluded:false};
  const bought=window.current.recordTrade({...next.current.taxBook,comparisons:[comparison]},position,buy,
    {...cost,settlementDate:'2025-06-03',amountKRW:40000});
  const book=window.current.recordTrade(bought,position,sold.sellRecord,{...cost,settlementDate:'2025-06-05',amountKRW:50000});
  next.current.commitPortfolio({taxBook:book,assets:sold.nextAssets,buyHistory:[buy],sellHistory:sold.nextSellHistory});
  await wait(()=>storage.writes.length>=n+(next.current.ledger?2:1),'first-save');
  await pause();
  next.dispose();
  const before=storage.writes.length;
  already.current.commitPortfolio({assets:[{...asset,memo:'old-edit'}]});
  await wait(()=>storage.writes.length>before || already.current.error,'old-save');
  const openSave=storage.writes.length>before;
  already.dispose();
  const interim=await connect(window.current);
  const firstCount=interim.current.taxBook.comparisons?.length??0;
  const firstConflict=interim.current.ledger?.storageNotice?.kind==='legacy';
  interim.dispose();
  const fresh=await connect(window.legacy);
  const m=storage.writes.length;
  fresh.current.commitPortfolio({assets:[{...asset,memo:'later'}],buyHistory:[{id:'later-buy',assetId:'one',ticker:'DEMO',buyQuantity:1,buyPrice:20,buyDate:'2025-06-01'}]});
  await wait(()=>storage.writes.length>m,'late-save');
  fresh.dispose();
  const again=await connect(window.current);
  const count=again.current.taxBook.comparisons?.length??0;
  const conflict=again.current.ledger?.storageNotice?.kind==='legacy';
  const retained=again.current.taxBook.calculated?.sales?.[0]?.allocations?.[0]?.basisKRW===40000 &&
    again.current.buyHistory[0]?.id==='new-buy' && again.current.sellHistory.some(r=>r.id==='new-sell');
  const result={openSave,retained,firstCount,firstConflict,lateSave:storage.writes.at(-1).id==='original',count,conflict,
    targets:new Set(storage.writes.map(w=>w.id)).size};
  if(conflict) {
    if (!again.current.ledger.storageNotice.changes.some(c=>c.includes('매수 · 구버전만 1건')))throw Error('missing change');
    await approve(again,'변경본 보관');
    await wait(()=>!again.current.ledger.storageNotice,'archive');
    const revived=await connect(window.current);
    if(revived.current.ledger.storageNotice || revived.current.taxBook.comparisons?.length!==1 ||
      revived.current.buyHistory.length!==1 || revived.current.buyHistory[0]?.id!=='new-buy')throw Error('unexpected merge');
    const drive=window.current.drive;
    await drive.createBackup('2025-06-06',await revived.current.readConfirmed(),false);
    const backups=await drive.listBackups();
    if(backups.length!==1 || backups[0].name.includes('portfolio_backup_')) throw Error('backup namespace');
    const backup=await drive.readBackup(backups[0].id);
    if(JSON.parse(backup).taxBook.events.length!==2)throw Error('backup journal');
    let protectedIds=0;
    for(const f of storage.files.values()){
      if(f.name==='portfolio.json'||f.name.endsWith('.am2')){
        try{await drive.deleteBackup(f.id)}catch{protectedIds++}
      }
    }
    if(protectedIds!==4)throw Error('unsafe cleanup');
    result.protectedIds=protectedIds;
    const stable=storage.writes.length;
    drive.authenticatedFetch=async()=>{throw Error('offline')};
    revived.current.commitPortfolio({assets:[{...asset,memo:'offline edit'}]});
    await wait(()=>revived.current.ledger.storageNotice?.kind==='retry','offline guard');
    if(storage.writes.length!==stable || !button(revived,'미저장 작업 다운로드'))throw Error('offline loss');
    drive.authenticatedFetch=storage.fetch;
    button(revived,'재시도').click();
    await wait(()=>storage.writes.length===stable+2,'retry commit');
    await pause();
    again.current.commitPortfolio({assets:[{...asset,memo:'stale edit'}]});
    await wait(()=>again.current.ledger.storageNotice?.kind==='stale','stale client');
    if(!button(again,'미저장 작업 다운로드') || storage.writes.length!==stable+2)throw Error('stale overwrite');
    const clean=await connect(window.current);
    if(clean.current.assets[0].memo!=='offline edit' || clean.current.taxBook.events.length!==2 ||
      clean.current.taxBook.comparisons.length!==1)throw Error('lost retry');
    result.retryPersisted=true;
    result.staleBlocked=true;
    clean.dispose();
    revived.dispose();
  }
  again.dispose();
  return result;
 });
 process.stdout.write(JSON.stringify(report)+'\n');
 if(!report.retained || !report.openSave || report.firstCount!==1 || !report.firstConflict || !report.lateSave || report.count!==1 || !report.conflict)process.exitCode=1;
} finally {await browser.close()}
