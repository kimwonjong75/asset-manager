// utils/marketHours.ts
// 장 시간 판정 — 순수 함수. **카카오톡 GAS 번들에 그대로 포함될 예정**(P5)이므로
// 브라우저 API(Date.now, Intl, toLocale*, window/document) 사용을 절대 금지한다.
// 모든 시간대 변환은 명시적 UTC 오프셋 산술로 한다: KST=UTC+9(DST 없음 상시),
// 미국 동부는 DST 규칙에 따라 UTC-4(EDT)/UTC-5(EST)를 오간다.
//
// 주식은 거래소 현지의 정규장만 판정한다. 휴장·단축장 일정은 아래 연도별 표에서 관리한다.
//
// US DST 규칙: 3월 둘째 일요일 02:00(EST, UTC-5=UTC 07:00) 시작 →
//              11월 첫째 일요일 02:00(EDT, UTC-4=UTC 06:00) 종료.

export type MarketId = 'KR' | 'US' | 'CRYPTO';

const MS_PER_MIN = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const KST_OFFSET_MIN = 9 * 60;

function toMs(now: string | Date): number {
  return typeof now === 'string' ? new Date(now).getTime() : now.getTime();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 'YYYY-MM-DD' 조립 */
function dateStr(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * UTC epoch ms → "벽시계 트릭"으로 얻은 특정 시간대의 달력 필드.
 * `wallMs`는 실제 UTC 순간이 아니라 "그 시간대의 벽시계 시각을 UTC로 오독한 값"이다
 * (예: KST 벽시계 시각을 그대로 UTC getUTC*로 읽기 위해 +9h를 더한 값).
 */
interface WallParts { y: number; m: number; d: number; hh: number; mm: number; dow: number }
function wallParts(wallMs: number): WallParts {
  const dt = new Date(wallMs);
  return {
    y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(),
    hh: dt.getUTCHours(), mm: dt.getUTCMinutes(), dow: dt.getUTCDay(),
  };
}

/** UTC epoch ms → KST 벽시계 필드 */
function kstParts(ms: number): WallParts {
  return wallParts(ms + KST_OFFSET_MIN * MS_PER_MIN);
}

/** 특정 KST 날짜(y,m,d) 00:00의 UTC epoch ms */
function kstMidnightUtcMs(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, d, 0, 0, 0) - KST_OFFSET_MIN * MS_PER_MIN;
}

/** 그 해의 "월(0-indexed)의 n번째 일요일" 일(day-of-month) */
function nthSundayDom(year: number, month0: number, nth: number): number {
  const dow = new Date(Date.UTC(year, month0, 1)).getUTCDay(); // 1일의 요일
  const firstSunday = 1 + ((7 - dow) % 7);
  return firstSunday + (nth - 1) * 7;
}

/** 주어진 ET 달력 날짜(y,m,d)가 서머타임(EDT) 기간인지 — 그 날짜 오후 기준(전이일 당일도 새 오프셋 적용) */
function isDaylightForEtDate(y: number, m: number, d: number): boolean {
  if (m < 3 || m > 11) return false;
  if (m > 3 && m < 11) return true;
  if (m === 3) return d >= nthSundayDom(y, 2, 2); // 3월 둘째 일요일부터
  return d < nthSundayDom(y, 10, 1); // 11월 첫째 일요일 전까지
}

/** ET 오프셋(분, UTC 기준 음수) — 주어진 UTC ms 순간의 서머타임 여부로 결정(연도만 근사 확인 후 날짜 재확인) */
function etOffsetMinAt(ms: number): number {
  const approx = new Date(ms);
  const y = approx.getUTCFullYear();
  const m = approx.getUTCMonth() + 1;
  const d = approx.getUTCDate();
  return isDaylightForEtDate(y, m, d) ? -4 * 60 : -5 * 60;
}

/** UTC epoch ms → ET 벽시계 필드(해당 순간의 DST 상태 기준) */
function etParts(ms: number): WallParts {
  return wallParts(ms + etOffsetMinAt(ms) * MS_PER_MIN);
}

/** KST 벽시계/ET 벽시계 필드 → 외부 노출용(설명 라벨 등에서 재사용) */
export function toKstParts(now: string | Date): { y: number; m: number; d: number; hh: number; mm: number; dow: number } {
  return kstParts(toMs(now));
}

// 거래소 현지일. 주말은 별도 판정하고 대체공휴일·임시휴장일은 실제 쉬는 평일로 기록한다.
// https://astro.kasi.re.kr/kor/life/post/calendarData?year=2027 (2028은 월력요항 발표 전 잠정)
// https://kind.krx.co.kr/external/2026/12/17/000119/20261216003059/99303.htm
// https://www.nyse.com/trade/hours-calendars
// 매년 공지와 대조해 연장한다. 미등록 연도에도 고정일과 KRX 연말 휴장은 유지한다.
const KR_CLOSURES = new Set([
  '2025-01-27', '2025-01-28', '2025-01-29', '2025-01-30', '2025-03-03',
  '2025-05-06', '2025-06-03', '2025-10-06', '2025-10-07', '2025-10-08',
  '2026-02-16', '2026-02-17', '2026-02-18', '2026-03-02', '2026-05-25',
  '2026-06-03', '2026-08-17', '2026-09-24', '2026-09-25', '2026-10-05',
  '2027-02-08', '2027-02-09', '2027-05-03', '2027-05-13', '2027-07-19',
  '2027-08-16', '2027-09-14', '2027-09-15', '2027-09-16', '2027-10-04',
  '2027-10-11', '2027-12-27',
  '2028-01-26', '2028-01-27', '2028-01-28', '2028-04-12', '2028-05-02',
  '2028-10-02', '2028-10-04', '2028-10-05',
]);
const KR_FIXED = new Set(['01-01', '03-01', '05-01', '05-05', '06-06', '08-15', '10-03', '10-09', '12-25']);
const KR_LATE_OPEN = new Set(['2025-01-02', '2026-01-02', '2027-01-04']);
const US_CLOSURES = new Set([
  '2025-01-09', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26', '2025-09-01', '2025-11-27',
  '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-07-03', '2026-09-07', '2026-11-26',
  '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18',
  '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-09-04', '2028-11-23',
  '2029-01-15', '2029-02-19', '2029-03-30', '2029-05-28', '2029-09-03', '2029-11-22',
]);
const US_FIXED = new Set(['01-01', '06-19', '07-04', '12-25']);
const US_EARLY_CLOSE = new Set([
  '2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24',
  '2027-11-26', '2028-07-03', '2028-11-24', '2029-07-03', '2029-11-23', '2029-12-24',
]);

type EquityMarket = Exclude<MarketId, 'CRYPTO'>;

function holiday(market: EquityMarket, p: WallParts): boolean {
  const date = dateStr(p.y, p.m, p.d);
  const md = date.slice(5);
  if (market === 'US') return US_FIXED.has(md) || US_CLOSURES.has(date);
  // 12월 31일이 토·일이면 직전 금요일에 연말 휴장.
  const yearEnd = p.m === 12 && (p.d === 31 || (p.dow === 5 && p.d >= 29));
  return yearEnd || KR_FIXED.has(md) || (p.y >= 2026 && md === '07-17') || KR_CLOSURES.has(date);
}

/** 정규장 기준. 주말과 거래소 지정 휴장을 구분해 표시할 수 있게 한다. */
export function isMarketHoliday(market: EquityMarket, now: string | Date): boolean {
  const ms = toMs(now);
  return holiday(market, market === 'KR' ? kstParts(ms) : etParts(ms));
}

function openMinute(market: EquityMarket, date: string): number {
  if (market === 'US') return 9 * 60 + 30;
  return KR_LATE_OPEN.has(date) ? 10 * 60 : 9 * 60;
}

function closeMinute(market: EquityMarket, date: string): number {
  if (market === 'KR') return 15 * 60 + 30;
  return US_EARLY_CLOSE.has(date) ? 13 * 60 : 16 * 60;
}

function sessionStarted(market: EquityMarket, p: WallParts): boolean {
  return p.dow !== 0 && p.dow !== 6 && !holiday(market, p)
    && p.hh * 60 + p.mm >= openMinute(market, dateStr(p.y, p.m, p.d));
}

export function isMarketOpen(market: MarketId, now: string | Date): boolean {
  if (market === 'CRYPTO') return true;
  const ms = toMs(now);
  const p = market === 'KR' ? kstParts(ms) : etParts(ms);
  return sessionStarted(market, p) && p.hh * 60 + p.mm < closeMinute(market, dateStr(p.y, p.m, p.d));
}

// ── 정숙시간 (00:00–07:00 KST) ────────────────────────────────────────────
export function isQuietHours(now: string | Date): boolean {
  const k = kstParts(toMs(now));
  return k.hh >= 0 && k.hh < 7;
}

// ── 가장 최근(완료 또는 진행 중) 세션 날짜 ──────────────────────────────────
//
// KR: KST 달력일 기준. 실제 개장 전이면 주말·휴장일을 건너뛰어 직전 거래일을 찾는다.
// US: ET 달력일 기준으로 동일한 방식으로 판정한 날짜 문자열을 그대로 반환한다.
//     **ET 개장 순간(09:30 ET)을 KST로 환산해도 달력 날짜가 같다** — ET는 KST보다
//     13~14시간 느려서 개장 시각(오전)이 KST 저녁으로 밀려도 자정을 넘기지 않기 때문
//     (마감 16:00 ET만 다음날 KST 새벽으로 넘어간다 — `closeConfirmTime` 참고).
//     따라서 이 함수가 반환하는 날짜는 "ET 거래일"이자 곧 "KST 세션 시작일"이다.
// CRYPTO: 24시간 시장이라 자연스러운 마감이 없으므로, **09:00 KST를 하루 경계**로
//     정의한다(스펙 §5). 09:00 KST 이후면 오늘, 이전이면 어제.
export function lastSessionDate(market: MarketId, now: string | Date): string {
  const ms = toMs(now);

  if (market === 'CRYPTO') {
    const k = kstParts(ms);
    const minutesOfDay = k.hh * 60 + k.mm;
    if (minutesOfDay >= 9 * 60) return dateStr(k.y, k.m, k.d);
    const prevMidnightMs = kstMidnightUtcMs(k.y, k.m, k.d) - MS_PER_DAY; // 전날 00:00 KST
    const p = kstParts(prevMidnightMs);
    return dateStr(p.y, p.m, p.d);
  }

  // 현지 달력 위에서 어제부터는 항상 23:59로 검사한다. DST 전환일에도 날짜만 하루씩 이동한다.
  let p = market === 'KR' ? kstParts(ms) : etParts(ms);
  while (Number.isFinite(p.y) && !sessionStarted(market, p)) {
    p = wallParts(Date.UTC(p.y, p.m - 1, p.d - 1, 23, 59));
  }
  return dateStr(p.y, p.m, p.d);
}

// ── 마감 확정 시각 (해당 세션 날짜의 종가를 "확정"으로 간주하는 시각) ───────
//
// KR: 세션일 15:40 KST.
// US: 세션일(ET 달력일=KST 세션일, 위 설명 참고) 실제 마감 + 40분 (조기 폐장일 13:40 ET).
//     ET→UTC 환산은 그 날짜의 DST 상태로 결정(전이일 당일도 새 오프셋 적용).
// CRYPTO: 다음 KST 일(day+1)의 09:00 KST — 스펙의 "코인 09:00 KST 일일 경계"를
//     세션 마감으로 해석: 세션일 D는 D 09:00 KST ~ D+1 09:00 KST 이며, D+1 09:00 KST에
//     그 세션이 "마감 확정"된다.
export function closeConfirmTime(market: MarketId, sessionDate: string): string {
  const [yStr, mStr, dStr] = sessionDate.split('-');
  const y = Number(yStr), m = Number(mStr), d = Number(dStr);

  if (market === 'KR') {
    const ms = kstMidnightUtcMs(y, m, d) + (15 * 60 + 40) * MS_PER_MIN;
    return new Date(ms).toISOString();
  }

  if (market === 'CRYPTO') {
    // D+1 계산 (달의 일수 경계는 UTC Date 생성자가 자동 이월 처리)
    const nextUtcNoon = Date.UTC(y, m - 1, d + 1, 12, 0, 0);
    const nd = new Date(nextUtcNoon);
    const ms = kstMidnightUtcMs(nd.getUTCFullYear(), nd.getUTCMonth() + 1, nd.getUTCDate()) + 9 * MS_PER_HOUR;
    return new Date(ms).toISOString();
  }

  // US
  const daylight = isDaylightForEtDate(y, m, d);
  const etOffsetMin = daylight ? -4 * 60 : -5 * 60; // UTC = ET - etOffsetMin
  const wallMs = Date.UTC(y, m - 1, d, 0, closeMinute('US', sessionDate) + 40);
  const ms = wallMs - etOffsetMin * MS_PER_MIN;
  return new Date(ms).toISOString();
}
