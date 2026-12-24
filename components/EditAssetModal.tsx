
import { StockTaxFields } from './StockTaxFields';
import { readTaxFields } from '../utils/stockLedger';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Asset, Currency, normalizeExchange } from '../types';
import { getAllowedCategories, inferCategoryIdFromExchange, getCategoryName } from '../types/category';
import { BucketId, ALL_BUCKETS, BUCKET_LABELS, BUCKET_DESCRIPTIONS, getAssetBucket } from '../types/bucket';
import { ALL_OWNERS, OWNER_LABELS, OWNER_DESCRIPTIONS, getAssetOwner } from '../types/owner';
import { searchSymbols } from '../services/symbolListService';
import { usePortfolio } from '../contexts/PortfolioContext';
import { useConfirm } from '../hooks/useConfirm';
import ConfirmDialog from './common/ConfirmDialog';
import Modal from './common/Modal';
import Button from './common/Button';
import { Trash2 } from 'lucide-react';

const EditAssetModal: React.FC = () => {
  const { modal, actions, status, data } = usePortfolio();
  const categories = data.categoryStore.categories;
  const asset = modal.editingAsset;
  const isOpen = !!modal.editingAsset;
  const onClose = actions.closeEditModal;
  const onSave = actions.updateAsset;
  const onDelete = actions.deleteAsset;
  const isLoading = status.isLoading;
  const { confirm, confirmRequest } = useConfirm();
  const [formData, setFormData] = useState<Asset | null>(null);
  // 투더문 자산은 자산 구분을 접어둠(배분에 미사용) — '변경'으로 펼쳐 수정 가능
  const [showCategoryDetail, setShowCategoryDetail] = useState(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<{ ticker: string; name: string; exchange: string }[]>([]);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const categoryOptions = useMemo(() => {
    const allowed = getAllowedCategories(categories);
    if (!formData) return allowed;
    const allowedIds = new Set(allowed.map(c => c.id));
    if (allowedIds.has(formData.categoryId)) return allowed;
    const extra = categories.find(c => c.id === formData.categoryId);
    return extra ? [extra, ...allowed] : allowed;
  }, [formData, categories]);

  useEffect(() => {
    if (asset) {
        setFormData({
            ...asset,
            purchaseDate: new Date(asset.purchaseDate).toISOString().slice(0, 10)
        });
        setSearchQuery('');
        setSearchResults([]);
        setIsSearching(false);
        setShowCategoryDetail(false);
    }
  }, [asset]);

  // 변경사항 감지
  const isDirty = useMemo(() => {
    if (!asset || !formData) return false;
    const normalizedDate = new Date(asset.purchaseDate).toISOString().slice(0, 10);
    return (
      formData.customName !== asset.customName ||
      formData.ticker !== asset.ticker ||
      formData.quantity !== asset.quantity ||
      formData.purchasePrice !== asset.purchasePrice ||
      formData.currency !== asset.currency ||
      formData.purchaseDate !== normalizedDate ||
      formData.categoryId !== asset.categoryId ||
      getAssetBucket(formData) !== getAssetBucket(asset) ||
      getAssetOwner(formData) !== getAssetOwner(asset) ||
      formData.sellAlertDropRate !== asset.sellAlertDropRate ||
      (formData.memo || '') !== (asset.memo || '')
    );
  }, [asset, formData]);

  // 변경사항 있을 때 닫기 전 확인
  const handleClose = useCallback(() => {
    if (isDirty) {
      void confirm('수정 중인 내용이 있습니다. 저장하지 않고 닫으시겠습니까?').then(ok => {
        if (ok) onClose();
      });
    } else {
      onClose();
    }
  }, [isDirty, onClose, confirm]);

  if (!isOpen || !formData) return null;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData(prev => {
        if (!prev) return null;

        let newValue: string | number | Currency | undefined = value;
        if (name === 'quantity' || name === 'purchasePrice') {
            newValue = parseFloat(value) || 0;
        } else if (name === 'sellAlertDropRate') {
            const parsed = value === '' ? undefined : parseFloat(value);
            newValue = typeof parsed === 'number' && !isNaN(parsed) ? parsed : undefined;
        } else if (name === 'currency') {
            newValue = value as Currency;
        } else if (name === 'categoryId') {
            newValue = Number(value);
        }

        return { ...prev, [name]: newValue };
    });
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (formData) {
      const { taxAccount } = readTaxFields(new FormData(e.currentTarget));
      onSave({ ...formData, taxAccount: formData.taxAccount ?? taxAccount });
    }
  };

  const handleSearchChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const q = e.target.value;
    setSearchQuery(q);
    if (!q || q.length < 2) {
      setSearchResults([]);
      return;
    }
    setIsSearching(true);
    try {
      const results = await searchSymbols(q);
      setSearchResults(results);
    } catch {
      setSearchResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  const applySymbol = async (r: { ticker: string; name: string; exchange: string }) => {
    const ex = normalizeExchange(r.exchange);
    const catId = inferCategoryIdFromExchange(ex, categories);
    // confirm은 비동기라 setState 업데이터(순수해야 함) 안에서 호출할 수 없다 — 클로저의
    // formData.ticker를 먼저 읽어 확인창을 띄우고, 결과를 받은 뒤에만 setFormData한다(기존과
    // 동일하게 티커가 비어 있어도 항상 확인창을 띄운다).
    const current = (formData?.ticker || '').trim();
    let nextTicker = current;
    const ok = await confirm(`티커를 '${current || '(비어있음)'}'에서 '${r.ticker}'로 변경하시겠습니까?`);
    if (ok) nextTicker = r.ticker;
    setFormData(prev => (prev ? { ...prev, ticker: nextTicker, name: r.name, exchange: ex, categoryId: catId } : null));
    setSearchQuery('');
    setSearchResults([]);
  };

  const handleDelete = async () => {
    if (!asset) return;
    const ok = await confirm(
      `'${(asset.customName?.trim() || asset.name)}' 자산을 정말 삭제하시겠습니까?\n이 작업은 되돌릴 수 없습니다.`,
      { title: '자산 삭제', confirmLabel: '삭제', tone: 'danger' },
    );
    if (ok) onDelete(asset.id);
  };

  const inputClasses = "w-full bg-gray-700 border border-gray-600 rounded-md py-2 px-3 text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition";
  const labelClasses = "block text-sm font-medium text-gray-300 mb-1";

  return (
    <>
    {/* 모달 닫기 보호(RULES.md §8): Esc·백드롭·X 모두 dirty 확인 래퍼 handleClose */}
    <Modal
      open={isOpen}
      onClose={handleClose}
      title={`자산 수정: ${asset?.customName?.trim() || asset?.name || ''}`}
      size="md"
      footer={
        <>
          <Button variant="danger" icon={<Trash2 />} onClick={handleDelete} disabled={isLoading} className="mr-auto">
            삭제
          </Button>
          <Button variant="secondary" onClick={handleClose}>취소</Button>
          <Button type="submit" form="edit-asset-form" variant="primary" loading={isLoading}>저장</Button>
        </>
      }
    >
        <form id="edit-asset-form" onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="category-edit" className={labelClasses}>자산 구분</label>
            {getAssetBucket(formData) === 'SATELLITE' && !showCategoryDetail ? (
              // 투더문: 자산 구분은 배분에 쓰이지 않으므로 접어둠 (값은 정확히 보존 — 코어 편입 시 배분 축)
              <div className="flex items-center justify-between bg-gray-700/50 border border-gray-600 rounded-md py-2 px-3">
                <span className="text-sm text-gray-300">
                  <span className="text-white font-medium">{getCategoryName(formData.categoryId, categories)}</span>
                  <span className="text-xs text-gray-500 ml-2">투더문은 배분에 미사용</span>
                </span>
                <button type="button" onClick={() => setShowCategoryDetail(true)} className="text-xs text-primary hover:underline flex-shrink-0">변경</button>
              </div>
            ) : (
              <select id="category-edit" name="categoryId" value={formData.categoryId} onChange={handleChange} className={inputClasses}>
                {categoryOptions.map((cat) => (
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label className={labelClasses}>전략 버킷</label>
            <div className="grid grid-cols-2 gap-2">
              {ALL_BUCKETS.map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setFormData(prev => (prev ? { ...prev, bucket: b } : prev))}
                  className={`py-2 px-3 rounded-md border text-sm font-medium transition ${
                    getAssetBucket(formData) === b
                      ? 'bg-primary border-primary text-white'
                      : 'bg-gray-700 border-gray-600 text-gray-300 hover:border-gray-500'
                  }`}
                  title={BUCKET_DESCRIPTIONS[b]}
                >
                  {BUCKET_LABELS[b]}
                </button>
              ))}
            </div>
            <p className="text-xs text-gray-400 mt-1">{BUCKET_DESCRIPTIONS[getAssetBucket(formData)]}</p>
          </div>
          <div>
            <label className={labelClasses}>계정</label>
            <div className="grid grid-cols-2 gap-2">
              {ALL_OWNERS.map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => setFormData(prev => (prev ? { ...prev, owner: o } : prev))}
                  className={`py-2 px-3 rounded-md border text-sm font-medium transition ${
                    getAssetOwner(formData) === o
                      ? 'bg-primary border-primary text-white'
                      : 'bg-gray-700 border-gray-600 text-gray-300 hover:border-gray-500'
                  }`}
                  title={OWNER_DESCRIPTIONS[o]}
                >
                  {OWNER_LABELS[o]}
                </button>
              ))}
            </div>
            <p className="text-xs text-gray-400 mt-1">{OWNER_DESCRIPTIONS[getAssetOwner(formData)]}</p>
            <StockTaxFields exchange={formData.exchange} mode="edit" key={formData.id + getAssetOwner(formData)} categoryId={formData.categoryId}
              owner={getAssetOwner(formData)} bound={formData.taxAccount} />
          </div>
          <div>
            <label htmlFor="customName-edit" className={labelClasses}>표시용 종목명 (사용자 지정)</label>
            <input
              id="customName-edit"
              name="customName"
              type="text"
              value={formData.customName || ''}
              onChange={handleChange}
              className={inputClasses}
              placeholder="비워두면 공식 종목명을 사용합니다"
            />
            <p className="text-xs text-gray-400 mt-1">티커/거래소·가격 계산에는 영향이 없고 화면 표시 및 내보내기에만 적용됩니다.</p>
          </div>
           <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelClasses}>거래소/시장</label>
              <input value={formData.exchange} readOnly className="w-full bg-gray-600 border border-gray-500 rounded-md py-2 px-3 text-gray-300 cursor-not-allowed" />
            </div>
            <div>
              <label htmlFor="ticker-edit" className={labelClasses}>티커 (종목코드)</label>
              <input id="ticker-edit" name="ticker" type="text" value={formData.ticker} onChange={handleChange} className={inputClasses} required />
              <div className="mt-2">
                <label htmlFor="ticker-search" className={labelClasses}>티커/종목 검색</label>
                <input id="ticker-search" type="text" value={searchQuery} onChange={handleSearchChange} placeholder="예: BMNR 또는 회사명" className={inputClasses} />
                {isSearching && <p className="text-xs text-gray-400 mt-1">검색 중...</p>}
                {searchResults.length > 0 && (
                  <ul className="mt-1 bg-gray-700 border border-gray-600 rounded-md max-h-40 overflow-y-auto">
                    {searchResults.map((r) => (
                      <li key={`${r.ticker}-${r.exchange}`} className="px-3 py-2 cursor-pointer hover:bg-gray-600" onMouseDown={() => applySymbol(r)}>
                        <div className="text-white font-semibold">{r.name} ({r.ticker})</div>
                        <div className="text-xs text-gray-300">{r.exchange}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="quantity-edit" className={labelClasses}>수량</label>
              <input id="quantity-edit" name="quantity" type="number" value={formData.quantity} onChange={handleChange} className={inputClasses} required min="0" step="any" />
            </div>
            <div>
              <label htmlFor="purchasePrice-edit" className={labelClasses}>매수가</label>
              <input id="purchasePrice-edit" name="purchasePrice" type="number" value={formData.purchasePrice} onChange={handleChange} className={inputClasses} required min="0" step="any" />
            </div>
            <div>
              <label htmlFor="currency-edit" className={labelClasses}>매수 통화</label>
              <select id="currency-edit" name="currency" value={formData.currency} onChange={handleChange} className={inputClasses}>
                  {Object.values(Currency).map((cur) => (
                    <option key={cur} value={cur}>{cur}</option>
                  ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="purchaseDate-edit" className={labelClasses}>매수일</label>
              <input id="purchaseDate-edit" name="purchaseDate" type="date" value={formData.purchaseDate} onChange={handleChange} className={inputClasses} required />
            </div>
            <div>
                <label htmlFor="sellAlertDropRate-edit" className={labelClasses}>
                    개별 매도 알림률 (%)
                </label>
                <input
                    id="sellAlertDropRate-edit"
                    name="sellAlertDropRate"
                    type="number"
                    placeholder="기본값 사용"
                    value={formData.sellAlertDropRate ?? ''}
                    onChange={handleChange}
                    className={inputClasses}
                    min="0"
                    step="1"
                    title="비워두면 전역 설정을 따릅니다."
                />
            </div>
          </div>
          <div>
            <label htmlFor="memo-edit" className={labelClasses}>메모</label>
            <textarea
              id="memo-edit"
              name="memo"
              value={formData.memo || ''}
              onChange={handleChange}
              className={inputClasses}
              rows={3}
              placeholder="종목에 대한 메모를 입력하세요..."
            />
          </div>
        </form>
    </Modal>
    {confirmRequest && <ConfirmDialog {...confirmRequest} />}
    </>
  );
};

export default EditAssetModal;
