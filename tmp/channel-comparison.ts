import { readFileSync, writeFileSync } from 'node:fs';
import { buildInitialHoldings, simulatePortfolio } from './channel-comparison-engine';
import { loadPortfolioData, resolveMonthStartCalIdx } from '../scripts/backtest/portfolioTurtle/data';
import type { PortfolioSecurity } from '../scripts/backtest/portfolioTurtle/data';
import { parseConfig } from '../scripts/backtest/portfolioTurtle/configTypes';
import { calculateATR } from '../utils/maCalculations';

const config = parseConfig(JSON.parse(readFileSync('scripts/backtest/portfolioTurtle/config.json', 'utf8')));
const archive = JSON.parse(readFileSync('DB/portfolioTurtle/results.json', 'utf8'));
const data = loadPortfolioData(archive.csvPath);
const allRules = ['55/20', '20/10', '20/20', '55/55', 'SMA50', 'SMA200', 'SMA10M', '55/Chandelier'] as const;
type Rule = typeof allRules[number];
const excludeCrypto = process.argv.includes('--exclude-crypto');
const rules = excludeCrypto ? allRules.filter(rule => ['55/20', '55/55', 'SMA10M'].includes(rule)) : allRules;
const currentCandidates = new Set('BMNR 103140 283580 372330 0067V0 BTC ETH SOL 241180 385560 449450 8058.T T KRX-GOLD EWZ'.split(' '));
const normalized = (ticker: string) => ticker.replace(/-KRW$|-USD$|\.KS$|\.KQ$/g, '');
const scopes = {
  legacy: data.securities,
  currentOverlap: data.securities.filter(s => currentCandidates.has(normalized(s.ticker))),
};
const indicators = new Map(data.securities.map(sec => {
  const closes = sec.ownClose as number[];
  const highs = sec.ownHigh as number[];
  const lows = sec.ownLow as number[];
  const monthCloses: number[] = [];
  const monthLine = closes.map((close, index) => {
    const next = sec.ownDates[index + 1];
    if (!next || next.slice(0, 7) === sec.ownDates[index].slice(0, 7)) return null;
    monthCloses.push(close);
    const window = monthCloses.slice(-10);
    return window.length === 10 ? window.reduce((sum, value) => sum + value, 0) / 10 : null;
  });
  const validStart = closes.findIndex((x, i) => x > 0 && highs[i] > 0 && lows[i] > 0);
  const atr22 = calculateATR(highs.slice(validStart), lows.slice(validStart), closes.slice(validStart), 22);
  const chandelier = highs.map((_, i) => i >= validStart + 21 && atr22[i - validStart] != null
    ? Math.max(...highs.slice(i - 21, i + 1)) - 3 * atr22[i - validStart]! : null);
  const priorHigh20 = highs.map((_, i) => i >= validStart + 20 ? Math.max(...highs.slice(i - 20, i)) : null);
  const priorLow10 = lows.map((_, i) => i >= validStart + 10 ? Math.min(...lows.slice(i - 10, i)) : null);
  const sma200 = closes.map((_, i) => i >= validStart + 199 ? closes.slice(i - 199, i + 1).reduce((a, b) => a + b, 0) / 200 : null);
  return [sec.ticker, { monthLine, chandelier, priorHigh20, priorLow10, sma200 }] as const;
}));

function signal(sec: PortfolioSecurity, i: number, rule: Rule, side: 'in' | 'out'): boolean {
  const x = indicators.get(sec.ticker)!;
  const price = sec.ownClose[i];
  if (price == null) return false;
  let line: number | null;
  if (rule === 'SMA50') line = sec.sma50[i];
  else if (rule === 'SMA200') line = x.sma200[i];
  else if (rule === 'SMA10M') line = x.monthLine[i];
  else if (side === 'in') line = rule.startsWith('20/') ? x.priorHigh20[i] : sec.highChannel55[i];
  else if (rule === '20/10') line = x.priorLow10[i];
  else if (rule === '55/55') line = sec.lowChannel55[i];
  else if (rule === '55/Chandelier') line = x.chandelier[i];
  else line = sec.lowChannel20[i];
  if (line == null) return false;
  return side === 'out' ? price <= line : rule.startsWith('SMA') ? price > line : price >= line;
}

