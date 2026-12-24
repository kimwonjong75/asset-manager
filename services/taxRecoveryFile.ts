import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { requireValue } from '../utils/stockAmounts';
import { previewRecovery, readEvidence, recoveryChoices, selectEvidence } from '../utils/taxRecovery';

const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const read = (file: string) => readFileSync(file);

// Publish only a validated, fsynced sibling. A hard link atomically refuses an existing destination.
export function publishCopy(destination: string, content: Buffer, check: () => void) {
  const stage = join(dirname(destination), '.stock-' + randomUUID() + '.tmp');
  const fd = openSync(stage, 'wx', 0o600);
  try {
    try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
    requireValue(read(stage).equals(content), '임시 파일 재검사 실패');
    check();
    linkSync(stage, destination);
    requireValue(read(destination).equals(content), '저장본 확인 실패');
  } finally { unlinkSync(stage); }
}

export function prepareCopy(source: string, evidenceFile: string, selection?: number[]) {
  const original = read(source), raw = read(evidenceFile);
  const evidence = readEvidence(raw.toString('utf8'));
  const choices = recoveryChoices(evidence);
  const selected = selection ?? choices.map((_, i) => i + 1);
  const result = previewRecovery(original.toString('utf8'), selectEvidence(evidence, selected));
  const sourceHash = digest(original), evidenceHash = digest(raw);
  const approval = digest(JSON.stringify([sourceHash, evidenceHash, selected, digest(result.content)]));
  const preview = { sourceHash, evidenceHash, selected, choices, approval,
    changed: result.changed, before: result.before, after: result.after };
  const unchanged = () => requireValue(read(source).equals(original) && read(evidenceFile).equals(raw), '원본 또는 증빙 변경 감지');
  return {
    preview,
    save(destination: string, token: string) {
      requireValue(approval === token && selected.length && result.changed, '승인 누락·변경 없음');
      publishCopy(destination, Buffer.from(result.content), unchanged);
      const reread = previewRecovery(read(destination).toString('utf8'), selectEvidence(evidence, selected));
      requireValue(!reread.changed, '반복 적용 검증 실패');
    },
    backup(destination: string) { publishCopy(destination, original, unchanged); },
  };
}
