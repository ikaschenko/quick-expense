import { ExpenseRecord } from "../../app-web/types/expense";
import {
  getTodayStats,
  getMtdStats,
  getYtdStats,
  getYearStats,
  getYtdForecast,
  getRolling12mStats,
  getMtdDailyAmounts,
  getMonthRange,
  shiftMonth,
  buildIsoNormalizer,
  formatPctChange,
  type IsoNormalizer,
} from "../../app-web/utils/dashboardStats";

const iso: IsoNormalizer = (s) => s; // dates already in ISO in tests

function makeRecord(date: string, usd: string, extras: Partial<ExpenseRecord> = {}): ExpenseRecord {
  return {
    Date: date,
    USD: usd,
    Category: "Misc",
    spentBy: "test",
    spentFor: "test",
    Comment: "",
    currencyAmounts: {},
    customFields: {},
    rowNumber: 1,
    ...extras,
  };
}

const TODAY = "2026-06-09";

// ─── getTodayStats ────────────────────────────────────────────────────────────

describe("getTodayStats", () => {
  it("returns zero count and amount when no records match today", () => {
    const stats = getTodayStats([makeRecord("2026-06-08", "10")], TODAY, iso);
    expect(stats.count).toBe(0);
    expect(stats.usdTotal).toBe(0);
    expect(stats.dualCurrency).toBeNull();
  });

  it("sums USD for today's records", () => {
    const records = [makeRecord(TODAY, "10"), makeRecord(TODAY, "20"), makeRecord("2026-06-08", "5")];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.count).toBe(2);
    expect(stats.usdTotal).toBeCloseTo(30);
  });

  it("parses USD values prefixed with $ sign (historical sheet-formatted data)", () => {
    const records = [makeRecord(TODAY, "$15.50"), makeRecord(TODAY, " $10 ")];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.usdTotal).toBeCloseTo(25.5);
  });

  it("parses US thousands-formatted values like $2,698.19", () => {
    const records = [makeRecord(TODAY, "$2,698.19"), makeRecord(TODAY, "$1,000.00")];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.usdTotal).toBeCloseTo(3698.19);
  });

  it("parses large US-formatted values like $10,234.56", () => {
    const records = [makeRecord(TODAY, "$10,234.56")];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.usdTotal).toBeCloseTo(10234.56);
  });

  it("returns dualCurrency when all today records share one non-USD code and USD > 0", () => {
    const records = [
      makeRecord(TODAY, "10", { currencyAmounts: { PLN: "40" } }),
      makeRecord(TODAY, "5", { currencyAmounts: { PLN: "20" } }),
    ];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.dualCurrency).toEqual({ code: "PLN", amount: 60 });
  });

  it("keeps dualCurrency when one same-currency record is a refund", () => {
    const records = [
      makeRecord(TODAY, "10", { currencyAmounts: { PLN: "40" } }),
      makeRecord(TODAY, "-4", { currencyAmounts: { PLN: "-16" } }),
    ];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.usdTotal).toBeCloseTo(6);
    expect(stats.dualCurrency).toEqual({ code: "PLN", amount: 24 });
  });

  it("returns null dualCurrency when records use different non-USD codes", () => {
    const records = [
      makeRecord(TODAY, "10", { currencyAmounts: { PLN: "40" } }),
      makeRecord(TODAY, "5", { currencyAmounts: { EUR: "5" } }),
    ];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.dualCurrency).toBeNull();
  });

  it("returns null dualCurrency when any record lacks USD", () => {
    const records = [
      makeRecord(TODAY, "", { currencyAmounts: { PLN: "40" } }),
      makeRecord(TODAY, "5", { currencyAmounts: { PLN: "20" } }),
    ];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.dualCurrency).toBeNull();
  });

  it("returns null dualCurrency when a record has no non-USD amount", () => {
    const records = [
      makeRecord(TODAY, "10"),
      makeRecord(TODAY, "5", { currencyAmounts: { PLN: "20" } }),
    ];
    const stats = getTodayStats(records, TODAY, iso);
    expect(stats.dualCurrency).toBeNull();
  });
});

