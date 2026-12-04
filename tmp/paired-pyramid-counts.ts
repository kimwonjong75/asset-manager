import {existsSync, readFileSync} from 'node:fs';
import {buildInitialHoldings,simulatePortfolio} from './paired-pyramid-engine';
import {loadPortfolioData,resolveMonthStartCalIdx} from '../scripts/backtest/portfolioTurtle/data';
import {parseConfig} from '../scripts/backtest/portfolioTurtle/configTypes';
import type {PortfolioRunResult} from './paired-pyramid-engine';
const historical = JSON.parse(readFileSync('DB/portfolioTurtle/results.json','utf8'));
if (!existsSync(historical.csvPath)) throw new Error('Legacy CSV not present');
const cfg = parseConfig(JSON.parse(readFileSync('scripts/backtest/portfolioTurtle/config.json','utf8')));
const data=loadPortfolioData(historical.csvPath);
const median=(xs:number[])=>{const a=xs.slice().sort((a,b)=>a-b); const i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2;};
const pack=(a:PortfolioRunResult)=>({cagr:a.cagr,mdd:a.mdd,calmar:a.calmar,entries:a.firstEntryFills, adds:a.totalReentryFills-a.firstEntryFills, buys:a.totalReentryFills,sells:a.totalSellFills,roundTrips:a.completedRoundTrips,cost:a.totalCostKRW,cash:a.avgCashPct,violations:Object.values(a.invariants).reduce((sum,n)=>sum+n,0),lambda:a.lambdaScaleDays,equity:a.finalEquityKRW});
const {calendar,fx, totalBudgetKRW}=data;
console.log(JSON.stringify({last:calendar.at(-1),lastPriceDates:[...new Set(data.securities.map(s=>s.ownDates.at(-1)))].sort(),numbers:[data.csvRowCount,data.csvUniqueCount,data.securities.length],missing:data.missing}));
for (const weights of ['legacy','equal']) {
  const securities=weights==='legacy'?data.securities:data.securities.map(s=>({...s,weightPct:1/data.securities.length}));
  for(const costMultiplier of [1,2]) {
    const rows = cfg.startDates.list.map(month => {
      const ix=resolveMonthStartCalIdx(calendar,month);
      const tradable=()=>true;
      const initial=buildInitialHoldings(securities,fx,ix,totalBudgetKRW,tradable);
      const common={securities,calendar,fx,initial,exitRule:cfg.exitRules.W1,stopMultipleN:2,reentryEnabled:true,tradable,costMultiplier,cashAnnualRatePct:0,maxTotalRiskPct:12,minOrderKRW:50_000,drawdownScaling:false,drawdownStepDown:0.1,drawdownReduce:0.2};
      const base=pack(simulatePortfolio({...common,sizing:{...cfg.sizingVariants.G,pyramid:'fixed-cap-div4',pyramidStepN:Infinity}}));
      const add=pack(simulatePortfolio({...common,sizing:{...cfg.sizingVariants.G,pyramid:'lucas',lucasSizeMultiplier:1}}));
      const bh=pack(simulatePortfolio({...common,sizing:cfg.sizingVariants.G,tradable:()=>false,reentryEnabled:false}));
      return {month,date:calendar[ix],included:initial.perTicker.size,base,add,bh};
    });
    const summaries=Object.fromEntries(['base','add','bh'].map(mode=>{const rs=rows.map(r=>r[mode as 'base'|'add'|'bh']);return [mode,Object.fromEntries(Object.keys(rs[0]).map(k=>{const field=k as keyof typeof rs[0]; const vals=rs.map(r=>r[field]);return [k,['entries','adds','buys','sells','roundTrips','violations','lambda'].includes(k)?vals.reduce((s,n)=>s+n,0):median(vals)];}))];}));
    console.log(JSON.stringify({weights,costMultiplier,summaries,pairs:{cagrWins:rows.filter(r=>r.add.cagr>r.base.cagr).length,mddWins:rows.filter(r=>r.add.mdd<r.base.mdd).length,calmarWins:rows.filter(r=>r.add.calmar>r.base.calmar).length,deltaCagr:median(rows.map(r=>r.add.cagr-r.base.cagr)),deltaMdd:median(rows.map(r=>r.add.mdd-r.base.mdd))},rows}));
  }
}
