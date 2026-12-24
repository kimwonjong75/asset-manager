import { useMemo, useRef, useState } from 'react';
import { usePortfolio } from '../contexts/PortfolioContext';
import type { OwnerId } from '../types/owner';
import { koreanYear, reviewStockTax } from '../utils/taxReview';
import { mergeSellRecords } from '../utils/sellRecords';
import { previewComparisons, previewRecovery, readEvidence, recoveryChoices, selectEvidence, unmatchedCurrencySales } from '../utils/taxRecovery';
import { reviewComparisons } from '../utils/statementComparison';
import { parsePortfolioPayload } from '../utils/parsePortfolioPayload';

export function useTaxReview(planned: string[]) {
  const { data, actions } = usePortfolio();
  const [owner, choose] = useState<OwnerId | ''>('');
  const [year, changeYear] = useState(() => koreanYear(new Date()));
  const [example, setExample] = useState(false);
  const generation = useRef({ source: 0, evidence: 0 });
  const [live, setLive] = useState(false);
  const [source, setSource] = useState('');
  const [evidence, setEvidence] = useState<ReturnType<typeof readEvidence>>();
  const [indices, select] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [approved, approve] = useState(false);
  const choices = evidence ? recoveryChoices(evidence) : [];
  const read = async (file: File | undefined, kind: 'source' | 'evidence') => {
    const request = ++generation.current[kind];
    setError('');
    approve(false);
    select([]);
    if (kind === 'source') setSource('');
    else setEvidence(undefined);
    if (!file) return;
    try {
      const text = await file.text();
      if (request !== generation.current[kind]) return;
      if (kind === 'source') {
        previewRecovery(text, { schema: 1, events: [], reports: [], balances: [], policies: [] });
        setSource(text);
      } else setEvidence(readEvidence(text));
    } catch { if (request === generation.current[kind]) setError('파일 구조를 확인해 주세요. 원본은 변경되지 않았습니다.'); }
  };
  const preview = useMemo(() => {
    if (!source) return null;
    try {
      const raw = parsePortfolioPayload(source);
      const plan = evidence ? previewRecovery(source, selectEvidence(evidence, indices)) : null;
      return { ...raw, taxBook: plan?.taxBook ?? raw.taxBook, plan };
    } catch { return null; }
  }, [source, evidence, indices]);
  const compareOnly = useMemo(() => {
    if (!live || source || !evidence || !indices.length) return null;
    const selected = selectEvidence(evidence,indices);
    if (!selected.comparisons?.length) return null;
    try { return previewComparisons(data,selected); }
    catch { return false; }
  },[live,source,evidence,indices,data]);
  const context = preview ?? data;
  const comparisons = useMemo(() => source && !preview ? [] :
    reviewComparisons(compareOnly ? compareOnly.taxBook : context.taxBook, mergeSellRecords(context.sellHistory, context.assets)),
  [context, source, preview, compareOnly]);
  const review = useMemo(() => {
    if (!owner || (source && !preview)) return null;
    const policy = example ? { year, condition: 'ordinary' as const, ratePct: 22,
      annualDeductionKRW: 2500000, rounding: 'floor' as const } : undefined;
    const merged = mergeSellRecords(context.sellHistory, context.assets);
    const owned = context.sellHistory.filter(r => !r.owner || r.owner === owner);
    const repeated = owned.length - mergeSellRecords(owned, []).length;
    return reviewStockTax(context.taxBook, merged, owner, year,
      context.exchangeRates ?? data.exchangeRates, preview ? [] : context.assets.filter(a => planned.includes(a.id)), policy, repeated);
  }, [context, data.exchangeRates, example, owner, planned, preview, source, year]);
  const save = () => {
    if (!approved || !indices.length) return;
    if (!source && evidence && compareOnly && compareOnly.changed) {
      approve(false);
      try {
        if (!actions.addComparisons(selectEvidence(evidence,indices))) setError('자료 또는 연결 상태를 다시 확인하세요.');
      } catch { setError('대상 거래가 변경됐습니다. 최신 매도 이력을 다시 확인하세요.'); }
      return;
    }
    if (!preview?.plan?.changed) return;
    const url = URL.createObjectURL(new Blob([preview.plan.content], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'portfolio-reviewed-' + crypto.randomUUID() + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    approve(false);
  };
  return { live, switchMode: (value: boolean) => {
      generation.current.source++; generation.current.evidence++;
      setSource(''); setEvidence(undefined); select([]); approve(false); setError(''); setLive(value);
    }, comparisons, unmatched: preview && unmatchedCurrencySales(preview.sellHistory, preview.taxBook), owner, choose, year, changeYear: (value: number) => { setExample(false); changeYear(value); }, example, setExample, review, read, choices, indices, approved, approve,
    toggle: (i: number) => { approve(false); select(prev => prev.includes(i) ? prev.filter(n => n !== i) : [...prev, i]); },
    plan: preview?.plan ?? (compareOnly || undefined), save, local: !!source, reset: () => { setLive(false); generation.current.source++; generation.current.evidence++; setSource(''); setEvidence(undefined); select([]); approve(false); setError(''); },
    error: error || (compareOnly === false ? '비교 명세만 선택하고 기존 매도와의 일치 여부를 확인하세요.' : '') || (source && !preview ? '선택한 증빙의 계좌·연결·버전을 확인하세요.' : '') };
}