// ─── getMtdStats ──────────────────────────────────────────────────────────────

describe("getMtdStats", () => {
  it("counts all records in the selected calendar month, including future-dated records", () => {
    const records = [
      makeRecord("2026-06-01", "10"),
      makeRecord("2026-06-09", "20"),
      makeRecord("2026-06-10", "5"), // future day
      makeRecord("2026-05-31", "8"), // prior month
    ];
    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.count).toBe(3);
    expect(stats.usdTotal).toBeCloseTo(35);
  });

  it("compares deviation against the previous month only through the current MTD cutoff day", () => {
    const records = [
      makeRecord("2026-06-01", "10"),
      makeRecord("2026-06-12", "25"), // future-dated current-month expense extends MTD cutoff
      makeRecord("2026-05-01", "10"),
      makeRecord("2026-05-12", "20"),
      makeRecord("2026-05-13", "1000"), // after cutoff — excluded from comparison
    ];

    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.count).toBe(2);
    expect(stats.usdTotal).toBeCloseTo(35);
    expect(stats.deviation).not.toBeNull();
    expect(stats.deviation!.priorTotal).toBeCloseTo(30);
    expect(stats.deviation!.absChange).toBeCloseTo(5);
  });

  it("returns null deviation when no prior-month data exists", () => {
    const stats = getMtdStats([makeRecord(TODAY, "100")], TODAY, iso);
    expect(stats.deviation).toBeNull();
  });

  it("computes positive deviation vs previous month", () => {
    const records = [
      makeRecord(TODAY, "200"),         // 2026 June MTD
      makeRecord("2026-05-01", "50"),   // May (previous month comparison period)
      makeRecord("2026-05-09", "50"),
    ];
    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.deviation).not.toBeNull();
    expect(stats.deviation!.up).toBe(true);
    expect(stats.deviation!.priorLabel).toBe("May '26");
    expect(stats.deviation!.priorTotal).toBeCloseTo(100);
  });

  it("computes negative deviation vs previous month", () => {
    const records = [
      makeRecord(TODAY, "50"),          // 2026 June MTD
      makeRecord("2026-05-05", "200"),  // May was higher
    ];
    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.deviation!.up).toBe(false);
    expect(stats.deviation!.absChange).toBeCloseTo(150);
  });

  it("correctly totals prior-month records with $-prefixed USD values", () => {
    const records = [
      makeRecord(TODAY, "200"),
      makeRecord("2026-05-01", "$100"),
      makeRecord("2026-05-09", "$50"),
    ];
    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.deviation).not.toBeNull();
    expect(stats.deviation!.absChange).toBeCloseTo(50); // 200 - 150
  });

  it("correctly totals prior-month records with thousands-formatted values like $2,698.19", () => {
    const records = [
      makeRecord(TODAY, "3000"),
      makeRecord("2026-05-01", "$1,500.00"),
      makeRecord("2026-05-09", "$1,198.19"),
    ];
    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.deviation).not.toBeNull();
    expect(stats.deviation!.absChange).toBeCloseTo(301.81); // 3000 - 2698.19
  });

  it("uses December of prior year when today is in January", () => {
    const records = [
      makeRecord("2026-01-10", "100"),  // Jan MTD
      makeRecord("2025-12-01", "40"),   // Dec (previous month)
      makeRecord("2025-12-10", "60"),
    ];
    const stats = getMtdStats(records, "2026-01-10", iso);
    expect(stats.deviation).not.toBeNull();
    expect(stats.deviation!.priorLabel).toBe("Dec '25");
    expect(stats.deviation!.absChange).toBeCloseTo(0); // 100 - 100
  });

  it("clamps comparison day to last day of short previous month (Mar 31 → Feb 28)", () => {
    const records = [
      makeRecord("2026-03-31", "90"),   // Mar 31 MTD
      makeRecord("2026-02-01", "10"),
      makeRecord("2026-02-28", "20"),
      makeRecord("2026-02-29", "999"),  // non-existent date — not matched
    ];
    const stats = getMtdStats(records, "2026-03-31", iso);
    expect(stats.deviation).not.toBeNull();
    expect(stats.deviation!.priorLabel).toBe("Feb '26");
    expect(stats.deviation!.absChange).toBeCloseTo(60); // 90 - 30
  });
});

