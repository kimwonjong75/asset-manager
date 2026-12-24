import { zipSync } from 'fflate';
import type { ConfirmedLedger } from '../types/driveLedger';
import type { Asset, SellRecord } from '../types';
import type { TaxBook } from '../types/stockTax';
import { ensure } from './driveLedger';
import { bytesOf, sha256 } from './ledgerCodec';
import { mergeSellRecords } from './sellRecords';

// Unknown fields are preserved verbatim. Stop instead of editing a file containing credentials.
function checkKeys(key: string, value: unknown): unknown {
  ensure(!/^(?:accessToken|refreshToken|idToken|jwtToken|authorization|apiKey|clientSecret|password|privateKey|googleAccessToken|geminiApiKey)$/i.test(key.replace(/[-_]/g,'')),
    '인증 정보로 보이는 항목이 있어 발급을 중단했습니다. 원장을 확인하세요.');
  return value;
}

export async function confirmedArchive(copy: ConfirmedLedger) {
  copy.assertLocal();
  const raw = JSON.parse(copy.content,checkKeys);
  const book: TaxBook = raw.taxBook;
  const merged = mergeSellRecords(raw.sellHistory as SellRecord[],raw.assets as Asset[]);
  const counts = {
    assets:raw.assets.length as number, buys:raw.buyHistory.length as number,
    sells:merged.filter(row=>!!row.id).length, unresolvedSells:merged.filter(row=>!row.id).length,
    taxEvents:book.events.length, reports:book.reports.length, comparisons:book.comparisons?.length ?? 0,
  };
  const stem = 'am-confirmed-' + String(copy.generation).padStart(12,'0') + '-' + copy.checkedAt.replace(/[-:.]/g,'');
  const fileName = stem + '.json';
  const json = bytesOf(copy.content);
  const record = {
    format:'asset-manager-confirmation-v1',fileName,ledgerId:copy.ledgerId,generation:copy.generation,
    receiptCreatedAtUTC:copy.receiptCreatedAt,checkedAtUTC:copy.checkedAt,
    driveBodySHA256:copy.bodySHA256,driveReceiptSHA256:copy.receiptSHA256,exportSHA256:await sha256(json),
    counts,
    scope:'확인 시각 기준으로 Drive에서 보이는 원장과 현재 탭을 대조했습니다. 이후의 변경은 포함하지 않습니다.',
    limitation:'독립 기록과 대조하지 않았습니다. 마지막 저장 한 쌍이 함께 사라진 경우 누락을 판별하지 못할 수 있습니다. 사본만 열면 현재 Drive 상태는 미확인입니다.',
    sales:'sells는 거래 ID가 있는 매도를 한 번씩 집계합니다. ID 없는 매도는 unresolvedSells에 별도 집계합니다. 이벤트와 비교 명세는 매도로 더하지 않습니다.',
  };
  const zip = zipSync({
    [fileName]:new Uint8Array(json),
    [stem+'-record.json']:new Uint8Array(bytesOf(JSON.stringify(record,null,2))),
  },{level:1});
  const blob = new Blob([new Uint8Array(zip)],{type:'application/zip'});
  await copy.recheck();
  copy.assertLocal();
  return {fileName:stem+'.zip',blob,record};
}
