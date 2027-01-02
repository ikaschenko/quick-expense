import { FORECAST_BASELINE_DAYS, FORECAST_MIN_HISTORY_DAYS, FORECAST_MIN_SPEND_DAYS } from "../constants/expenses";
import { detectDateFormat } from "./date";
import { computeDualCurrency, parseUsd, DualCurrency } from "./currencyTotals";
import { ExpenseRecord } from "../types/expense";

export type IsoNormalizer = (raw: string) => string | null;

export interface TodayStats {
  count: number;
  usdTotal: number;
  dualCurrency: DualCurrency | null;
}

export interface PeriodStats {
  count: number;
  usdTotal: number;
  deviation: {
    up: boolean;
    pctChange: number;
    absChange: number;
    priorLabel: string;
    priorTotal: number;
  } | null;
}

/** Build a date normalizer from a dataset's records (auto-detects sheet date format). */
export function buildIsoNormalizer(records: ExpenseRecord[]): IsoNormalizer {
  const fmt = detectDateFormat(records.map((r) => r.Date));
  return (raw: string) => {
    if (fmt) return fmt.toIso(raw);
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  };
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export interface MonthRange {
  startDate: string;
  endDate: string;
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function toLocalIso(date: Date): string {
  return formatIsoDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** Calendar days from `start` to `end` (ISO dates); rounding absorbs DST shifts. */
function daysBetween(start: string, end: string): number {
  const toLocalTime = (iso: string) => {
    const [year, month, day] = iso.split("-").map(Number);
    return new Date(year, month - 1, day).getTime();
  };
  return Math.round((toLocalTime(end) - toLocalTime(start)) / (24 * 60 * 60 * 1000));
}

/** Returns the inclusive range for a calendar month identified by YYYY-MM. */
export function getMonthRange(monthKey: string): MonthRange {
  const [year, month] = monthKey.split("-").map(Number);
  return {
    startDate: formatIsoDate(year, month, 1),
    endDate: formatIsoDate(year, month, daysInMonth(year, month)),
  };
}

/** Moves a YYYY-MM month key by the requested number of calendar months. */
export function shiftMonth(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const shifted = new Date(year, month - 1 + offset, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}`;
}

/** TODAY card stats. */
export function getTodayStats(
  records: ExpenseRecord[],
  todayStr: string,
  toIso: IsoNormalizer,
): TodayStats {
  const todayRecords = records.filter((r) => toIso(r.Date) === todayStr);
  const count = todayRecords.length;
  const usdTotal = todayRecords.reduce((sum, r) => sum + parseUsd(r), 0);

  return { count, usdTotal, dualCurrency: computeDualCurrency(todayRecords) };
}

/** MTD card stats. */
export function getMtdStats(
  records: ExpenseRecord[],
  todayStr: string,
  toIso: IsoNormalizer,
): PeriodStats {
  const monthKey = todayStr.slice(0, 7);
  const [year, month] = monthKey.split("-").map(Number);
  const { startDate } = getMonthRange(monthKey);
  const actualThroughDay = getMtdActualThroughDay(records, monthKey, toIso, todayStr);
  const currentEnd = formatIsoDate(year, month, actualThroughDay);
  const current = filterPeriod(records, startDate, currentEnd, toIso);
  const usdTotal = sumUsd(current);

  const priorMonthKey = shiftMonth(monthKey, -1);
  const [prevYear, prevMonth] = priorMonthKey.split("-").map(Number);
  const priorStart = formatIsoDate(prevYear, prevMonth, 1);
  const priorEnd = formatIsoDate(prevYear, prevMonth, Math.min(actualThroughDay, daysInMonth(prevYear, prevMonth)));
  const prevMonthLabel = new Date(prevYear, prevMonth - 1, 1).toLocaleString("en", { month: "short" });
  const prior = filterPeriod(records, priorStart, priorEnd, toIso);

  return {
    count: current.length,
    usdTotal,
    deviation: buildDeviation(usdTotal, sumUsd(prior), prior.length, `${prevMonthLabel} '${String(prevYear).slice(2)}`),
  };
}

/** Full calendar-month stats compared with the full preceding calendar month. */
export function getMonthStats(
  records: ExpenseRecord[],
  monthKey: string,
  toIso: IsoNormalizer,
): PeriodStats {
  const { startDate, endDate } = getMonthRange(monthKey);
  const current = filterPeriod(records, startDate, endDate, toIso);
  const usdTotal = sumUsd(current);

  const priorMonthKey = shiftMonth(monthKey, -1);
  const { startDate: priorStart, endDate: priorEnd } = getMonthRange(priorMonthKey);
  const [prevYear, prevMonth] = priorMonthKey.split("-").map(Number);
  const prevMonthLabel = new Date(prevYear, prevMonth - 1, 1).toLocaleString("en", { month: "short" });
  const prior = filterPeriod(records, priorStart, priorEnd, toIso);

  return {
    count: current.length,
    usdTotal,
    deviation: buildDeviation(usdTotal, sumUsd(prior), prior.length, `${prevMonthLabel} '${String(prevYear).slice(2)}`),
  };
}

/** YTD card stats. */
export function getYtdStats(
  records: ExpenseRecord[],
  todayStr: string,
  toIso: IsoNormalizer,
): PeriodStats {
  const [year, month, day] = todayStr.split("-").map(Number);
  const monthPad = String(month).padStart(2, "0");
  const dayPad = String(day).padStart(2, "0");
  const yearStart = `${year}-01-01`;

  const current = filterPeriod(records, yearStart, todayStr, toIso);
  const usdTotal = sumUsd(current);

  const priorYear = year - 1;
  const priorStart = `${priorYear}-01-01`;
  const priorEnd = `${priorYear}-${monthPad}-${dayPad}`;
  const prior = filterPeriod(records, priorStart, priorEnd, toIso);

  return {
    count: current.length,
    usdTotal,
    deviation: buildDeviation(usdTotal, sumUsd(prior), prior.length, String(priorYear)),
  };
}

/** Full calendar-year stats compared with the full preceding calendar year. */
export function getYearStats(
  records: ExpenseRecord[],
  year: number,
  toIso: IsoNormalizer,
): PeriodStats {
  const current = filterPeriod(records, `${year}-01-01`, `${year}-12-31`, toIso);
  const usdTotal = sumUsd(current);

  const priorYear = year - 1;
  const prior = filterPeriod(records, `${priorYear}-01-01`, `${priorYear}-12-31`, toIso);

  return {
    count: current.length,
    usdTotal,
    deviation: buildDeviation(usdTotal, sumUsd(prior), prior.length, String(priorYear)),
  };
}

export interface YtdForecast {
  amountUsd: number | null;
  deviation: PeriodStats["deviation"];
}

/**
 * Full-year USD spend forecast for the YTD card:
 * actual spend (Jan 1 → today) + daily rate × days remaining after today (through Dec 31).
 *
 * The daily rate is the spend in the baseline window divided by its calendar days.
 * The window ends yesterday and starts at the earlier of Jan 1 and
 * (today − FORECAST_BASELINE_DAYS), but never before the first recorded expense.
 *
 * Returns `amountUsd: null` ("not enough data") when the window spans fewer than
 * FORECAST_MIN_HISTORY_DAYS days or has fewer than FORECAST_MIN_SPEND_DAYS distinct
 * days with expenses.
 *
 * `deviation` compares the forecast to the prior full calendar year's actual USD
 * total (null when the forecast itself is null, or when the prior year has no data).
 */
export function getYtdForecast(
  records: ExpenseRecord[],
  todayStr: string,
  toIso: IsoNormalizer,
): YtdForecast {
  const [year, month, day] = todayStr.split("-").map(Number);
  const yearStart = `${year}-01-01`;
  const unavailable: YtdForecast = { amountUsd: null, deviation: null };

  const yesterday = toLocalIso(new Date(year, month - 1, day - 1));
  const lookbackStart = toLocalIso(new Date(year, month - 1, day - FORECAST_BASELINE_DAYS));
  const defaultStart = lookbackStart < yearStart ? lookbackStart : yearStart;

  const firstDate = records.reduce<string | null>((first, r) => {
    const iso = toIso(r.Date);
    return iso !== null && iso <= yesterday && (first === null || iso < first) ? iso : first;
  }, null);
  if (firstDate === null) return unavailable;

  const baselineStart = firstDate > defaultStart ? firstDate : defaultStart;
  const baselineDays = daysBetween(baselineStart, yesterday) + 1;
  if (baselineDays < FORECAST_MIN_HISTORY_DAYS) return unavailable;

  const baselineRecords = filterPeriod(records, baselineStart, yesterday, toIso);
  const spendDays = new Set(baselineRecords.map((r) => toIso(r.Date))).size;
  if (spendDays < FORECAST_MIN_SPEND_DAYS) return unavailable;

  const dailyRate = sumUsd(baselineRecords) / baselineDays;
  const actualUsd = sumUsd(filterPeriod(records, yearStart, todayStr, toIso));
  const amountUsd = actualUsd + dailyRate * daysBetween(todayStr, `${year}-12-31`);

  const priorYear = year - 1;
  const priorYearRecords = filterPeriod(records, `${priorYear}-01-01`, `${priorYear}-12-31`, toIso);
  const deviation = buildDeviation(amountUsd, sumUsd(priorYearRecords), priorYearRecords.length, String(priorYear));

  return { amountUsd, deviation };
}

/** Rolling 12-month card stats. Window: [same calendar date 1 year ago, yesterday]. */
export function getRolling12mStats(
  records: ExpenseRecord[],
  todayStr: string,
  toIso: IsoNormalizer,
): PeriodStats {
  const [year, month, day] = todayStr.split("-").map(Number);

  // windowEnd = yesterday; new Date handles Jan 1 → Dec 31 rollover via day − 1 = 0
  const windowEnd = toLocalIso(new Date(year, month - 1, day - 1));
  // windowStart = same calendar date one year back
  const windowStart = toLocalIso(new Date(year - 1, month - 1, day));
  // priorEnd = one day before windowStart
  const priorEnd = toLocalIso(new Date(year - 1, month - 1, day - 1));
  // priorStart = same calendar date two years back
  const priorStart = toLocalIso(new Date(year - 2, month - 1, day));

  const current = filterPeriod(records, windowStart, windowEnd, toIso);
  const usdTotal = sumUsd(current);
  const prior = filterPeriod(records, priorStart, priorEnd, toIso);

  return {
    count: current.length,
    usdTotal,
    deviation: buildDeviation(usdTotal, sumUsd(prior), prior.length, "prior 12M"),
  };
}

/**
 * Per-day USD totals for a calendar month.
 * The current month is actual through today or the latest dated expense, whichever is later;
 * remaining days are null. Completed months are actual for every day (0 if no records).
 */
export function getMtdDailyAmounts(
  records: ExpenseRecord[],
  monthKey: string,
  toIso: IsoNormalizer,
  todayStr: string,
): (number | null)[] {
  const [year, month] = monthKey.split("-").map(Number);
  const { startDate, endDate } = getMonthRange(monthKey);
  const totalDays = daysInMonth(year, month);
  const actualThroughDay = getMtdActualThroughDay(records, monthKey, toIso, todayStr);

  const amounts = new Array<number | null>(totalDays)
    .fill(null)
    .map((amount, index) => index < actualThroughDay ? 0 : amount);

  for (const r of records) {
    const iso = toIso(r.Date);
    if (!iso) continue;
    const [ry, rm, rd] = iso.split("-").map(Number);
    if (iso < startDate || iso > endDate || ry !== year || rm !== month) continue;
    amounts[rd - 1] = (amounts[rd - 1] ?? 0) + parseUsd(r);
  }

  return amounts;
}

function getMtdActualThroughDay(
  records: ExpenseRecord[],
  monthKey: string,
  toIso: IsoNormalizer,
  todayStr: string,
): number {
  const [year, month] = monthKey.split("-").map(Number);
  const { startDate, endDate } = getMonthRange(monthKey);
  const totalDays = daysInMonth(year, month);
  if (monthKey !== todayStr.slice(0, 7)) return totalDays;

  let actualThroughDay = Number(todayStr.slice(8, 10));
  for (const r of records) {
    const iso = toIso(r.Date);
    if (!iso || iso < startDate || iso > endDate || iso.slice(0, 7) !== monthKey) continue;
    actualThroughDay = Math.max(actualThroughDay, Number(iso.slice(8, 10)));
  }
  return actualThroughDay;
}

function filterPeriod(
  records: ExpenseRecord[],
  start: string,
  end: string,
  toIso: IsoNormalizer,
): ExpenseRecord[] {
  return records.filter((r) => {
    const iso = toIso(r.Date);
    return iso !== null && iso >= start && iso <= end;
  });
}

function sumUsd(records: ExpenseRecord[]): number {
  return records.reduce((sum, r) => sum + parseUsd(r), 0);
}

function buildDeviation(
  current: number,
  prior: number,
  priorCount: number,
  priorLabel: string,
): PeriodStats["deviation"] {
  if (priorCount === 0) return null;
  const absChange = current - prior;
  const pctChange = prior !== 0 ? Math.round(Math.abs(absChange / prior) * 1000) / 10 : 0;
  return { up: absChange >= 0, pctChange, absChange: Math.abs(absChange), priorLabel, priorTotal: prior };
}

/** Formats a percentage: one decimal digit when < 10%, integer when >= 10%. */
export function formatPctChange(pct: number): string {
  return pct >= 10 ? String(Math.round(pct)) : pct.toFixed(1);
}