// ─── getYtdStats ──────────────────────────────────────────────────────────────

describe("getYtdStats", () => {
  it("includes all records from Jan 1 through today", () => {
    const records = [
      makeRecord("2026-01-01", "100"),
      makeRecord("2026-06-09", "200"),
      makeRecord("2026-06-10", "50"), // future
      makeRecord("2025-12-31", "9"),  // prior year
    ];
    const stats = getYtdStats(records, TODAY, iso);
    expect(stats.count).toBe(2);
    expect(stats.usdTotal).toBeCloseTo(300);
  });

  it("returns null deviation when no prior-year data", () => {
    const stats = getYtdStats([makeRecord(TODAY, "100")], TODAY, iso);
    expect(stats.deviation).toBeNull();
  });

  it("labels prior year correctly", () => {
    const records = [
      makeRecord(TODAY, "100"),
      makeRecord("2025-03-01", "80"),
    ];
    const stats = getYtdStats(records, TODAY, iso);
    expect(stats.deviation!.priorLabel).toBe("2025");
    expect(stats.deviation!.priorTotal).toBeCloseTo(80);
  });
});

// ─── getYearStats ─────────────────────────────────────────────────────────────

describe("getYearStats", () => {
  it("totals the full calendar year, including dates after today", () => {
    const records = [
      makeRecord("2025-01-01", "100"),
      makeRecord("2025-12-31", "200"),
      makeRecord("2024-12-31", "9"),
      makeRecord("2026-01-01", "9"),
    ];
    const stats = getYearStats(records, 2025, iso);
    expect(stats.count).toBe(2);
    expect(stats.usdTotal).toBeCloseTo(300);
  });

  it("compares against the full preceding calendar year", () => {
    const records = [
      makeRecord("2025-06-01", "150"),
      makeRecord("2024-02-01", "50"),
      makeRecord("2024-11-30", "50"),
    ];
    const stats = getYearStats(records, 2025, iso);
    expect(stats.deviation!.priorLabel).toBe("2024");
    expect(stats.deviation!.priorTotal).toBeCloseTo(100);
    expect(stats.deviation!.up).toBe(true);
    expect(stats.deviation!.absChange).toBeCloseTo(50);
    expect(stats.deviation!.pctChange).toBeCloseTo(50);
  });

  it("returns a null deviation when the prior year has no records", () => {
    const stats = getYearStats([makeRecord("2025-06-01", "100")], 2025, iso);
    expect(stats.deviation).toBeNull();
  });

  it("returns zero count for a year with no records", () => {
    const stats = getYearStats([makeRecord("2024-06-01", "100")], 2025, iso);
    expect(stats.count).toBe(0);
    expect(stats.usdTotal).toBe(0);
    expect(stats.deviation!.priorTotal).toBeCloseTo(100);
  });

  it("returns an empty result for an empty dataset", () => {
    expect(getYearStats([], 2025, iso)).toEqual({ count: 0, usdTotal: 0, deviation: null });
  });
});

// ─── getYtdForecast ───────────────────────────────────────────────────────────

