import { prepareCopy, publishCopy } from '../services/taxRecoveryFile';
import { requireValue } from '../utils/stockAmounts';

try {
  const [, , command, source, evidence, destination, indices, approval] = process.argv;
  const selection = indices && indices !== 'all' ? indices.split(',').map(Number) : undefined;
  const plan = prepareCopy(source, evidence, selection);
  if (command === 'preview') {
    plan.backup(destination + '.original');
    publishCopy(destination, Buffer.from(JSON.stringify(plan.preview, null, 2)), () => {});
    process.stdout.write('검토 파일과 원본 사본을 생성했습니다. 선택 목록과 배분 결과를 확인하세요.\n');
  } else {
    requireValue(command === 'apply' && indices && approval, '선택과 승인 필요');
    plan.save(destination, approval);
    process.stdout.write('새 사본 저장 및 재조회 검증 완료\n');
  }
} catch {
  process.stderr.write('복구 중단. 형식·원본 변경·중복·선택·승인값·출력 경로를 확인하세요. 원본은 변경하지 않았습니다.\n');
  process.exitCode = 1;
}
