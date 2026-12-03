import type { ReferenceChangeValueProps } from '../../types/referenceChange';
import { getChangeColor } from './utils';

export default function ReferenceChangeValue({ change, showLabel, pending }: ReferenceChangeValueProps) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
      {showLabel && <span className="text-gray-400">기준일 대비</span>}
      {change ? (
        <>
          <span className={getChangeColor(change.percent)}>{change.percent > 0 ? '+' : ''}{change.percent.toFixed(2)}%</span>
          <time className="whitespace-nowrap text-xs text-gray-400" dateTime={change.date}>{change.date}</time>
        </>
      ) : pending ? (
        <span className="text-xs text-gray-400">확인 중</span>
      ) : <span className="text-gray-400" aria-label="비교 시세 없음">—</span>}
    </span>
  );
}