describe("getYtdForecast", () => {
  /** One record per date in the inclusive range. */
  function daily(from: string, to: string, usd: string): ExpenseRecord[] {
    const records: ExpenseRecord[] = [];
    for (const date = new Date(`${from}T00:00:00Z`); date.toISOString().slice(0, 10) <= to; date.setUTCDate(date.getUTCDate() + 1)) {
      records.push(makeRecord(date.toISOString().slice(0, 10), usd));
    }
    return records;
  }

  const year2026 = daily("2026-01-01", "2026-12-31", "100");

  it.each([
    ["the last day of a steady year", "2026-12-31", daily("2026-01-01", "2026-12-30", "100"), 36400],
    ["Jan 1, using the last 90 days", "2027-01-01", year2026, 36400],
    ["today's expense added to actual only", "2027-01-01", [...year2026, makeRecord("2027-01-01", "5000")], 41400],
    ["no expense on Jan 1", "2027-01-02", [...year2026, makeRecord("2027-01-02", "100")], 35996.67],
    [
      "early January with a large purchase",
      "2027-01-05",
      [...year2026, makeRecord("2027-01-02", "2000"), makeRecord("2027-01-03", "100"), makeRecord("2027-01-04", "100")],
      45400,
    ],
    [
      "the day before the window switch",
      "2027-03-31",
      [...daily("2026-01-01", "2026-12-31", "200"), ...daily("2027-01-01", "2027-03-30", "100")],
      36705.56,
    ],
    [
      "the window switch at 90 completed days",
      "2027-04-01",
      [...daily("2026-01-01", "2026-12-31", "200"), ...daily("2027-01-01", "2027-03-31", "100")],
      36400,
    ],
    ["the minimum 15-day span and 3 spend days", "2027-06-16", daily("2027-06-01", "2027-06-03", "100"), 4260],
    ["history shorter than 90 days", "2027-01-01", daily("2026-12-01", "2026-12-31", "100"), 36400],
    ["logging started mid-year", "2027-07-10", daily("2027-05-01", "2027-07-09", "100"), 24400],
    ["a leap year", "2028-01-01", daily("2027-01-01", "2027-12-31", "100"), 36500],
    ["a future-dated expense", "2027-01-01", [...year2026, makeRecord("2027-03-01", "999")], 36400],
  ])("should forecast the full year for %s", (_case, today, records, expected) => {
    expect(getYtdForecast(records, today, iso).amountUsd).toBeCloseTo(expected, 2);
  });

  it.each([
    ["the records are empty", "2027-06-16", []],
    ["the history spans only 14 days", "2027-06-16", daily("2027-06-02", "2027-06-04", "100")],
    ["there are only 2 spend days", "2027-06-16", daily("2027-05-01", "2027-05-02", "100")],
    [
      "several records fall on only 2 days",
      "2027-06-16",
      [...daily("2027-05-01", "2027-05-02", "100"), ...daily("2027-05-01", "2027-05-02", "50")],
    ],
    ["the baseline window has no expenses", "2027-01-01", daily("2026-01-01", "2026-06-30", "100")],
  ])("should report not enough data when %s", (_case, today, records) => {
    expect(getYtdForecast(records, today, iso)).toEqual({ amountUsd: null, deviation: null });
  });

  it("should ignore records with unparseable dates", () => {
    const badIso: IsoNormalizer = (s) => (s === "not-a-date" ? null : s);
    const forecast = getYtdForecast([...year2026, makeRecord("not-a-date", "9999")], "2027-01-01", badIso);
    expect(forecast.amountUsd).toBeCloseTo(36400, 2);
  });
});

// ─── getYtdForecast deviation ─────────────────────────────────────────────────

