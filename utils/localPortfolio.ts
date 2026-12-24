import { inferOwnerFromText } from '../types/owner';
import { FILE_EXTRAS, type PortfolioSavePatch, type PortfolioSaveSnapshot } from '../types/portfolioSave';
import { parsePortfolioPayload } from './parsePortfolioPayload';
import { decodePortfolio } from './portfolioCodec';
import { requireValue } from './stockAmounts';
import { guardRestore } from './driveLedger';
import { reviewComparisons } from './statementComparison';
import { recoveryChoices } from './taxRecovery';

// A local JSON import does not save to Drive. Keep settings missing from partial legacy exports.
export function localPortfolioPatch(contents: string, current: PortfolioSaveSnapshot): PortfolioSavePatch {
  const json = decodePortfolio(contents);
  const input = JSON.parse(json);
  const list = Array.isArray(input);
  const raw = list ? { assets: input } : input;
  requireValue(Array.isArray(raw?.assets) && ['sellHistory','buyHistory','portfolioHistory','watchlist',
    'actionQueue','turtlePositions'].every(key => raw[key] === undefined || Array.isArray(raw[key])), '원장 구조 오류');
  const parsed = parsePortfolioPayload(list ? JSON.stringify(raw) : json);
  const { assets, taxBook, exchangeRates, allocationTargets,
    categoryStore, knowledgeBase, actionQueue, turtlePositions, turtleSettings, valuationSettings, sellAlertDropRate } = parsed;
  const sellHistory = raw.sellHistory === undefined ? current.sellHistory : parsed.sellHistory;
  const buyHistory = raw.buyHistory === undefined ? current.buyHistory : parsed.buyHistory;
  const portfolioHistory = raw.portfolioHistory === undefined ? current.portfolioHistory : parsed.portfolioHistory;
  const watchlist = raw.watchlist === undefined ? current.watchlist : parsed.watchlist;
  if (taxBook.comparisons?.length) {
    requireValue(raw.sellHistory !== undefined, '대조할 매도 내역 누락');
    if (current.assets.length || current.sellHistory.length || current.buyHistory.length) {
      requireValue(JSON.stringify(assets) === JSON.stringify(current.assets) &&
        JSON.stringify(taxBook.comparisons) === JSON.stringify(current.taxBook.comparisons),
      '검토본으로 기존 자산을 교체할 수 없습니다. 비교 명세만 추가하세요.');
    }
    reviewComparisons(taxBook, sellHistory, true);
  }
  // Replacing an active book with a legacy or older partial backup would silently discard evidence.
  if (current.sellHistory.length || current.buyHistory.length || recoveryChoices(current.taxBook).length) {
    guardRestore(current,{ ...parsed, sellHistory, buyHistory });
  }
  return {
    [FILE_EXTRAS]: { ...current[FILE_EXTRAS], ...parsed[FILE_EXTRAS] },
    assets: assets.map(a => a.owner !== undefined ? a : { ...a, owner: inferOwnerFromText(a.customName, a.name, a.memo) }),
    portfolioHistory, sellHistory, buyHistory, watchlist, taxBook, exchangeRates,
    allocationTargets: allocationTargets && !('weights' in allocationTargets) ? { weights: allocationTargets } : allocationTargets,
    categoryStore, knowledgeBase, actionQueue, turtlePositions, sellAlertDropRate,
    turtleSettings: turtleSettings && { ...current.turtleSettings, ...turtleSettings },
    valuationSettings,
  };
}
