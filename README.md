# KIM'S 퀀트자산관리 - 포트폴리오 관리 시스템

[해외주식 원가·세무 대조와 사본 복구 방법](docs/해외주식_원장복구.md)

## 프로젝트 개요

KIM'S 퀀트자산관리는 계량적 투자 전략을 기반으로 한 종합 자산 관리 시스템입니다. Google Drive 연동을 통해 데이터를 안전하게 저장하고, 실시간 시세 정보를 제공하며, 다양한 자산 종류를 지원하는 포트폴리오 관리 도구입니다.

### 핵심 기능
- **멀티 자산 지원**: 한국주식, 미국주식, 해외주식, 채권, 암호화폐, 실물자산, 현금
- **편집 가능한 자산 카테고리**: 기본 9개 카테고리 이름 변경 + 사용자 정의 카테고리 추가/삭제 (ID 기반, baseType으로 거래소 매핑 유지)
- **실시간 시세 업데이트**: 외부 API를 통한 실시간 가격 정보
- **환율 자동 반영**: USD, JPY 등 주요 통화 환율 자동 적용
- **Google Drive 동기화**: 안전한 클라우드 저장소 연동 (LZ-String 압축 적용)
- **자동 백업**: 1일 1회 시세 업데이트 시 자동 백업 (Google Drive, Rolling 최대 10개), 수동 백업/복원/삭제 지원
- **앱 시작 시 자동 시세 업데이트**: 오늘 업데이트 안 했으면 자동 갱신
- **히스토리 백필 + 종가 교정**: 앱을 안 열었던 날의 실제 과거 시세 채움 + 장중 기록된 가격을 종가로 교정
- **포트폴리오 분석**: 자산 배분, 수익률, 손익 추이 분석
- **오늘 화면**: 로그인 후 기본 탭. 매매 계획 신호를 긴급/오늘 실행/준비/확인 필요/계획 없는 투더문 보유/대기 주문/관찰 등급으로 모아 보여줌 (모바일은 하단 탭바 오늘/보유자산/관심종목/더보기 4버튼)
- **매매 계획(TradePlan)**: 매수 전에 손절선·익절선·추세선·불타기선 4개 선을 미리 정해 저장 — 총자산 대비 최대손실%로 수량 자동 산정, 익절 시 절반매도, 추세선(이동평균) 이탈 시 나머지 전량매도, 불타기(옵션, 기본 꺼짐)는 4중 안전검사. 매도/추가매수 기록과 자동 연동(자동매매 아님 — 실행은 항상 사람이 버튼을 누름). 근거·한계: [매매 계획 설계 문서](./docs/매매계획_설계.md)
- **카카오톡 알림**: 활성 매매 계획의 손절선·익절선·불타기선을 개장 중 매시간, 추세선 이탈을 마감 확정 종가로 하루 1회 카카오톡("나에게 보내기")으로 알림 (Google Apps Script, 사용자 1회 설정 필요·손절 체결을 보장하지 않음 — 증권사 예약주문이 우선)
- **시세 신선도 게이트**: "하루 1회" 날짜 게이트 대신 장중 30분/장 마감 이후 미갱신 기준으로 자동 갱신 여부 판단, 상단바·오늘 화면에 데이터 기준 시각 상시 표시
- **한국·미국 휴장일**은 [한국거래소 휴장일](https://open.krx.co.kr/contents/MKD/01/0110/01100305/MKD01100305.jsp)과 [NYSE 일정](https://www.nyse.com/trade/hours-calendars)에서 매일 한국 시간 06:17경과 main 배포 시 자동 조회합니다. 거래소별 현지 날짜로 판정하며 미국 13시 조기 폐장도 반영합니다. 국내 연초 첫 거래일은 10시 개장으로 계산합니다. 수능일 등 별도 공지에만 나오는 시간 변경은 자동 수집 대상에서 제외됩니다.
  - 일정이나 확인 월이 바뀌면 검증 후 GitHub Pages에 배포합니다. 실패한 시장은 마지막 정상 일정을 유지합니다. 확인된 일정은 전용 `exchange-calendar` 브랜치와 배포본의 `exchangeCalendar.json`에 보관합니다. 앱에서는 새로 열 때 최신 배포본이 적용됩니다.
  - 로컬 검사 시 Python 3.12와 requests, lxml로 `python scripts/exchange_calendar.py`를 실행한 뒤 `npm run test:markethours`와 `npm run test:freshness`를 실행합니다. 앱 실행에는 Python이나 거래소 인증키가 필요하지 않습니다.
- **리밸런싱 목표 관리**: 자산군별 목표 비중 및 목표 총 자산 금액 설정/저장
- **추가매수 기록**: 보유 종목의 추가매수 시 가중평균 단가 자동 계산 및 메모 이력 기재
- **스마트 필터**: 이동평균(MA), RSI, 매매신호, 수익률 등 기술적 지표 기반 포트폴리오 필터링 (그룹 내 OR, 그룹 간 AND 조합)
  - MA 현재가 비교: 현재가>MA / 현재가<MA tri-state 토글 (하나의 버튼으로 off→>→<→off 순환)
  - MA 기간 선택: 단기(5/10/20/60) · 장기(60/120/200) 드롭다운으로 조합 가능
  - 추세 전환 감지: 골든크로스(역배열→정배열) / 데드크로스(정배열→역배열)
  - RSI 전환 감지: RSI 반등(과매도 탈출) / RSI 과열진입(과매수 진입)
  - 당일 하락, 손실률 초과 필터 지원
  - 과거 종가 기반 프론트엔드 로컬 계산 (백엔드 수정 불필요)
- **종목 고정(Pin)**: 중요 종목에 ★ 표시하여 빠르게 필터링 — 포트폴리오 테이블에서 핀 필터 버튼으로 고정 종목만 조회, Google Drive에 자동 저장
- **메모 편집 팝업**: 종목 행의 메모 아이콘 클릭으로 바로 메모 편집 — Portal 기반 경량 팝업, Ctrl+Enter 저장, 미저장 변경 보호
- **투자 시그널 자동 알림**: 앱 접속 시 시세 업데이트 후 매도/매수 시그널 자동 감지 → 우하단 플로팅 브리핑 패널 (1일 1회)
  - 매도 규칙 5개: 기계적 손절, 과열 후 하락, 단기 데드크로스, 추세 이탈, 장기 하락 확인
  - 매수 규칙 3개: 눌림목 매수, 골든크로스, 바닥 반등
  - **관심종목 매수 기회 포함**: 관심종목에도 매수 규칙을 적용하여 브리핑에 `[관심]` 배지와 함께 표시, 클릭 시 관심종목 탭으로 이동
  - 규칙별 임계값(MA 기간, 손실률, 하락률) 커스터마이징 가능 (설정 탭)
  - **플로팅 패널**: 전체화면 오버레이 없이 우하단 고정 패널 — 닫지 않고 포트폴리오 탭 동시 열람 가능
  - **알림 종목 클릭**: 포트폴리오/관심종목 탭으로 자동 전환 + 해당 종목 하이라이트 + 차트 자동 펼침 + 스크롤 이동
  - 패널 타이틀 클릭으로 최소화/복원 토글, 닫은 후에도 탭바 "브리핑 N건" 버튼으로 재열기
  - 프리셋 버튼: 포트폴리오 테이블에서 알림 규칙으로 즉시 필터링
- **매도 알림**: 고점 대비 하락률 기준 알림 (스마트 필터 패널에 통합)
- **관심종목 관리**: 모달 기반 추가/수정, 행별 액션 메뉴(수정/삭제/차트), 전용 업데이트 버튼(52주 최고가 포함), 포트폴리오 시세 업데이트 시에도 자동 갱신
- **CSV 대량 등록**: 대량의 자산 일괄 등록
- **글로벌 기간 선택기**: 전체 탭에 일관 적용되는 기간 필터 (3개월/6개월/1년/2년/전체, 기본 1년)
- **차트 MA 오버레이**: 자산 차트에 사용자 커스텀 이동평균선(MA5~MA200) 오버레이
- **서버 신호 표시**: 서버 제공 매수/매도 신호 및 RSI 상태 배지 표시
- **AI 어시스턴트 (스트리밍)**: 포트폴리오 AI 분석 — 스트리밍 응답으로 실시간 표시, 기술적 질문 시 이미 계산된 지표(enrichedMap) 재활용으로 추가 API 호출 없이 즉시 분석
- **투자 가이드**: 매매 시그널 점수 체계, MA/RSI 해석법, 스마트 필터 조합 전략, 실전 활용 시나리오를 목차형 별도 탭으로 제공
- **금 김치 프리미엄 모니터링**: 국내금(KRX 금시장, KRW/g)과 국제금(COMEX GC=F, USD/oz) 가격 차이를 대시보드에서 실시간 확인. 환율 자동 적용, 단일 행 위젯

---

## 기술 스택

| 영역 | 기술 |
|------|------|
| **프론트엔드** | React 19.2.0, TypeScript, Vite |
| **스타일링** | Tailwind CSS |
| **차트** | Recharts |
| **아이콘** | Lucide React |
| **데이터 압축** | LZ-String |
| **배포** | GitHub Pages |
| **백엔드** | Google Cloud Run (Python) |

---

## 빠른 시작 (Quick Start)

### 필수 환경
- Node.js 18.x 이상
- npm 9.x 이상
- Google Cloud Console 프로젝트 (OAuth 설정)

### 설치 및 실행
```bash
# 1. 저장소 클론
git clone https://github.com/your-username/asset-manager.git
cd asset-manager

# 2. 의존성 설치
npm install

# 3. 환경 변수 설정 (.env.local 파일 생성)
echo "VITE_GOOGLE_CLIENT_ID=your_google_client_id" > .env.local

# 4. 개발 서버 실행
npm run dev
```

### Google OAuth 설정
1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트 생성
2. OAuth 2.0 클라이언트 ID 생성 (웹 애플리케이션)
3. 승인된 JavaScript 원본에 `http://localhost:5173` 추가
4. 승인된 리디렉션 URI에 `http://localhost:5173` 추가
5. Google Drive API 활성화
6. 클라이언트 ID를 `.env.local`에 설정

---

## 사용 가이드

### 1. 로그인 및 데이터 동기화
1. 앱 실행 후 **Google 로그인** 버튼 클릭
2. Google 계정으로 인증 → Drive 접근 권한 허용
3. 기존 데이터가 있으면 자동 로드, 없으면 새로 시작
4. 모든 변경사항은 자동으로 Google Drive에 저장 (2초 디바운스)

### 2. 자산 추가/수정/삭제
1. **자산 추가**: 포트폴리오 탭 → "자산 추가" 버튼
   - 티커 심볼 입력 (예: 005930, AAPL, BTC)
   - 거래소 선택 (KRX, NASDAQ, Upbit 등)
   - 매수가, 수량, 매수일 입력
2. **자산 수정**: 테이블 행의 "관리" → "수정"
3. **자산 삭제**: 테이블 행의 "관리" → "삭제"

### 3. 시세 업데이트 및 히스토리 백필
- **수동 업데이트**: 대시보드의 "시세 업데이트" 버튼
- **자동 업데이트**: 앱 시작 시 오늘 업데이트하지 않았으면 자동 갱신 (관심종목 포함)
- **히스토리 백필**: 앱을 안 열었던 날의 시세는 실제 과거 종가로 자동 채움

### 4. CSV 대량 등록
1. 포트폴리오 탭 → "CSV 업로드" 버튼
2. CSV 파일 형식:
   ```
   ticker,exchange,name,quantity,purchasePrice,purchaseDate,currency
   005930,KRX,삼성전자,10,70000,2024-01-15,KRW
   AAPL,NASDAQ,애플,5,180,2024-02-01,USD
   ```
3. 파일 선택 후 미리보기 확인 → 등록

### 5. 추가매수
1. 보유 종목의 "관리" → "매수" 클릭
2. 매수일자, 매수가, 매수 수량 입력
3. 예상 매수금액, 변경 후 평균단가 실시간 미리보기
4. 확인 시 가중평균 단가 자동 계산 및 메모에 이력 기재

### 6. 리밸런싱 목표 설정
1. 대시보드 탭 → 리밸런싱 섹션
2. 자산군별 목표 비중(%) 설정
3. 목표 총 자산 금액 설정 (선택)
4. 현재 평가액과 목표 금액의 차이를 계산하여 매수/매도 가이드 제공

### 7. 차트 MA 오버레이
1. 포트폴리오 테이블에서 종목의 차트 아이콘 클릭
2. MA 토글 칩으로 이동평균선 표시/숨김 선택 (MA5/10/20/60/120/200)
3. 기본 활성: MA20 (빨강), MA60 (파랑)
4. 현금(CASH) 자산은 MA 토글 숨김

---

## 핵심 로직 개요

> 상세 코드 및 의존관계는 [RULES.md](./RULES.md) 참조

### 시세 조회 흐름
```
자산 목록
    │
    ├─ 암호화폐 (Upbit/Bithumb 또는 한글거래소+암호화폐)
    │   └─ Cloud Run /upbit → Upbit API (KRW 가격)
    │
    └─ 주식/ETF/해외주식
        └─ Cloud Run / → FinanceDataReader
    │
    └─ 결과 병합 → UI 반영
```
- **분기 기준**: `exchange`가 Upbit/Bithumb이거나, 한글 거래소명 + 암호화폐 카테고리
- **완전 병렬 조회**: 환율·보유자산·관심종목 6개 fetch를 하나의 `Promise.all`로 동시 실행
- **청크 처리**: API 제한으로 20개씩 나누어 요청 (청크 간 500ms 대기, 마지막 청크 후 대기 없음)

### 환율 적용 방식 (수익률 기준 2가지)

설정 → 표시 설정 → **「수익률 기준」**에서 고른다. 같은 데이터에서 두 규약이 나오는 것이지 버그가 아니다.
(앱이 XLE를 −1.45%로, 키움이 +7.5%로 보여준 원인이 이것이다.)

| 구분 | **달러 기준 (증권사 방식)** — 기본값 | **원화 기준 (환율 포함)** |
|------|--------------------------------------|---------------------------|
| 현재 평가액 | 실시간 환율 | 실시간 환율 |
| 매수 원가 | **실시간 환율** (현재가와 같은 환율) | **구매 당시 환율** (`purchaseExchangeRate`) |
| 수익률 | 환율이 약분 → 사실상 **원통화(달러) 수익률**. 키움 등 국내 증권사 표기와 일치 | 환차손익 포함 → 실제 **원화 자산 증감** |
| 폴백 | — | 구매 환율 없는 기존 자산은 현재 환율 |

- 설정은 Google Drive에 동기화된다(두 PC에서 같은 수익률·같은 알림 판정).
- 자산 추가 시 해당 날짜의 환율(`purchaseExchangeRate`)은 **어느 모드에서도 계속 저장**된다. 저장 데이터는 손대지 않고 표시 규약만 바뀐다.
- 대시보드·표·손익 차트·CSV·알림 판정이 모두 같은 기준을 따른다.
- **예외 2가지**
  - **해외주식 양도세 추정**(터틀 정리 화면, 옛 이름 "대청소")은 설정과 무관하게 **항상 원화 기준**이다. 양도세는 매수일·매도일 각각의 환율로 원화 환산해 매기므로 환차손익이 과세 대상이고, 달러 기준으로 바꾸면 부호까지 뒤집힐 수 있다.
  - **손익 차트의 과거 구간**: 이력 스냅샷은 원화 기준으로 저장되고 달러 기준 값은 표시할 때 파생한다. 파생에 필요한 필드가 없는 예전 스냅샷은 원화 기준으로 남으며, 365일 캡으로 점차 사라진다.

### Google Drive 동기화 및 인증
1. **인증 방식**: Authorization Code Flow (GIS `initCodeClient`) → Cloud Run 백엔드에서 토큰 교환 → JWT(30일) 발급
2. **토큰 관리**: Access Token은 백엔드 `/auth/refresh`로 갱신, Refresh Token은 Firestore에 서버 사이드 보관 (프론트 노출 없음)
3. **세션 만료 복구**: 401 발생 시 백엔드 refresh 시도 → 실패 시 `needsReAuth=true` → 데이터 유지 + 앰버 배너로 재로그인 유도
4. **저장**: 변경 발생 → 2초 디바운스 → LZ-String 압축 → Google Drive 업로드
5. **로드**: Google Drive 다운로드 → 압축 해제 → 데이터 마이그레이션(카테고리 ID 변환 포함) → 상태 반영
6. **공유 폴더**: 다른 계정과 동일 데이터 공유 가능 (`drive` scope 사용)
7. 신버전은 `portfolio.json`을 유지하고 별도의 세대 파일과 확인 기록을 만듭니다. [PC 간 저장과 충돌 복구](docs/Drive_원장전환.md)를 먼저 확인하세요. 자동 백업은 재접속 때 기존 사본을 대조합니다. 백업은 자동으로 삭제하지 않습니다.

### 히스토리 백필 + 종가 교정
앱을 안 열었던 날의 데이터를 **실제 과거 종가**로 채우고, 기존 스냅샷도 교정:
1. 앱 시작 시 누락된 날짜 범위 감지
2. 주식/ETF: `/history` 엔드포인트로 과거 시세 조회
3. 암호화폐: `/upbit/history` 엔드포인트로 과거 시세 조회
4. **기존 스냅샷 교정**: 장중 업데이트로 기록된 가격을 실제 종가로 소급 교정 (오늘 제외)
5. **폴백**: API 실패 또는 90일 초과 시 마지막 데이터 복사 (보간)

### 차트 (종가 기반 + MA 오버레이)
- **데이터 소스**: 차트를 열면 MA 여부와 무관하게 항상 `/history` API에서 실제 종가를 조회 (장중가 스냅샷 오염 방지)
- **기간 제어**: 글로벌 기간 선택기(3개월~전체)에 연동 — 표시 기간 + MA warm-up 일수를 합산하여 fetch
- **MA 계산**: 프론트엔드에서 SMA(단순이동평균) 계산 (`utils/maCalculations.ts`)
- **폴백**: ticker 없는 자산(현금 등)은 PortfolioSnapshot 기반 (글로벌 기간으로 필터)
- **캐시**: 모듈 레벨 캐시 (TTL 10분)로 중복 API 호출 방지
- **설정 저장**: localStorage에 MA 토글 상태 및 글로벌 기간 저장

### 스마트 필터 확장 지표
- **데이터 소스**: 포트폴리오 + 관심종목 전체 종목의 과거 330일 종가를 배치 조회 (stock/crypto 각 1회, ticker 중복 제거)
- **enrichedMap 전역 공유**: `PortfolioContext`에서 계산하여 스마트 필터, 알림 규칙(관심종목 매수 기회 포함), AI 어시스턴트가 모두 공유
- **로컬 계산**: `calculateSMA()` (MA 5/10/20/60/120/200) + `calculateRSI()` (14일 RSI) → 금일·전일 값
- **추세 전환 감지**: 전일 vs 금일의 MA 배열 비교 → 골든크로스/데드크로스 판정
- **RSI 전환 감지**: 전일 vs 금일의 RSI 값 비교 → 30/70 구간 경계 돌파 감지
- **폴백**: enriched 데이터 로딩 전에는 백엔드 `indicators` (ma20/ma60/rsi) 사용

---

## 프로젝트 구조

```
asset-manager/
├── components/           # React 컴포넌트
│   ├── common/          # 공용 컴포넌트 (PeriodSelector, Toggle, Tooltip, MemoTooltip, MemoEditPopup, ActionMenu, AlertPopup)
│   ├── dashboard/       # 대시보드 전용 컴포넌트
│   ├── layouts/         # 탭별 뷰 (Dashboard, Portfolio, Analytics, Watchlist, InvestmentGuide)
│   └── portfolio-table/ # 포트폴리오 테이블 컴포넌트
├── hooks/               # 커스텀 훅 (데이터, 시세, 액션, 백업 관리)
├── services/            # 외부 API 연동 (시세, Google Drive, Gemini)
├── utils/               # 유틸리티 함수 (계산, 마이그레이션)
├── types/               # TypeScript 타입 정의 (category.ts, backup.ts 포함)
├── contexts/            # React Context (전역 상태)
├── constants/           # 상수 정의
├── App.tsx              # 메인 애플리케이션
└── index.tsx            # 애플리케이션 진입점
```

> **상세 파일별 책임 및 의존관계**: [RULES.md](./RULES.md) 참조

---

## Cloud Run 서버 엔드포인트

| 경로 | 메서드 | 설명 |
|------|--------|------|
| `/` | POST | 주식/ETF 시세 조회 (FinanceDataReader) |
| `/krx-calendar?year=YYYY` | GET | 한국거래소 공개 휴장일. 한국 시간 기준 올해부터 3개 연도만 조회하며 서버 인스턴스별로 6시간 캐시합니다. |
| `/symbols` | GET | 종목 검색용 전체 목록(주식·ETF·코인, 키 불필요). 프런트가 1회 받아 클라이언트에서 필터링 |
| `/upbit` | POST | 암호화폐 시세 조회 (Upbit API 프록시) |
| `/history` | POST | 주식/ETF 과거 시세 (백필용) |
| `/upbit/history` | POST | 암호화폐 과거 시세 (백필용) |
| `/exchange-rate` | POST | 환율 조회 (현재/과거) |
| `/auth/callback` | POST | Authorization Code → Access Token + Refresh Token 교환, JWT 발급 |
| `/auth/refresh` | POST | JWT 검증 후 Refresh Token으로 새 Access Token 발급 |
| `/auth/revoke` | POST | Refresh Token 폐기 + Firestore 삭제 (로그아웃) |

---

## 배포 가이드

### 개발 서버 실행
```bash
npm run dev
```

### 프로덕션 빌드
```bash
npm run build
```

### GitHub Pages 배포
```bash
npm run deploy
```

### Cloud Run 배포
```bash
cd cloud-run
gcloud run deploy asset-manager \
  --source . \
  --region asia-northeast3 \
  --allow-unauthenticated \
  --set-env-vars "GOOGLE_CLIENT_ID=your_client_id,GOOGLE_CLIENT_SECRET=your_client_secret,JWT_SECRET=your_jwt_secret"
```
> **참고**: `requirements.txt`에 `PyJWT`, `google-cloud-firestore` 의존성 필요
> (백엔드는 Drive 로그인·시세 전용입니다. Gemini는 백엔드를 거치지 않습니다.)

### 카카오톡 알림 (Google Apps Script) 배포
```bash
# .clasp.json.example → .clasp.json 으로 복사 후 scriptId 입력
npm run gas:build   # scripts/notify/gas/entry.ts → scripts/notify/gas/dist/ 번들(esbuild)
npm run gas:push    # gas:build 실행 후 clasp push
```
> 카카오톡 알림은 앱 배포와 별도로, 사용자가 직접 Apps Script 프로젝트를 만들고 위 명령으로 코드를 올린 뒤 웹앱으로 배포해야 합니다. `.clasp.json`은 개인 `scriptId`를 담으므로 `.gitignore` 대상이며, 저장소에는 `.clasp.json.example`만 커밋됩니다. 전체 절차: [카카오톡 알림 설정 가이드](./docs/카카오톡_알림_설정가이드.md).

---

## 환경 변수 설정

### 프론트엔드 환경 변수 (.env.local)
```env
VITE_GOOGLE_CLIENT_ID=your_google_client_id
```
> **Gemini API 키는 환경 변수가 아닙니다 (BYOK).** 앱 실행 후 **설정 → AI 설정(Gemini)** 화면에서 각자 본인 키를 입력합니다.
> 키는 사용자 브라우저(localStorage)에만 저장되며 빌드·Drive 동기화·깃 업로드에 포함되지 않습니다.

### Cloud Run 백엔드 환경 변수
```env
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
JWT_SECRET=your_jwt_secret_key
```

### 빌드 설정 (vite.config.ts)
```typescript
base: '/asset-manager/'  // GitHub Pages 경로
```

### Google Cloud Console 설정
1. OAuth 2.0 클라이언트 ID 생성 (웹 애플리케이션 유형)
2. **클라이언트 보안 비밀번호**(Client Secret) 확인 → Cloud Run 환경 변수로 설정
3. 승인된 리디렉션 URI 설정:
   - 개발: `http://localhost:5173`
   - 프로덕션: `https://your-username.github.io/asset-manager`
4. 필요한 API 활성화:
   - Google Drive API
   - Google OAuth 2.0
5. **Firestore 데이터베이스 생성** (Refresh Token 저장용):
   ```bash
   gcloud firestore databases create --location=asia-northeast3
   ```
   - Cloud Run과 **동일 GCP 프로젝트**에 생성해야 별도 인증 없이 접근 가능
   - 컬렉션: `auth_tokens` (자동 생성됨)

---

## 개발 문서

- **개발 규칙 및 의존관계**: [RULES.md](./RULES.md)
  - 파일/폴더별 책임 범위
  - 의존관계 매핑
  - 핵심 로직 상세
  - 수정 시 체크리스트
  - 확장 가이드

## 사용자 매뉴얼

- **터틀(보유 종목 팔 때·다시 살 때) 사용법 — 2026-09-26 이후 핵심 매뉴얼**: [터틀 사용설명서](./docs/터틀_사용설명서.md)
- **일일·주간·월간·반기 실전 운용**: [Asset Manager 실전 투자 플레이북](./docs/투자운용_루틴_매뉴얼.md) (2026-09-26 터틀 재정비로 일부 화면·메뉴가 바뀌었습니다 — 문서 상단 안내 참고)
- **초기 운용 설정**: [앱 운용 설정 따라하기 매뉴얼](./docs/운용설정_따라하기_매뉴얼.md) (옛 위성 전용 설정 문서 — 동일하게 상단 안내 참고)
- **구루 신호와 리플레이 상세 기능**: [구루 신호 엔진 & 신호 리플레이 사용 설명서](./docs/사용설명서_구루신호엔진_신호리플레이.md)
- **매매 계획(손절선·익절선·추세선·불타기선) 설계 배경**: [매매 계획(TradePlan) 설계 문서](./docs/매매계획_설계.md)
- **카카오톡 알림 1회 설정 가이드**: [카카오톡 알림 설정 가이드](./docs/카카오톡_알림_설정가이드.md)