describe("getYtdForecast deviation", () => {
  it("compares the forecast to the prior full calendar year's actual total", () => {
    const records = [
      makeRecord("2025-01-01", "500"),
      makeRecord("2025-06-15", "500"),
      makeRecord("2026-01-01", "100"),
      makeRecord("2026-01-02", "100"),
      makeRecord("2026-01-03", "100"),
    ];
    const forecast = getYtdForecast(records, "2026-06-09", iso);
    expect(forecast.deviation).not.toBeNull();
    expect(forecast.deviation!.priorLabel).toBe("2025");
    expect(forecast.deviation!.priorTotal).toBeCloseTo(1000);
  });

  it("returns a null deviation when the prior year has no expense data", () => {
    const records = [
      makeRecord("2026-01-01", "100"),
      makeRecord("2026-01-02", "100"),
      makeRecord("2026-01-03", "100"),
    ];
    const forecast = getYtdForecast(records, "2026-06-09", iso);
    expect(forecast.amountUsd).not.toBeNull();
    expect(forecast.deviation).toBeNull();
  });

  it("returns a null deviation when the forecast itself is not computable", () => {
    const records = [makeRecord("2026-01-01", "100"), makeRecord("2025-01-01", "100")];
    const forecast = getYtdForecast(records, "2026-06-09", iso);
    expect(forecast.amountUsd).toBeNull();
    expect(forecast.deviation).toBeNull();
  });

  it("treats an exactly-equal forecast and prior-year total as a zero-change 'up' deviation", () => {
    // buildDeviation's `up: absChange >= 0` convention treats a tie as "up" (red),
    // matching the existing app-wide behavior for other cards.
    const currentYearRecords = [
      makeRecord("2026-01-01", "100"),
      makeRecord("2026-01-02", "100"),
      makeRecord("2026-01-03", "100"),
    ];
    const { amountUsd } = getYtdForecast(currentYearRecords, "2026-06-09", iso);
    const records = [...currentYearRecords, makeRecord("2025-06-15", String(amountUsd))];
    const forecast = getYtdForecast(records, "2026-06-09", iso);
    expect(forecast.deviation).not.toBeNull();
    expect(forecast.deviation!.absChange).toBeCloseTo(0);
    expect(forecast.deviation!.up).toBe(true);
  });

  it("marks the deviation 'up' (spend growing) for a large forecast far above the prior year total", () => {
    const records = [
      makeRecord("2025-01-01", "1000"),
      makeRecord("2026-01-01", "100000"),
      makeRecord("2026-01-02", "100000"),
      makeRecord("2026-01-03", "100000"),
    ];
    const forecast = getYtdForecast(records, "2026-06-09", iso);
    expect(forecast.deviation).not.toBeNull();
    expect(forecast.deviation!.up).toBe(true);
    expect(forecast.deviation!.priorTotal).toBeCloseTo(1000);
  });
});

// ─── getMtdDailyAmounts ───────────────────────────────────────────────────────

describe("getMtdDailyAmounts", () => {
  it("has length equal to days in the month", () => {
    const amounts = getMtdDailyAmounts([], "2026-06", iso, TODAY);
    expect(amounts).toHaveLength(30); // June has 30 days
  });

  it("uses null for days after today in the current month", () => {
    const amounts = getMtdDailyAmounts([], "2026-06", iso, TODAY);
    expect(amounts[0]).toBe(0);          // June 1 (past)
    expect(amounts[8]).toBe(0);          // June 9 (today)
    expect(amounts[9]).toBeNull();       // June 10 (future)
  });

  it("accumulates USD per day correctly", () => {
    const records = [
      makeRecord("2026-06-01", "15"),
      makeRecord("2026-06-01", "10"),
      makeRecord("2026-06-09", "42"),
    ];
    const amounts = getMtdDailyAmounts(records, "2026-06", iso, TODAY);
    expect(amounts[0]).toBeCloseTo(25); // June 1
    expect(amounts[8]).toBeCloseTo(42); // June 9
  });

  it("extends actual data through a future-dated expense", () => {
    const amounts = getMtdDailyAmounts([makeRecord("2026-06-12", "42")], "2026-06", iso, TODAY);
    expect(amounts[8]).toBe(0);          // today
    expect(amounts[11]).toBe(42);        // future expense is actual
    expect(amounts[12]).toBeNull();      // later day remains forecast
  });

  it("returns every day as actual data for a completed month", () => {
    const amounts = getMtdDailyAmounts([], "2026-05", iso, TODAY);
    expect(amounts).toHaveLength(31);
    expect(amounts.every((amount) => amount === 0)).toBe(true);
  });

  it("ignores records outside current month", () => {
    const records = [makeRecord("2026-05-31", "100"), makeRecord("2026-07-01", "100")];
    const amounts = getMtdDailyAmounts(records, TODAY, iso, TODAY);
    expect(amounts.slice(0, 9).every((v) => v === 0)).toBe(true);
  });
});

