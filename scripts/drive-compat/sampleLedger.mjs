import { buildBuyRecord, buildSellMutation } from '../../utils/assetMutations';
import { emptyTaxBook } from '../../utils/taxBook';
import { recordTrade } from '../../utils/stockLedger';

// The existing comparison predates the partial sale. Never use an account or a real ledger here.
export function sampleLedger(trial) {
  const asset={id:'holding',categoryId:2,ticker:'SAMPLE',name:'Synthetic',currency:'USD',exchange:'NASDAQ',owner:'WONJONG',
    quantity:2,purchasePrice:20,priceOriginal:30,currentPrice:30000,purchaseExchangeRate:1000,
    taxAccount:{owner:'WONJONG',broker:'Mock',account:'A',method:'FIFO'}};
  const prior={id:'prior',assetId:'old',ticker:'DEMO',name:'Synthetic',categoryId:2,sellDate:'2025-05-01',sellPrice:30000,
    sellQuantity:1,sellPriceOriginal:30,sellExchangeRate:1000,originalCurrency:'USD',originalPurchasePrice:20,originalPurchaseExchangeRate:900};
  const comparison={broker:'Mock',source:'Demo',year:2025,status:'provisional',scope:'all',version:1,asOf:'2025-05-10',
    rows:[{recordId:prior.id,sellDate:prior.sellDate,ticker:prior.ticker,quantity:1,currency:'USD',proceedsKRW:30000,basisKRW:18000,feeKRW:100}]};
  const cost={feeKRW:0,taxKRW:0,costsIncluded:false};
  const buy=buildBuyRecord(asset,{id:'b',buyDate:'2025-06-02',buyQuantity:2,buyPrice:20,buyExchangeRate:1000});
  const book=recordTrade({...emptyTaxBook(),comparisons:[comparison]},asset,buy,{...cost,settlementDate:'2025-06-03',amountKRW:40000});
  const original={trial,synthetic:true,customField:{retained:[0,false,'테스트']},assets:[asset],sellHistory:[prior],buyHistory:[buy],portfolioHistory:[]};
  const before={...original,taxBook:book};
  const sale=buildSellMutation({asset,assets:original.assets,sellHistory:original.sellHistory,sellExchangeRate:1000,
    sellPrice:25,sellQuantity:1,sellDate:'2025-06-04',settlementCurrency:'USD',transactionId:'new-partial'});
  const updated=recordTrade(book,asset,sale.sellRecord,{...cost,settlementDate:'2025-06-05',amountKRW:25000});
  const after={...before,taxBook:updated,assets:sale.nextAssets,sellHistory:sale.nextSellHistory};
  return {original,before,after};
}
