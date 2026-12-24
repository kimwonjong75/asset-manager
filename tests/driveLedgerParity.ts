import assert from 'node:assert/strict';
import { LedgerMemory } from './support/ledgerMemory';
import { emptyTaxBook } from '../utils/taxBook';
import { guardRestore, ledgerIndex, generationName, COPY_PREFIX, LEGACY_NAME } from '../utils/driveLedger';
import { parsePortfolioPayload } from '../utils/parsePortfolioPayload';
import { previewComparisons, readEvidence } from '../utils/taxRecovery';
import { localPortfolioPatch } from '../utils/localPortfolio';
import { encodePortfolio } from '../utils/portfolioCodec';

const sale = { id:'sale', ticker:'D', sellDate:'2025-05-06', sellQuantity:1, sellPriceOriginal:12, sellExchangeRate:1300,
  originalPurchasePrice:10, originalPurchaseExchangeRate:1200, originalCurrency:'USD' };
const original = { assets:[{ id:'holding',quantity:3 }], sellHistory:[sale], buyHistory:[], portfolioHistory:[],
  future:{ nested:[0,false,'keep'] } };
const raw = encodePortfolio(JSON.stringify(original));
const evidence = readEvidence(JSON.stringify({schema:1,comparisons:[{broker:'Demo',year:2025,version:1,
  source:'test',asOf:'2025-06-01',status:'provisional',scope:'all',rows:[{ticker:'D',quantity:1,currency:'USD',
    recordId:'sale',sellDate:sale.sellDate,proceedsKRW:16000,basisKRW:12500,feeKRW:1}]}]}));
const changed = (text: string, memo: string) => JSON.stringify({...JSON.parse(text),memo});
const start = async (store: LedgerMemory) => {
  const reader = store.connect();
  await reader.open();
  assert.equal(reader.notice?.kind,'start');
  await reader.start();
  return reader;
};
assert.notEqual(generationName(1),LEGACY_NAME);
assert.ok(![COPY_PREFIX,generationName(1)].some(n => n.includes('portfolio_backup_')));
const storage = new LedgerMemory(raw);
const writer = await start(storage);
const base = parsePortfolioPayload(writer.remote!);
const plan = previewComparisons(base,evidence);
assert.equal(plan.changed,true);
const withProof = JSON.stringify({...JSON.parse(writer.remote!),taxBook:plan.taxBook});
await writer.save(withProof);
assert.equal(storage.content.get('original'),raw);
assert.equal(previewComparisons(parsePortfolioPayload(withProof),evidence).changed,false);
{
  // A comparison can arrive after new trades. Its preview must keep buy-side links intact.
  const active = parsePortfolioPayload(JSON.stringify({ ...original,
    buyHistory:[{id:'recent',ticker:'T',buyQuantity:2,buyPrice:20,buyDate:'2025-06-02'}],
    taxBook:{...emptyTaxBook(),events:[{kind:'buy',id:'recent',recordId:'recent',owner:'WONJONG',broker:'demo',
      account:'A',method:'FIFO',market:'NASDAQ',ticker:'T',currency:'USD',quantity:'2',amountKRW:40000,
      sourceRow:'recent',source:'app',feeKRW:0,taxKRW:0,costsIncluded:false,tradeDate:'2025-06-02',settlementDate:'2025-06-03'}]}
  }));
  const added = previewComparisons(active,evidence);
  assert.equal(added.changed,true);
  assert.deepEqual(added.taxBook.events,active.taxBook.events);
  assert.equal(previewComparisons({...active,taxBook:added.taxBook},evidence).changed,false);
  assert.throws(()=>previewComparisons({...active,buyHistory:[]},evidence));
  const initial = JSON.parse(writer.remote!);
  assert.throws(()=>localPortfolioPatch(withProof,{...initial,buyHistory:active.buyHistory}));
  assert.throws(()=>localPortfolioPatch(withProof,{...initial,assets:[{id:'holding',quantity:5}]}));
}
const late = JSON.stringify({...original,buyHistory:[{id:'legacyTrade'}]});
storage.editLegacy(late);
await writer.check();
assert.equal(writer.notice?.kind,'legacy');
await assert.rejects(writer.save(withProof));
const resume = storage.connect();
assert.equal(await resume.open(),withProof);
assert.equal(resume.notice?.kind,'legacy');
assert.ok(resume.notice?.changes?.some(c=>c.includes('구버전만 1건')));
assert.equal(resume.legacy,late);
await resume.acknowledge();
assert.equal(storage.content.get('original'),late);
const acknowledged = ledgerIndex(await storage.list()).head!;
assert.equal(JSON.parse(await storage.read(acknowledged.id)).archivedLegacy,late);
assert.equal(await storage.connect().open(),withProof);
assert.equal(parsePortfolioPayload(withProof).buyHistory.length,0);
const rollback = storage.connect();
await rollback.open();
await assert.rejects(rollback.save(JSON.stringify({...original,taxBook:emptyTaxBook()})));
assert.throws(()=>guardRestore(JSON.parse(withProof),parsePortfolioPayload(raw)));
assert.equal(await storage.connect().open(),withProof);

