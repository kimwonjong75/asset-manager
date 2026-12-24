import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareCopy, publishCopy } from '../services/taxRecoveryFile';
import { decodePortfolio, encodePortfolio } from '../utils/portfolioCodec';
import { emptyTaxBook } from '../utils/taxBook';
import { mergeEvidence, previewRecovery, readEvidence, selectEvidence } from '../utils/taxRecovery';
import { parsePortfolioPayload } from '../utils/parsePortfolioPayload';
import type { StockTrade } from '../types/stockTax';
import { replayTax } from '../utils/stockLedger';

const original = JSON.stringify({ assets: [{ id: 'old', quantity: 1, purchasePrice: 999, memo: 'legacy' }],
  portfolioHistory: [{ date: '2024-01-05' }], custom: { retained: true } });
const trade: StockTrade = { kind: 'buy', id: 'first', owner: 'WONJONG', broker: 'synthetic', account: 'acct', method: 'FIFO',
  market: 'A', ticker: 'T', currency: 'USD', quantity: '2', amountKRW: 50001, sourceRow: 'a1', source: 'fill',
  feeKRW: 0, taxKRW: 0, costsIncluded: false, tradeDate: '2024-01-03', settlementDate: '2024-01-05' };
const evidence = { ...emptyTaxBook(), events: [trade, { ...trade, id: 'second', kind: 'sell' as const,
  quantity: '1', sourceRow: 'a2', tradeDate: '2024-01-04', settlementDate: '2024-01-08' }] };
assert.equal(replayTax(mergeEvidence(emptyTaxBook(), evidence).events).sales[0].basisKRW, 25001);
assert.equal(selectEvidence(evidence, [1]).events.length, 1);
assert.throws(() => selectEvidence(evidence,[3]));
assert.throws(() => readEvidence('{"schema":99}'));
assert.throws(() => mergeEvidence(evidence, { ...evidence, events: [{ ...trade, quantity: '9' }] }));
assert.throws(() => previewRecovery('{"assets":[],"taxBook":{"schema":2}}', evidence));
assert.throws(() => previewRecovery('raw', evidence));
assert.throws(() => previewRecovery('{"assets":42}', evidence));
const root = mkdtempSync(join(tmpdir(), 'stock-recovery-'));
try {
  for (const compressed of [false,true]) {
    const raw = encodePortfolio(original, compressed);
    const before = parsePortfolioPayload(raw);
    assert.deepEqual(before.taxBook, emptyTaxBook());
    const plan = previewRecovery(raw, evidence);
    const after = parsePortfolioPayload(plan.content);
    assert.equal(plan.changed, true);
    assert.deepEqual(after.assets, before.assets);
    assert.equal(after.taxBook.calculated?.sales[0].allocations[0].basisKRW, 25001);
    assert.equal(after.taxBook.calculated?.lots[0].remainingKRW, 25000);
    assert.deepEqual(after.buyHistory, []);
    assert.equal(after.portfolioHistory.length, 1);
    assert.deepEqual(JSON.parse(decodePortfolio(plan.content)).custom, { retained: true });
    assert.equal(previewRecovery(plan.content, evidence).changed, false);
    assert.equal(encodePortfolio(decodePortfolio(plan.content), compressed), plan.content);
    const src = join(root, 'source'), proof = join(root, 'proof'), out = join(root, 'new' + compressed);
    writeFileSync(src, raw);
    writeFileSync(proof, JSON.stringify(evidence));
    const staged = prepareCopy(src, proof);
    const token = staged.preview.approval;
    assert.throws(() => staged.save(out, 'not-approved'));
    assert.throws(() => staged.save(src, token));
    assert.throws(() => publishCopy(out, Buffer.from('partial'), () => { throw new Error('simulated save failure'); }));
    assert.equal(existsSync(out), false);
    assert.equal(readFileSync(src, 'utf8'), raw);
    writeFileSync(src, 'concurrent');
    assert.throws(() => staged.save(out, token));
    assert.equal(existsSync(out), false);
    writeFileSync(src, raw);
    staged.save(out, token);
    assert.equal(readFileSync(out, 'utf8'), plan.content);
    assert.throws(() => staged.save(out, token));
    assert.equal(readFileSync(src, 'utf8'), raw);
    assert.equal(prepareCopy(out, proof).preview.changed, false);
    assert.ok(!readdirSync(root).some(n => n.endsWith('.tmp')));
  }
} finally {
  for (const file of readdirSync(root)) unlinkSync(join(root, file));
  rmdirSync(root);
}
process.stdout.write('PASS raw and compressed copy, repeated recovery, approval, atomic save and conflict rollback\n');