// ─── getRolling12mStats ───────────────────────────────────────────────────────

// R12M_TODAY = June 10, 2026
// windowStart = June 10, 2025  windowEnd = June 9, 2026
// priorStart  = June 10, 2024  priorEnd  = June 9, 2025
const R12M_TODAY = "2026-06-10";

describe("getRolling12mStats", () => {
  it("returns count=0 and no deviation when no records exist", () => {
    const stats = getRolling12mStats([], R12M_TODAY, iso);
    expect(stats.count).toBe(0);
    expect(stats.usdTotal).toBe(0);
    expect(stats.deviation).toBeNull();
  });

  it("sums records within current window and computes deviation vs prior window", () => {
    const records = [
      makeRecord("2025-06-10", "100"), // windowStart — included
      makeRecord("2026-01-15", "200"), // mid-window — included
      makeRecord("2026-06-09", "50"),  // windowEnd — included
      makeRecord("2026-06-10", "999"), // today — excluded from window
      makeRecord("2024-06-10", "80"),  // priorStart — included in prior
      makeRecord("2025-06-09", "120"), // priorEnd — included in prior
    ];
    const stats = getRolling12mStats(records, R12M_TODAY, iso);
    expect(stats.count).toBe(3);
    expect(stats.usdTotal).toBeCloseTo(350);
    expect(stats.deviation).not.toBeNull();
    expect(stats.deviation!.priorLabel).toBe("prior 12M");
    expect(stats.deviation!.absChange).toBeCloseTo(150); // 350 - 200
    expect(stats.deviation!.up).toBe(true);
    expect(stats.deviation!.priorTotal).toBeCloseTo(200); // 80 + 120
  });

  it("returns null deviation when prior window has no records", () => {
    const stats = getRolling12mStats([makeRecord("2026-01-01", "100")], R12M_TODAY, iso);
    expect(stats.count).toBe(1);
    expect(stats.deviation).toBeNull();
  });

  it("includes record exactly on windowStart (June 10, 2025)", () => {
    const stats = getRolling12mStats([makeRecord("2025-06-10", "50")], R12M_TODAY, iso);
    expect(stats.count).toBe(1);
  });

  it("includes record exactly on windowEnd (June 9, 2026)", () => {
    const stats = getRolling12mStats([makeRecord("2026-06-09", "50")], R12M_TODAY, iso);
    expect(stats.count).toBe(1);
  });

  it("excludes record on today (June 10, 2026) from the current window", () => {
    const stats = getRolling12mStats([makeRecord("2026-06-10", "50")], R12M_TODAY, iso);
    expect(stats.count).toBe(0);
  });

  it("includes record on priorStart (June 10, 2024) in prior window", () => {
    const records = [
      makeRecord("2026-01-01", "100"), // current window
      makeRecord("2024-06-10", "80"),  // priorStart
    ];
    const stats = getRolling12mStats(records, R12M_TODAY, iso);
    expect(stats.deviation).not.toBeNull();
  });

  it("includes record on priorEnd (June 9, 2025) in prior window", () => {
    const records = [
      makeRecord("2026-01-01", "100"), // current window
      makeRecord("2025-06-09", "80"),  // priorEnd
    ];
    const stats = getRolling12mStats(records, R12M_TODAY, iso);
    expect(stats.deviation).not.toBeNull();
  });

  it("excludes record before priorStart (June 9, 2024) from prior window", () => {
    const records = [
      makeRecord("2026-01-01", "100"), // current window
      makeRecord("2024-06-09", "999"), // one day before priorStart — excluded
    ];
    const stats = getRolling12mStats(records, R12M_TODAY, iso);
    expect(stats.deviation).toBeNull();
  });

  it("handles January 1 as today — windowEnd rolls over to Dec 31 of prior year", () => {
    // today = 2026-01-01, windowEnd should be 2025-12-31
    const stats = getRolling12mStats([makeRecord("2025-12-31", "50")], "2026-01-01", iso);
    expect(stats.count).toBe(1);
  });

  it("handles today = March 1 after a leap year — windowStart is March 1 prior year", () => {
    // today = 2024-03-01 (year after 2023, non-leap)
    // windowStart = new Date(2023, 2, 1) = 2023-03-01
    // windowEnd   = new Date(2024, 2, 0) = 2024-02-29 (leap day)
    const records = [
      makeRecord("2023-03-01", "100"), // windowStart
      makeRecord("2024-02-29", "50"),  // windowEnd (leap day)
      makeRecord("2024-03-01", "999"), // today — excluded
    ];
    const stats = getRolling12mStats(records, "2024-03-01", iso);
    expect(stats.count).toBe(2);
    expect(stats.usdTotal).toBeCloseTo(150);
  });

  it("shows negative deviation when current window total is lower than prior", () => {
    const records = [
      makeRecord("2026-01-01", "50"),  // current window
      makeRecord("2025-01-01", "200"), // prior window
    ];
    const stats = getRolling12mStats(records, R12M_TODAY, iso);
    expect(stats.deviation!.up).toBe(false);
    expect(stats.deviation!.absChange).toBeCloseTo(150);
  });
});