const windows = [
  ...config.startDates.list.map(start => ({ group: 'overlap', start, end: '2026-09-25' })),
  { group: 'separate', start: '2016-01', end: '2019-12-31' },
  { group: 'separate', start: '2020-01', end: '2022-12-31' },
  { group: 'separate', start: '2023-01', end: '2026-09-25' },
];
const output: object[] = [];
const scenarioFilter = process.argv[2];
const strictWarmup = process.argv.includes('--common-warmup');
for (const [scope, candidates] of Object.entries(scopes)) {
  const original = excludeCrypto ? candidates.filter(sec => !sec.isCryptoTicker) : candidates;
  for (const weighting of scope === 'legacy' ? ['archived', 'equal'] : ['equal']) {
    if (scenarioFilter && scenarioFilter !== scope + '-' + weighting) continue;
    const securities = weighting === 'equal' ? original.map(sec => ({ ...sec, weightPct: 1 / original.length })) : original;
    for (const window of windows) {
      const start = resolveMonthStartCalIdx(data.calendar, window.start);
      const cutoff = data.calendar.findIndex(date => date > window.end);
      const calendar = cutoff < 0 ? data.calendar : data.calendar.slice(0, cutoff);
      const startSecurities = strictWarmup ? securities.filter(sec => {
        const startDate = calendar[start];
        let i = sec.ownDates.length - 1;
        while (i >= 0 && !(sec.ownDates[i] <= startDate)) i--;
        const lines = indicators.get(sec.ticker)!;
        return i >= 0 && lines.sma200[i] != null && lines.monthLine.slice(0, i + 1).some(x => x != null);
      }) : securities;
      const initial = buildInitialHoldings(startSecurities, data.fx, start, data.totalBudgetKRW, () => true);
      const common = { calendar, initial, securities, fx: data.fx, exitRule: config.exitRules.W1, reentryEnabled: true,
        tradable: () => true, cashAnnualRatePct: 0, stopMultipleN: 2, maxTotalRiskPct: 12, minOrderKRW: 50_000,
        drawdownScaling: false, drawdownStepDown: 0.1, drawdownReduce: 0.2 };
      for (const rule of rules) {
        for (const costMultiplier of [1, 2]) {
          for (const pyramid of [false, true]) {
            const result = simulatePortfolio({ ...common, costMultiplier,
              sizing: pyramid ? { ...config.sizingVariants.G, pyramid: 'lucas', lucasSizeMultiplier: 1 }
                : { ...config.sizingVariants.G, pyramidStepN: Infinity },
              customEntry: (sec, i) => signal(sec, i, rule, 'in'),
              customExit: (sec, i) => signal(sec, i, rule, 'out'),
            });
            const { cagr, mdd, calmar, years, firstEntryFills, totalReentryFills, totalSellFills, completedRoundTrips, invariants } = result;
            const violations = Object.values(invariants).reduce((a, b) => a + b, 0);
            if (violations) throw new Error(JSON.stringify({ rule, window, invariants }));
            output.push({ scope, weighting, ...window, actualStart: calendar[start], actualEnd: calendar.at(-1), included: initial.perTicker.size,
              rule, costMultiplier, pyramid, cagr, mdd, calmar, years, buys: firstEntryFills, adds: totalReentryFills - firstEntryFills,
              sells: totalSellFills, roundTrips: completedRoundTrips, executions: totalReentryFills + totalSellFills });
          }
        }
      }
    }
    const path = `tmp/channel-comparison-${scope}-${weighting}${strictWarmup ? '-warm' : ''}${excludeCrypto ? '-no-crypto' : ''}.json`;
    writeFileSync(path, JSON.stringify({ ruleCount: rules.length, universe: original.map(sec => sec.ticker), rows: output }, null, 2));
    console.log(path, original.length, output.length);
  }
}