// Both clients pass the last remote read before either POST. Only the reserved ID can win.
const clients=[storage.connect(),storage.connect()];
await Promise.all(clients.map(c=>c.open()));
let unblock = () => {};
const both = new Promise<void>(resolve=>{unblock=resolve;});
let calls=0;
storage.onCreate=async()=>{if(++calls===2)unblock();await both;};
const race = await Promise.allSettled(clients.map((c,i)=>c.save(changed(withProof,String(i)))));
assert.equal(calls,2);
assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
const committed=await storage.connect().open();
assert.equal(committed,changed(withProof,String(race.findIndex(r=>r.status==='fulfilled'))));
assert.equal(parsePortfolioPayload(committed).taxBook.comparisons?.length,1);
storage.onCreate=undefined;
await assert.rejects(resume.save(withProof));
assert.equal(await storage.connect().open(),committed);

// No writes when offline, missing or ambiguous. An interrupted create is idempotent.
for (const mode of ['before','after'] as const) {
  const drive=new LedgerMemory(raw);
  const reader=drive.connect(); await reader.open();
  drive.fail=mode;
  await assert.rejects(reader.start());
  assert.equal(drive.content.get('original'),raw);
  drive.fail=undefined;
  await reader.retry();
  assert.equal(drive.files.size,3);
  const content=changed(reader.remote!,'pending');
  drive.fail=mode;
  await assert.rejects(reader.save(content));
  drive.fail=undefined;
  await reader.retry();
  assert.equal(await drive.connect().open(),content);
  assert.equal(drive.files.size,5);
}
{
  const db=new LedgerMemory(raw), client=await start(db);
  const edited=changed(client.remote!,'edit');
  db.unavailable=true;
  await assert.rejects(client.save(edited));
  assert.equal(db.files.size,3);
  db.unavailable=false;
  await client.retry();
  await client.save(edited);
  assert.equal(await db.connect().open(),edited);
  db.files.delete(ledgerIndex(await db.list()).head!.id);
  assert.throws(()=>ledgerIndex([...db.files.values()]));
  await assert.rejects(db.connect().open());
  await assert.rejects(client.save(edited));
}
{
  const db=new LedgerMemory(raw), client=await start(db);
  db.files.delete('original');
  const latest=db.connect();
  assert.equal(await latest.open(),client.remote);
  assert.ok(!latest.ready);
  await assert.rejects(latest.save(withProof));
  db.editLegacy(raw,'newID');
  const replacement=db.connect(); await replacement.open();
  assert.ok(!replacement.ready);
  db.editLegacy(raw);
  await assert.rejects(db.connect().open());
}
{
  const db=new LedgerMemory(raw), reader=db.connect();
  await reader.open();
  db.editLegacy(late);
  await assert.rejects(reader.start());
  assert.equal(db.files.size,1);
  const latest=await start(db);
  assert.equal(parsePortfolioPayload(latest.remote!).buyHistory.length,1);
  db.files.get(ledgerIndex(await db.list()).head!.id)!.trashed=true;
  await assert.rejects(db.connect().open());
}
{
  const db=new LedgerMemory(raw), client=await start(db);
  db.unavailable=true;
  await assert.rejects(client.save(withProof));
  db.unavailable=false;
  db.editLegacy(late);
  await assert.rejects(client.retry());
  assert.ok(!client.ready);
  assert.equal(db.files.size,3);
}
{
  // A new session on the same PC can resume an interrupted POST using its original intent.
  const db=new LedgerMemory(raw);
  db.fail='after';
  await assert.rejects(start(db));
  db.fail=undefined;
  const reconnect=db.connect();
  await reconnect.open();
  assert.equal(reconnect.notice?.kind,'retry');
  await reconnect.retry();
  assert.equal(db.files.size,3);
  assert.equal(reconnect.ready,true);
  await assert.rejects(reconnect.save(JSON.stringify({...original,assets:[],buyHistory:[],sellHistory:[],taxBook:emptyTaxBook()})));
}
{
  const db=new LedgerMemory(raw);
  const reader=await start(db);
  await reader.save(withProof);
  db.files.delete(ledgerIndex(await db.list()).head!.id);
  assert.throws(()=>ledgerIndex([...db.files.values()]));
}
{
  const db=new LedgerMemory(raw), client=await start(db);
  const receipt=ledgerIndex(await db.list()).head!.appProperties!.receipt;
  db.files.delete(receipt);
  await assert.rejects(client.save(withProof));
  assert.equal(db.files.size,2);
  db.editLegacy(late);
  // No pending intent remains after success. Missing evidence must never be reissued.
  await assert.rejects(db.connect().open(),/확인 파일/);
  assert.equal(db.files.size,2);
}
{
  // No predecessor exists on first use. Two roots must cause a stop, never an arbitrary winner.
  const db=new LedgerMemory(raw), starters=[db.connect(),db.connect()];
  await Promise.all(starters.map(c=>c.open()));
  let release = () => {};
  const gate = new Promise<void>(resolve=>{release=resolve;});
  let posted=0;
  db.onCreate=async()=>{ if (++posted===2) release(); await gate; };
  await Promise.allSettled(starters.map(c=>c.start()));
  assert.equal(posted,2);
  assert.equal([...db.files.values()].filter(f=>f.name===generationName(1)).length,2);
  assert.equal(db.content.get('original'),raw);
  await assert.rejects(db.connect().open());
}
process.stdout.write('PASS separated generations, legacy divergence, concurrent create, retry, missing files, restore and rollback\n');
