import assert from 'node:assert/strict';
import { LedgerMemory } from './support/ledgerMemory';
import { generationName, receiptName } from '../utils/driveLedger';

const raw = JSON.stringify({assets:[{id:'one',quantity:1}]});
const cases = ['afterUpload','afterReceipt','beforeNext','reopen','legacy','receipt','history'];
const failures: string[] = [];
for (const phase of cases) {
  const db = new LedgerMemory(raw);
  const bump = (name: string) => {
    const f = [...db.files.values()].find(entry => entry.name === name)!;
    f.version = String(Number(f.version) + (phase === 'afterReceipt' ? 1 : 17));
  };
  const writer = db.connect();
  const list = db.list.bind(db);
  let count = 0;
  db.list = async () => {
    if (phase === 'afterUpload' && db.files.size === 2 && ++count === 2) bump(generationName(1));
    if (phase === 'afterReceipt' && db.files.size === 3 && ++count === 1) bump(generationName(1));
    return list();
  };
  try {
    await writer.open();
    await writer.start();
    if (phase === 'beforeNext') bump(generationName(1));
    if (phase === 'legacy') bump('portfolio.json');
    const next = JSON.stringify({...JSON.parse(writer.remote!),memo:'거래'});
    await writer.save(next);
    if (phase === 'history') bump(generationName(1));
    if (phase === 'reopen') bump(generationName(2));
    if (phase === 'receipt') bump(receiptName(2));
    const fresh = db.connect();
    assert.equal(await fresh.open(), next);
    assert.ok(fresh.ready);
    assert.equal(db.files.size,5);
    process.stdout.write(phase+' PASS\n');
  } catch (e) {
    failures.push(phase);
    process.stdout.write(phase+' FAIL '+String(e)+'\n');
  }
}
assert.deepEqual(failures,[]);

// No server checksum, and a different version even before the very first list.
{
  const db = new LedgerMemory(raw), client = db.connect();
  const create = db.create.bind(db), confirm = db.confirm.bind(db);
  db.create = async write => {
    const res = await create(write);
    db.files.get(res.id)!.version = '73';
    return res;
  };
  db.confirm = async (commit,link) => {
    const res = await confirm(commit,link);
    db.files.get(res.id)!.version = '75';
    return res;
  };
  await client.open();
  await client.start();
  assert.ok(client.ready);
}
const initialize = async () => {
  const db = new LedgerMemory(raw), client = db.connect();
  await client.open();
  await client.start();
  return {db,client};
};
for (const change of ['body','receipt','attrs','folder','revision','proofRevision','next','timestamp','checksum','op','legacy'] as const) {
  const {db,client} = await initialize();
  const f = [...db.files.values()].find(x=>x.name === generationName(1))!;
  const r = db.files.get(f.appProperties!.receipt)!;
  switch (change) {
    case 'body': db.content.set(f.id,db.content.get(f.id)!+' '); break;
    case 'receipt': db.content.set(r.id,'{}'); break;
    case 'attrs': r.appProperties!.generation = '2'; break;
    case 'folder': f.parents = ['elsewhere']; break;
    case 'revision': f.headRevisionId = 'different'; break;
    case 'proofRevision': r.headRevisionId = 'different'; break;
    case 'next': f.appProperties!.next = 'unrelated'; break;
    case 'timestamp': f.modifiedTime = 'different'; break;
    case 'checksum': f.sha256Checksum = '0'.repeat(64); break;
    case 'op': f.appProperties!.operation = 'other'; break;
    case 'legacy': db.files.get('original')!.headRevisionId = 'other'; break;
  }
  await assert.rejects(client.save(client.remote!));
  assert.equal(db.files.size,3);
  assert.equal(client.ready,false);
  if (change !== 'legacy') await assert.rejects(db.connect().open());
}
for (const phase of ['body','proof'] as const) {
  const {db,client} = await initialize();
  const content = JSON.stringify({...JSON.parse(client.remote!),memo:phase});
  const confirm = db.confirm.bind(db), list = db.list.bind(db);
  if (phase === 'body') db.fail = 'after';
  else db.confirm = async (c,link) => { await confirm(c,link); throw Error('lost'); };
  await assert.rejects(client.save(content));
  assert.equal(client.unsaved,content);
  db.fail = undefined;
  db.confirm = confirm;
  // Force a stale listing so POST sees an occupied ID. Only the exact operation can finish.
  let count = 0;
  db.list = async () => (await list()).filter(f => {
    if (!f.name.includes('000000000002')) return true;
    if (phase === 'body') return ++count > 1;
    if (!f.name.endsWith('.ok')) return true;
    return ++count > 3;
  });
  await client.retry();
  assert.equal(await db.connect().open(),content);
  assert.equal(db.files.size,5);
}
{
  const {db,client} = await initialize();
  const list = db.list.bind(db);
  let count = 0;
  db.list = async () => { if (++count <= 2) throw Error('temporary'); return list(); };
  const same = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(client.remote!)).reverse()),null,2);
  await client.save(same);
  assert.equal(count,3);
  assert.equal(db.files.size,3);
  db.list = async () => { count++; throw Error('offline'); };
  await assert.rejects(client.save(same));
  assert.equal(count,6);
}
{
  const db = new LedgerMemory(raw), client = db.connect();
  await client.open();
  db.fail = 'after';
  await assert.rejects(client.start());
  db.intents.clear();
  await assert.rejects(db.connect().open(),/확인 파일/);
  assert.equal(db.files.size,2);
}
process.stdout.write('PASS checksum fallback, corruption controls, exact-operation 409, lost replies, duplicate and retry limits\n');