// ─── buildIsoNormalizer ───────────────────────────────────────────────────────

describe("buildIsoNormalizer", () => {
  it("passes through ISO dates unchanged", () => {
    const normalizer = buildIsoNormalizer([makeRecord("2026-06-09", "10")]);
    expect(normalizer("2026-06-09")).toBe("2026-06-09");
  });

  it("returns null for non-ISO dates when format cannot be detected", () => {
    const normalizer = buildIsoNormalizer([]);
    expect(normalizer("not-a-date")).toBeNull();
  });

  it("converts DD/MM/YYYY sheet format to ISO", () => {
    const records = [
      makeRecord("09/06/2026", "10"),
      makeRecord("15/06/2026", "5"),
      makeRecord("20/06/2026", "8"),
    ];
    const normalizer = buildIsoNormalizer(records);
    expect(normalizer("09/06/2026")).toBe("2026-06-09");
  });
});

// --- formatPctChange --------------------------------------------------------

describe("formatPctChange", () => {
  it.each([
    [15, "15"],
    [35, "35"],
    [10, "10"],
    [100, "100"],
    [9.9, "9.9"],
    [2.7, "2.7"],
    [0.3, "0.3"],
    [0, "0.0"],
  ])("formats %d as '%s'", (pct, expected) => {
    expect(formatPctChange(pct)).toBe(expected);
  });

  it("uses integer for boundary value 10", () => {
    expect(formatPctChange(10)).toBe("10");
  });

  it("uses one decimal for values just below 10", () => {
    expect(formatPctChange(9.9)).toBe("9.9");
  });
});

// --- buildDeviation pctChange precision -----------------------------------

describe("buildDeviation pctChange precision", () => {
  it("stores one decimal digit of precision for small deviations", () => {
    // current=103, prior=100 => 3% change — with integer rounding would be 3, with 1-decimal 3.0
    const records = [
      makeRecord(TODAY, "103"),
      makeRecord("2026-05-01", "100"),
    ];
    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.deviation!.pctChange).toBeCloseTo(3.0);
  });

  it("stores correct 1-decimal pctChange for sub-10% deviation", () => {
    // current=1027, prior=1000 => 2.7% change
    const records = [
      makeRecord(TODAY, "1027"),
      makeRecord("2026-05-01", "1000"),
    ];
    const stats = getMtdStats(records, TODAY, iso);
    expect(stats.deviation!.pctChange).toBeCloseTo(2.7);
  });
});
