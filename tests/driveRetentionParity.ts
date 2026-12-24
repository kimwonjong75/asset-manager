import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { LedgerMemory } from './support/ledgerMemory';
import { generationName, receiptName, ledgerIndex } from '../utils/driveLedger';
import { emptyTaxBook } from '../utils/taxBook';
import { encodePortfolio } from '../utils/portfolioCodec';
import { sha256 } from '../utils/ledgerCodec';
import type { LedgerCommit, DriveEntry } from '../types/driveLedger';

const source = JSON.stringify({assets:[{id:'synthetic',quantity:2}]});
// v2 has no stored checksum. Preserve matching, unmodified proof only.
{
  const db = new LedgerMemory(source);
  const v2: LedgerCommit = {schema:2,generation:1,id:'v2',next:'v3',parent:'root',prior:'0',receipt:'proof',
    legacy:{id:'original',version:'1',modifiedTime:'1'},
    content:JSON.stringify({assets:[{id:'synthetic'}],buyHistory:[],sellHistory:[],portfolioHistory:[],taxBook:emptyTaxBook()})};
  const meta = {version:'1',modifiedTime:'1',createdTime:'1',parents:['folder'],trashed:false};
  db.files.set('v2',{...meta,id:'v2',name:generationName(1),appProperties:{parent:'root',prior:'0',next:'v3',receipt:'proof'}});
  const link = {generation:'1',target:'v2',version:'1'};
  db.files.set('proof',{...meta,id:'proof',name:receiptName(1),appProperties:link});
  db.content.set('proof',encodePortfolio(JSON.stringify(link)));
  db.content.set('v2',encodePortfolio(JSON.stringify(v2)));
  db.files.get('v2')!.version = '2';
  for (let i=0;i<2;i++) await assert.rejects(db.connect().open(),/이전 형식/);
  assert.equal(db.files.size,3);
  db.files.get('v2')!.version = '1';
  const reader = db.connect();
  assert.equal(await reader.open(),v2.content);
  const next = JSON.stringify({...JSON.parse(v2.content),memo:'next'});
  await reader.save(next);
  assert.equal(await db.connect().open(),next);
  db.content.set('proof','{}');
  await assert.rejects(db.connect().open());
}

// Offline retention rehearsal. Pack all original wire bytes and metadata, never prune the source.
const db = new LedgerMemory(source), writer = db.connect();
await writer.open();
await writer.start();
const expected = [writer.remote!];
for (let i=1;i<=20;i++) {
  const next = JSON.stringify({...JSON.parse(writer.remote!),memo:i});
  await writer.save(next);
  expected.push(next);
}
const full = await db.list();
const archive = gzipSync(JSON.stringify(full.map(f=>[f,db.content.get(f.id)])));
const pin = await sha256(Uint8Array.from(archive).buffer);
const baseline = writer.remote!;
async function restore(packed: Uint8Array) {
  assert.equal(await sha256(Uint8Array.from(packed).buffer),pin);
  const files: [DriveEntry,string][] = JSON.parse(gunzipSync(packed).toString('utf8'));
  const fresh = new LedgerMemory(source);
  for (const [f,payload] of files) {
    fresh.files.set(f.id,f);
    fresh.content.set(f.id,payload);
  }
  assert.equal(fresh.watermark(),undefined);
  assert.equal(await fresh.connect().open(),baseline);
  const {chain} = ledgerIndex(await fresh.list());
  assert.equal(chain.length,expected.length);
  for (const [i,f] of chain.entries()) assert.equal(JSON.parse(await fresh.read(f.id)).content,expected[i]);
}
await assert.rejects(restore(archive.subarray(0,-1)));
assert.equal(await db.connect().open(),baseline);
await restore(archive);
assert.equal(db.files.size,43);
process.stdout.write('PASS strict v2 migration, 21 restored generations from 43 synthetic files, truncated archive rejected, original intact\n');
