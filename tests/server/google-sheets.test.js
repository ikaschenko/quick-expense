// @vitest-environment node

import { getServiceAccountAccessToken } from "../../app-server/google-client.js";

// Mock google-client.js to avoid reading service-account.json and making real OAuth calls.
vi.mock("../../app-server/google-client.js", () => ({
  getServiceAccountAccessToken: vi.fn().mockResolvedValue("sa-mock-token"),
  SERVICE_ACCOUNT_EMAIL: "integr-test@quickexpense-490222.iam.gserviceaccount.com",
}));

const SHEET_NAME = "Expenses";
const NEW_FIXED_HEADERS_NOCURR = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];
const DEFAULT_CUSTOM = ["Channel", "Theme"];

const mockFetch = vi.fn();
global.fetch = mockFetch;

let validateSpreadsheet;
let parseSpreadsheetUrl;
let loadExpenses;
let appendExpenseRow;
let updateExpenseRow;
let hasExactItemSet;
let readExpensesSheetHeader;
let writeConfigSheetMapping;
let detectConfigSheet;
let createSpreadsheet;
let reorderCustomColumnsInSheet;
let findColumnIndex;
let deleteLastExpenseRow;
let getExpenseRowCount;
let parseDateToMs;
let buildDateParser;
let findExpenseStartRow;
let addExpenseRow;
let moveExpenseRow;
let isStructuredHeader;
let writeExpenseValues;
let buildRowChunks;
let getValuesChunked;
let getCachedStructureReport;
let invalidateSheetStructureCache;

beforeAll(async () => {
  ({
    validateSpreadsheet, parseSpreadsheetUrl, loadExpenses, appendExpenseRow, updateExpenseRow, hasExactItemSet,
    writeConfigSheetMapping, detectConfigSheet, readExpensesSheetHeader, createSpreadsheet,
    reorderCustomColumnsInSheet,
    findColumnIndex,
    deleteLastExpenseRow,
    getExpenseRowCount,
    parseDateToMs,
    buildDateParser,
    findExpenseStartRow,
    addExpenseRow,
    moveExpenseRow,
    isStructuredHeader,
    writeExpenseValues,
    buildRowChunks,
    getValuesChunked,
    getCachedStructureReport,
    invalidateSheetStructureCache,
  } = await import("../../app-server/google-sheets.js"));
});

beforeEach(() => {
  mockFetch.mockReset();
});

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

function setupFetchSequence(responses) {
  responses.forEach((r) => mockFetch.mockResolvedValueOnce(r));
}

describe("parseSpreadsheetUrl", () => {
  it("extracts spreadsheet ID from a standard URL", () => {
    expect(
      parseSpreadsheetUrl("https://docs.google.com/spreadsheets/d/abc123-_x/edit"),
    ).toBe("abc123-_x");
  });

  it("returns null for an invalid URL", () => {
    expect(parseSpreadsheetUrl("https://example.com")).toBeNull();
  });
});

describe("validateSpreadsheet", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function headerResponse(headers) {
    return jsonResponse({ values: headers ? [headers] : [] });
  }

  function batchUpdateResponse() {
    return jsonResponse({ replies: [{}] });
  }

  function updateValuesResponse() {
    return { ok: true, status: 200, json: () => Promise.resolve({}) };
  }

  it("auto-creates tab and headers when Expenses tab is missing", async () => {
    setupFetchSequence([
      // getMetadata — no Expenses tab
      metadataResponse(["Sheet1"]),
      // addSheet (batchUpdate)
      batchUpdateResponse(),
      // getValues for header row (empty after creation)
      headerResponse(null),
      // updateValues to write headers
      updateValuesResponse(),
    ]);

    const report = await validateSpreadsheet(TOKEN, SHEET_ID);

    expect(report.tabAction).toBe("created");
    expect(report.headersAction).toBe("created");
    expect(report.sheetCurrencies).toEqual([]);
    expect(report.customColumns).toEqual(DEFAULT_CUSTOM);

    // Verify addSheet was called (2nd fetch call)
    const addSheetCall = mockFetch.mock.calls[1];
    expect(addSheetCall[0]).toContain(":batchUpdate");
    const addSheetBody = JSON.parse(addSheetCall[1].body);
    expect(addSheetBody.requests[0].addSheet.properties.title).toBe(SHEET_NAME);
  });

  it("creates headers when Expenses tab exists but is empty", async () => {
    setupFetchSequence([
      // getMetadata — Expenses tab exists
      metadataResponse(["Expenses"]),
      // getValues for header row — empty
      headerResponse(null),
      // updateValues to write headers
      updateValuesResponse(),
    ]);

    const report = await validateSpreadsheet(TOKEN, SHEET_ID);

    expect(report.tabAction).toBe("found");
    expect(report.headersAction).toBe("created");
    expect(report.sheetCurrencies).toEqual([]);
    expect(report.customColumns).toEqual(DEFAULT_CUSTOM);
  });

  it("returns valid when Expenses tab has correct dynamic headers with custom columns", async () => {
    const dynamicHeaders = ["Date", "PLN", "BYN", "EUR", "USD", "Category", "Spent By", "Spent For", "Comment", "Channel", "Theme"];
    setupFetchSequence([
      metadataResponse(["Expenses"]),
      headerResponse([...dynamicHeaders]),
    ]);

    const report = await validateSpreadsheet(TOKEN, SHEET_ID);

    expect(report.tabAction).toBe("found");
    expect(report.headersAction).toBe("valid");
    expect(report.sheetCurrencies).toEqual(["PLN", "BYN", "EUR"]);
    expect(report.customColumns).toEqual(["Channel", "Theme"]);
  });

  it("returns valid with no custom columns", async () => {
    const headers = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment"];
    setupFetchSequence([
      metadataResponse(["Expenses"]),
      headerResponse([...headers]),
    ]);

    const report = await validateSpreadsheet(TOKEN, SHEET_ID);

    expect(report.headersAction).toBe("valid");
    expect(report.sheetCurrencies).toEqual(["PLN"]);
    expect(report.customColumns).toEqual([]);
  });

  it("throws with headerDetails when headers are invalid (missing SpentBy)", async () => {
    const badHeaders = ["Date", "USD", "Category", "WhoSpent", "Comment"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      headerResponse(badHeaders),
    ]);

    try {
      await validateSpreadsheet(TOKEN, SHEET_ID);
      expect.unreachable("Should have thrown");
    } catch (error) {
      expect(error.message).toContain("header");
    }
  });

  it("throws on Google API error", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ error: { message: "Spreadsheet not found" } }, 404),
    );

    await expect(validateSpreadsheet(TOKEN, SHEET_ID)).rejects.toThrow("Spreadsheet not found");
  });
});

describe("loadExpenses", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  it("maps Comment correctly when custom columns appear before Comment in the sheet", async () => {
    // Sheet header: Date, PLN, USD, Category, Spent By, Spent For, Comment, Channel, Theme
    const header = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment", "Channel", "Theme"];
    const dataRow = ["2026-01-01", "100", "25", "Food", "ivan@x.com", "Family", "samsung galaxy", "cash", "Tech"];

    setupFetchSequence([
      // validateSpreadsheet: getMetadata
      metadataResponse(["Expenses"]),
      // validateSpreadsheet: getValues for header row
      valuesResponse([header]),
      // loadExpenses: getValues for all rows
      valuesResponse([header, dataRow]),
    ]);

    const result = await loadExpenses(TOKEN, SHEET_ID);

    expect(result.records).toHaveLength(1);
    const record = result.records[0];
    expect(record.Comment).toBe("samsung galaxy");
    expect(record.spentFor).toBe("Family");
    expect(record.customFields.Channel).toBe("cash");
    expect(record.customFields.Theme).toBe("Tech");
    expect(record.Category).toBe("Food");
    expect(record.USD).toBe("25");
  });

  it("maps Comment correctly when custom columns appear after Comment in the sheet (standard order)", async () => {
    // Standard header: Date, PLN, USD, Category, Spent By, Spent For, Comment, Channel, Theme
    const header = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment", "Channel", "Theme"];
    const dataRow = ["2026-01-01", "100", "25", "Travel", "ivan@x.com", "Self", "allegro order", "card", "Trip"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      valuesResponse([header, dataRow]),
    ]);

    const result = await loadExpenses(TOKEN, SHEET_ID);

    expect(result.records).toHaveLength(1);
    const record = result.records[0];
    expect(record.Comment).toBe("allegro order");
    expect(record.spentFor).toBe("Self");
    expect(record.customFields.Channel).toBe("card");
  });

  it("maps records correctly when the sheet header casing differs", async () => {
    const header = ["Date", "pln", "USD", "Category", "spent by", "spent for", "comment", "Channel", "Theme"];
    const dataRow = ["2026-01-01", "100", "25", "Food", "ivan@x.com", "Family", "samsung galaxy", "cash", "Tech"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      valuesResponse([header, dataRow]),
    ]);

    const result = await loadExpenses(TOKEN, SHEET_ID);

    expect(result.records).toHaveLength(1);
    expect(result.records[0].spentBy).toBe("ivan@x.com");
    expect(result.records[0].spentFor).toBe("Family");
    expect(result.records[0].Comment).toBe("samsung galaxy");
  });

  it("skips re-fetching column A and reuses the given dateValues when provided", async () => {
    const header = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];
    const report = { headerRow: header, sheetCurrencies: [], customColumns: [] };
    const dateValues = ["2026-01-01", "2026-01-02"];
    // Only the B:endCol data rows are fetched — no header, no column A.
    setupFetchSequence([
      valuesResponse([
        ["25", "Food", "ivan@x.com", "Family", "lunch"],
        ["10", "Travel", "ivan@x.com", "Family", "bus"],
      ]),
    ]);

    const result = await loadExpenses(TOKEN, SHEET_ID, null, { precomputedReport: report, dateValues });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toContain(encodeURIComponent(`${SHEET_NAME}!B2:F`));
    expect(result.records).toHaveLength(2);
    expect(result.records[0].Date).toBe("2026-01-01");
    expect(result.records[0].USD).toBe("25");
    expect(result.records[1].Date).toBe("2026-01-02");
    expect(result.records[1].Comment).toBe("bus");
  });
});

describe("buildRowChunks", () => {
  it("returns a single chunk when the range fits within chunkSize", () => {
    expect(buildRowChunks(2, 100, 5000)).toEqual([[2, 100]]);
  });

  it("splits an exact multiple of chunkSize into equal chunks with no remainder", () => {
    // 2..5001 = 5000 rows (one full chunk), 5002..10001 = another 5000 rows
    expect(buildRowChunks(2, 10001, 5000)).toEqual([
      [2, 5001],
      [5002, 10001],
    ]);
  });

  it("produces a smaller remainder chunk at the end", () => {
    // 2..10001 = 10000 rows (2 full chunks), plus a 3-row remainder 10002..10004
    expect(buildRowChunks(2, 10004, 5000)).toEqual([
      [2, 5001],
      [5002, 10001],
      [10002, 10004],
    ]);
  });

  it("returns an empty array when rowEnd < rowStart (zero rows)", () => {
    expect(buildRowChunks(2, 1, 5000)).toEqual([]);
  });
});

describe("loadExpenses — partial path (startRow/endRow, no dateValues)", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";
  const HEADER = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];
  const REPORT = { headerRow: HEADER, sheetCurrencies: [], customColumns: [] };

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  function batchGetResponse(rowsPerRange) {
    return jsonResponse({ valueRanges: rowsPerRange.map((rows) => ({ values: rows })) });
  }

  function dataRow(i) {
    return ["2026-01-01", String(i), "Food", "a@x.com", "Family", `row-${i}`];
  }

  it("issues a single plain values.get call for a small range (< 5,000 rows)", async () => {
    setupFetchSequence([valuesResponse([dataRow(0), dataRow(1), dataRow(2)])]);

    const result = await loadExpenses(TOKEN, SHEET_ID, null, {
      precomputedReport: REPORT,
      startRow: 2,
      endRow: 4,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const url = mockFetch.mock.calls[0][0];
    expect(url).not.toContain("batchGet");
    expect(url).toContain(encodeURIComponent(`${SHEET_NAME}!A2:F4`));
    expect(result.records).toHaveLength(3);
    expect(result.records[0].rowNumber).toBe(2);
    expect(result.records[2].rowNumber).toBe(4);
  });

  it("issues exactly one batchGet call with 5 ranges for a 21,832-row range, preserving order at chunk boundaries", async () => {
    const startRow = 2;
    const totalRows = 21_832;
    const endRow = startRow + totalRows - 1; // 21833
    const allRows = Array.from({ length: totalRows }, (_, i) => dataRow(i));
    const chunks = buildRowChunks(startRow, endRow, 5000);
    expect(chunks).toHaveLength(5);

    setupFetchSequence([
      batchGetResponse(chunks.map(([s, e]) => allRows.slice(s - startRow, e - startRow + 1))),
    ]);

    const result = await loadExpenses(TOKEN, SHEET_ID, null, {
      precomputedReport: REPORT,
      startRow,
      endRow,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const url = mockFetch.mock.calls[0][0];
    expect(url).toContain("values:batchGet");
    expect(url.match(/ranges=/g) ?? []).toHaveLength(5);

    expect(result.records).toHaveLength(totalRows);
    // No row dropped/duplicated at the chunk boundary (sheet rows 5001/5002 = data indices 4999/5000).
    expect(result.records[4999].Comment).toBe("row-4999");
    expect(result.records[4999].rowNumber).toBe(5001);
    expect(result.records[5000].Comment).toBe("row-5000");
    expect(result.records[5000].rowNumber).toBe(5002);
    expect(result.records[0].rowNumber).toBe(startRow);
    expect(result.records[totalRows - 1].rowNumber).toBe(endRow);
  });
});

describe("getValuesChunked", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function batchGetResponse(rowsPerRange) {
    return jsonResponse({ valueRanges: rowsPerRange.map((rows) => ({ values: rows })) });
  }

  it("issues multiple batchGet calls when chunks exceed MAX_RANGES_PER_BATCH_GET, preserving merged order", async () => {
    const rowStart = 2;
    const totalRows = 120_000;
    const rowEnd = rowStart + totalRows - 1; // 120001
    const allRows = Array.from({ length: totalRows }, (_, i) => [`r${i}`]);
    const chunks = buildRowChunks(rowStart, rowEnd, 5000);
    expect(chunks).toHaveLength(24);

    const firstBatchChunks = chunks.slice(0, 20);
    const secondBatchChunks = chunks.slice(20);

    setupFetchSequence([
      batchGetResponse(firstBatchChunks.map(([s, e]) => allRows.slice(s - rowStart, e - rowStart + 1))),
      batchGetResponse(secondBatchChunks.map(([s, e]) => allRows.slice(s - rowStart, e - rowStart + 1))),
    ]);

    const result = await getValuesChunked(TOKEN, SHEET_ID, SHEET_NAME, "A", "A", rowStart, rowEnd);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0][0].match(/ranges=/g) ?? []).toHaveLength(20);
    expect(mockFetch.mock.calls[1][0].match(/ranges=/g) ?? []).toHaveLength(4);

    expect(result).toHaveLength(totalRows);
    expect(result[0]).toEqual(["r0"]);
    expect(result[totalRows - 1]).toEqual([`r${totalRows - 1}`]);
    // Boundary between the two batchGet calls (chunk 19 ends at row 100001 → data index 99999).
    expect(result[99_999]).toEqual(["r99999"]);
    expect(result[100_000]).toEqual(["r100000"]);
  });
});

describe("getCachedStructureReport / invalidateSheetStructureCache", () => {
  const TOKEN = "test-token";
  const HEADER = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function headerResponse(headers) {
    return jsonResponse({ values: headers ? [headers] : [] });
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a cached report on a second call within the TTL, skipping a fresh fetch", async () => {
    const spreadsheetId = "cache-hit-1";
    setupFetchSequence([metadataResponse(["Expenses"]), headerResponse(HEADER)]);

    const first = await getCachedStructureReport(TOKEN, spreadsheetId);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const second = await getCachedStructureReport(TOKEN, spreadsheetId);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(second).toEqual(first);
  });

  it("fetches fresh data again after the TTL expires", async () => {
    const spreadsheetId = "cache-expiry-1";
    vi.useFakeTimers();
    setupFetchSequence([
      metadataResponse(["Expenses"]),
      headerResponse(HEADER),
      metadataResponse(["Expenses"]),
      headerResponse(HEADER),
    ]);

    await getCachedStructureReport(TOKEN, spreadsheetId);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(61_000);

    await getCachedStructureReport(TOKEN, spreadsheetId);
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  it("invalidateSheetStructureCache forces an immediate fresh fetch", async () => {
    const spreadsheetId = "cache-invalidate-1";
    setupFetchSequence([
      metadataResponse(["Expenses"]),
      headerResponse(HEADER),
      metadataResponse(["Expenses"]),
      headerResponse(HEADER),
    ]);

    await getCachedStructureReport(TOKEN, spreadsheetId);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    invalidateSheetStructureCache(spreadsheetId);

    await getCachedStructureReport(TOKEN, spreadsheetId);
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });
});

describe("isStructuredHeader", () => {
  it('returns true for "Date"', () => expect(isStructuredHeader("Date")).toBe(true));
  it('returns true for "date" (lowercase)', () => expect(isStructuredHeader("date")).toBe(true));
  it('returns true for "USD"', () => expect(isStructuredHeader("USD")).toBe(true));
  it('returns true for "usd" (lowercase)', () => expect(isStructuredHeader("usd")).toBe(true));
  it('returns true for "PLN"', () => expect(isStructuredHeader("PLN")).toBe(true));
  it('returns true for "EUR"', () => expect(isStructuredHeader("EUR")).toBe(true));
  it('returns false for "Category"', () => expect(isStructuredHeader("Category")).toBe(false));
  it('returns false for "Spent By"', () => expect(isStructuredHeader("Spent By")).toBe(false));
  it('returns false for "Comment"', () => expect(isStructuredHeader("Comment")).toBe(false));
  it('returns false for custom column', () => expect(isStructuredHeader("MyCustomColumn")).toBe(false));
});

describe("writeExpenseValues", () => {
  const TOKEN = "tok";
  const SHEET_ID = "sid";

  function noContentResponse() {
    return { ok: true, status: 200, json: () => Promise.resolve({}) };
  }

  it("makes two batchUpdate calls: one USER_ENTERED for structured and one RAW for free-text", async () => {
    setupFetchSequence([noContentResponse(), noContentResponse()]);

    await writeExpenseValues(TOKEN, SHEET_ID, 5, ["2026-01-01", "10", "Food"], ["Date", "USD", "Category"]);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    const body0 = JSON.parse(mockFetch.mock.calls[0][1].body);
    const body1 = JSON.parse(mockFetch.mock.calls[1][1].body);
    expect(body0.valueInputOption).toBe("USER_ENTERED");
    expect(body1.valueInputOption).toBe("RAW");
    expect(mockFetch.mock.calls[0][0]).toContain("values:batchUpdate");
    expect(mockFetch.mock.calls[1][0]).toContain("values:batchUpdate");
  });

  it("routes formula string in Comment only to the RAW call", async () => {
    setupFetchSequence([noContentResponse(), noContentResponse()]);
    const formula = "=IMPORTDATA(\"evil\")";

    await writeExpenseValues(TOKEN, SHEET_ID, 5, ["2026-01-01", "10", formula], ["Date", "USD", "Comment"]);

    const rawBody = JSON.parse(mockFetch.mock.calls[1][1].body);
    const rawValues = rawBody.data.map((d) => d.values[0][0]);
    expect(rawValues).toContain(formula);

    const userBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    const userValues = userBody.data.map((d) => d.values[0][0]);
    expect(userValues).not.toContain(formula);
  });

  it("routes Date and currency amounts only to the USER_ENTERED call", async () => {
    setupFetchSequence([noContentResponse(), noContentResponse()]);

    await writeExpenseValues(TOKEN, SHEET_ID, 5, ["2026-01-01", "100", "a note"], ["Date", "PLN", "Comment"]);

    const userBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    const userValues = userBody.data.map((d) => d.values[0][0]);
    expect(userValues).toContain("2026-01-01");
    expect(userValues).toContain("100");
    expect(userValues).not.toContain("a note");
  });
});

describe("appendExpenseRow", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  function appendResponse(rowNumber = 42) {
    return jsonResponse({
      updates: { updatedRange: `Expenses!A${rowNumber}:I${rowNumber}` },
    });
  }

  it("aligns outgoing row values to actual header order when custom columns appear before Comment", async () => {
    const header = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment", "Channel", "Theme"];
    const canonicalValues = [
      "2026-01-02",
      "120",
      "30",
      "Food",
      "ivan@x.com",
      "Family",
      "samsung galaxy",
      "cash",
      "Tech",
    ];

    setupFetchSequence([
      // validateSpreadsheet
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      // append call
      appendResponse(),
      // writeExpenseValues: USER_ENTERED (structured) + RAW (free-text)
      jsonResponse({}),
      jsonResponse({}),
    ]);

    await appendExpenseRow(TOKEN, SHEET_ID, canonicalValues);

    const appendCall = mockFetch.mock.calls[2];
    expect(appendCall[0]).toContain(":append");
    const body = JSON.parse(appendCall[1].body);

    // Free-text slots (Category, Spent By, Spent For, Comment, Channel, Theme) are blanked
    // for the USER_ENTERED append call; Date, PLN, USD (structured) keep their values.
    expect(body.values[0]).toEqual([
      "2026-01-02",
      "120",
      "30",
      "",
      "",
      "",
      "",
      "",
      "",
    ]);
  });

  it("keeps canonical value order when sheet header is already standard", async () => {
    const header = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment", "Channel", "Theme"];
    const canonicalValues = [
      "2026-01-03",
      "90",
      "22",
      "Travel",
      "ivan@x.com",
      "Self",
      "allegro order",
      "card",
      "Trip",
    ];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      appendResponse(),
      jsonResponse({}),
      jsonResponse({}),
    ]);

    await appendExpenseRow(TOKEN, SHEET_ID, canonicalValues);

    const appendCall = mockFetch.mock.calls[2];
    const body = JSON.parse(appendCall[1].body);
    // Free-text slots blanked in the USER_ENTERED append; Date, PLN, USD kept.
    expect(body.values[0]).toEqual(["2026-01-03", "90", "22", "", "", "", "", "", ""]);
  });

  it("aligns outgoing row values when actual header casing differs", async () => {
    const header = ["Date", "pln", "USD", "Category", "spent by", "spent for", "comment", "Channel", "Theme"];
    const canonicalValues = [
      "2026-01-04",
      "77",
      "19",
      "Other",
      "ivan@x.com",
      "Family",
      "note text",
      "cash",
      "Trip",
    ];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      appendResponse(),
      jsonResponse({}),
      jsonResponse({}),
    ]);

    await appendExpenseRow(TOKEN, SHEET_ID, canonicalValues);

    const appendCall = mockFetch.mock.calls[2];
    const body = JSON.parse(appendCall[1].body);
    // Free-text slots blanked; Date, USD (structured) kept.
    expect(body.values[0]).toEqual(["2026-01-04", "77", "19", "", "", "", "", "", ""]);
  });

  it("returns an ExpenseRecord with rowNumber parsed from updatedRange", async () => {
    const header = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];
    const canonicalValues = ["2026-06-03", "15", "Food", "ivan@x.com", "Family", "lunch"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      appendResponse(7),
      jsonResponse({}),
      jsonResponse({}),
    ]);

    const { record } = await appendExpenseRow(TOKEN, SHEET_ID, canonicalValues);

    expect(record.rowNumber).toBe(7);
    expect(record.Date).toBe("2026-06-03");
    expect(record.USD).toBe("15");
    expect(record.Category).toBe("Food");
    expect(record.spentBy).toBe("ivan@x.com");
    expect(record.spentFor).toBe("Family");
    expect(record.Comment).toBe("lunch");
    expect(record.currencyAmounts).toEqual({});
    expect(record.customFields).toEqual({});
  });

  it("returns rowNumber 0 when updatedRange is missing from response", async () => {
    const header = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];
    const canonicalValues = ["2026-06-03", "10", "Other", "ivan@x.com", "Family", "misc"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      jsonResponse({ updates: {} }),
    ]);

    const { record } = await appendExpenseRow(TOKEN, SHEET_ID, canonicalValues);
    expect(record.rowNumber).toBe(0);
  });

  it("blanks free-text slots in append body and writes actual values via RAW batchUpdate", async () => {
    const header = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];
    const values = ["2026-01-01", "25", "Food", "user@example.com", "Family", "=IMPORTDATA(\"evil\")"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      appendResponse(10),
      jsonResponse({}),  // USER_ENTERED batchUpdate
      jsonResponse({}),  // RAW batchUpdate
    ]);

    await appendExpenseRow(TOKEN, SHEET_ID, values);

    // Append call should have blanks for free-text slots (Category, Spent By, Spent For, Comment); Date and USD kept.
    const appendCall = mockFetch.mock.calls[2];
    expect(appendCall[0]).toContain(":append");
    const appendBody = JSON.parse(appendCall[1].body);
    expect(appendBody.values[0]).toEqual(["2026-01-01", "25", "", "", "", ""]);

    // RAW batchUpdate call should carry the actual formula value.
    const rawCall = mockFetch.mock.calls[4];
    const rawBody = JSON.parse(rawCall[1].body);
    expect(rawBody.valueInputOption).toBe("RAW");
    const commentEntry = rawBody.data.find((d) => d.values[0][0] === "=IMPORTDATA(\"evil\")");
    expect(commentEntry).toBeDefined();
  });
});

describe("updateExpenseRow", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  function updateResponse() {
    return jsonResponse({});
  }

  it("returns an ExpenseRecord with the given rowNumber and updated values", async () => {
    const header = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment"];
    const canonicalValues = ["2026-06-03", "25", "Transport", "ivan@x.com", "Family", "taxi"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      updateResponse(),
      updateResponse(),
    ]);

    const { record } = await updateExpenseRow(TOKEN, SHEET_ID, 5, canonicalValues);

    expect(record.rowNumber).toBe(5);
    expect(record.Date).toBe("2026-06-03");
    expect(record.USD).toBe("25");
    expect(record.Category).toBe("Transport");
    expect(record.spentBy).toBe("ivan@x.com");
    expect(record.spentFor).toBe("Family");
    expect(record.Comment).toBe("taxi");
    expect(record.currencyAmounts).toEqual({});
    expect(record.customFields).toEqual({});
  });

  it("includes currency amounts in returned record when currencies are present", async () => {
    const header = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment"];
    const canonicalValues = ["2026-06-03", "50", "20", "Food", "ivan@x.com", "Family", "groceries"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      updateResponse(),
      updateResponse(),
    ]);

    const { record } = await updateExpenseRow(TOKEN, SHEET_ID, 10, canonicalValues);

    expect(record.rowNumber).toBe(10);
    expect(record.currencyAmounts).toEqual({ PLN: "50" });
    expect(record.USD).toBe("20");
  });
});

describe("hasExactItemSet", () => {
  it("rejects duplicate entries even when the unique items match", () => {
    expect(hasExactItemSet(["A", "B"], ["A", "A"])).toBe(false);
  });

  it("accepts the same items in a different order", () => {
    expect(hasExactItemSet(["A", "B", "C"], ["c", "b", "a"])).toBe(true);
  });
});

describe("reorderCustomColumnsInSheet", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  function batchUpdateResponse() {
    return jsonResponse({ replies: [{}] });
  }

  it("reorders custom columns when mandatory headers are mapped", async () => {
    const header = ["Date", "Amount", "Category", "WhoSpent", "Spent For", "Comment", "Channel", "Theme"];
    const mapping = { USD: "Amount", "Spent By": "WhoSpent" };

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      batchUpdateResponse(),
    ]);

    await reorderCustomColumnsInSheet(TOKEN, SHEET_ID, ["Theme", "Channel"], mapping);

    const batchUpdateCall = mockFetch.mock.calls[2];
    const body = JSON.parse(batchUpdateCall[1].body);
    expect(body.requests).toHaveLength(1);
    expect(body.requests[0].moveDimension.source.startIndex).toBe(7);
    expect(body.requests[0].moveDimension.destinationIndex).toBe(6);
  });

  it("ignores trailing empty header cells when reordering custom columns", async () => {
    const header = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment", "Channel", "Theme", ""];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      batchUpdateResponse(),
    ]);

    await reorderCustomColumnsInSheet(TOKEN, SHEET_ID, ["Theme", "Channel"]);

    const batchUpdateCall = mockFetch.mock.calls[2];
    const body = JSON.parse(batchUpdateCall[1].body);
    expect(body.requests).toHaveLength(1);
    expect(body.requests[0].moveDimension.source.startIndex).toBe(7);
    expect(body.requests[0].moveDimension.destinationIndex).toBe(6);
  });

  it("leftward move: destinationIndex = targetIdx (no adjustment)", async () => {
    // Move Theme(7) before Channel(6): leftward, no +1.
    const header = ["Date", "USD", "Category", "Spent By", "Spent For", "Comment", "Channel", "Theme"];

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      batchUpdateResponse(),
    ]);

    await reorderCustomColumnsInSheet(TOKEN, SHEET_ID, ["Theme", "Channel"]);

    const body = JSON.parse(mockFetch.mock.calls[2][1].body);
    expect(body.requests).toHaveLength(1);
    const move = body.requests[0].moveDimension;
    expect(move.source.startIndex).toBe(7);
    expect(move.destinationIndex).toBe(6);
  });

  it("rightward move formula: destinationIndex = targetIdx + 1", () => {
    // The Sheets API destinationIndex is based on pre-removal coordinates.
    // Rightward (currentIdx < targetIdx): +1 required; leftward: no adjustment.
    const computeDestination = (currentIdx, targetIdx) =>
      currentIdx < targetIdx ? targetIdx + 1 : targetIdx;

    expect(computeDestination(3, 7)).toBe(8); // rightward: +1
    expect(computeDestination(7, 3)).toBe(3); // leftward: no change
  });

  it("returns a specific reason when header structure is invalid", async () => {
    const header = ["Date", "Amount", "Category", "WhoSpent", "Theme"];
    const mapping = { USD: "Amount", "Spent By": "WhoSpent" };

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
    ]);

    await expect(
      reorderCustomColumnsInSheet(TOKEN, SHEET_ID, ["Theme"], mapping),
    ).rejects.toThrow('Expected "Spent For" after "Spent By" but found "Theme"');
  });
});

describe("findColumnIndex", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  it("finds a mapped mandatory column by QE field name", async () => {
    const header = ["Date", "Amount", "Category", "WhoSpent", "Comment", "Theme"];
    const mapping = { USD: "Amount", "Spent By": "WhoSpent" };

    setupFetchSequence([valuesResponse([header])]);

    const idx = await findColumnIndex(TOKEN, SHEET_ID, "Spent By", mapping);
    expect(idx).toBe(4);
  });

  it("returns null when the requested column is missing", async () => {
    setupFetchSequence([valuesResponse([["Date", "USD", "Category", "Spent By", "Comment"]])]);
    const idx = await findColumnIndex(TOKEN, SHEET_ID, "Theme");
    expect(idx).toBeNull();
  });
});

describe("readExpensesSheetHeader", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  it("returns the header row as a string array", async () => {
    setupFetchSequence([valuesResponse([["Date", "USD", "Category", "Spent By", "Comment", "Notes"]])]);
    const result = await readExpensesSheetHeader(TOKEN, SHEET_ID);
    expect(result).toEqual(["Date", "USD", "Category", "Spent By", "Comment", "Notes"]);
  });

  it("returns an empty array when the sheet has no header row", async () => {
    setupFetchSequence([valuesResponse([])]);
    const result = await readExpensesSheetHeader(TOKEN, SHEET_ID);
    expect(result).toEqual([]);
  });

  it("returns an empty array (never throws) when a network error occurs", async () => {
    mockFetch.mockRejectedValueOnce(new Error("network failure"));
    const result = await readExpensesSheetHeader(TOKEN, SHEET_ID);
    expect(result).toEqual([]);
  });
});

describe("detectConfigSheet", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  it("returns { mode: 'default', predefinedCategories: [] } when Config sheet does not exist", async () => {
    setupFetchSequence([metadataResponse(["Expenses"])]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result).toEqual(expect.objectContaining({ mode: "default", predefinedCategories: [] }));
  });

  it("returns { mode: 'config-driven', mapping, predefinedCategories: [] } for a valid Config sheet with no categories", async () => {
    const mapping = { USD: "Amount", "Spent By": "WhoSpent" };
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([["column_mapping", JSON.stringify(mapping)]]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result).toEqual(expect.objectContaining({ mode: "config-driven", mapping, predefinedCategories: [] }));
  });

  it("ignores schema_version row and still returns config-driven for legacy Config sheets", async () => {
    const mapping = { USD: "Amount" };
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([["schema_version", "1"], ["column_mapping", JSON.stringify(mapping)]]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result).toEqual(expect.objectContaining({ mode: "config-driven", mapping, predefinedCategories: [] }));
  });

  it("returns config-no-mapping when Config sheet has no column_mapping row", async () => {
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([["some_other_key", "value"]]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result).toEqual(expect.objectContaining({ mode: "config-no-mapping", predefinedCategories: [] }));
  });

  it("returns config-invalid when column_mapping contains invalid JSON", async () => {
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([["column_mapping", "not-json"]]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result.mode).toBe("config-invalid");
    expect(result.reason).toMatch(/json/i);
    expect(result.predefinedCategories).toEqual([]);
  });

  it("returns config-invalid when column_mapping is not an object", async () => {
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([["column_mapping", "[1,2,3]"]]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result.mode).toBe("config-invalid");
    expect(result.reason).toMatch(/object/i);
    expect(result.predefinedCategories).toEqual([]);
  });

  it("returns { mode: 'default', predefinedCategories: [] } (never throws) when a network error occurs", async () => {
    mockFetch.mockRejectedValueOnce(new Error("network failure"));
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result).toEqual(expect.objectContaining({ mode: "default", predefinedCategories: [] }));
  });

  it("parses categories_list block and returns them in config-no-mapping mode", async () => {
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([
        ["categories_list", "Categories"],
        ["", "Food & Groceries"],
        ["", "Dining Out"],
        ["", "Housing"],
      ]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result.mode).toBe("config-no-mapping");
    expect(result.predefinedCategories).toEqual(["Food & Groceries", "Dining Out", "Housing"]);
  });

  it("parses categories_list block alongside a valid column_mapping", async () => {
    const mapping = { USD: "Amount" };
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([
        ["categories_list", "Categories"],
        ["", "Food & Groceries"],
        ["", "Dining Out"],
        ["column_mapping", JSON.stringify(mapping)],
      ]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result.mode).toBe("config-driven");
    expect(result.predefinedCategories).toEqual(["Food & Groceries", "Dining Out"]);
    expect(result.mapping).toEqual(mapping);
  });

  it("stops categories_list block at the next non-empty column A row", async () => {
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([
        ["categories_list", "Categories"],
        ["", "Food & Groceries"],
        ["column_mapping", "{}"],
        ["", "this row is after column_mapping, not a category"],
      ]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result.predefinedCategories).toEqual(["Food & Groceries"]);
  });

  it("skips blank column B rows within the categories_list block", async () => {
    setupFetchSequence([
      metadataResponse(["Expenses", "Config"]),
      valuesResponse([
        ["categories_list", "Categories"],
        ["", "Food & Groceries"],
        ["", ""],
        ["", "Dining Out"],
      ]),
    ]);
    const result = await detectConfigSheet(TOKEN, SHEET_ID);
    expect(result.predefinedCategories).toEqual(["Food & Groceries", "Dining Out"]);
  });
});

describe("writeConfigSheetMapping", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataWithSheets(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  it("creates Config sheet and writes column_mapping as a single row (no schema_version)", async () => {
    // metadata (no Config), addSheet, updateValues
    setupFetchSequence([
      metadataWithSheets(["Expenses"]),
      jsonResponse({}), // addSheet
      jsonResponse({}), // updateValues
    ]);
    await writeConfigSheetMapping(TOKEN, SHEET_ID, { USD: "Amount" });
    const updateCall = mockFetch.mock.calls[2];
    const body = JSON.parse(updateCall[1].body);
    expect(body.values).toEqual([["column_mapping", JSON.stringify({ USD: "Amount" })]]);
    expect(body.range).toBe("Config!A1:B1");
    // Ensure schema_version was NOT written
    expect(JSON.stringify(body.values)).not.toContain("schema_version");
  });

  it("updates column_mapping row in place when it already exists", async () => {
    // metadata (Config exists), getValues (column_mapping at row 2), updateValues
    setupFetchSequence([
      metadataWithSheets(["Expenses", "Config"]),
      valuesResponse([["schema_version", "1"], ["column_mapping", '{"USD":"Old"}']]),
      jsonResponse({}), // updateValues
    ]);
    await writeConfigSheetMapping(TOKEN, SHEET_ID, { USD: "New" });
    const updateCall = mockFetch.mock.calls[2];
    const body = JSON.parse(updateCall[1].body);
    expect(body.range).toBe("Config!A2:B2");
    expect(body.values).toEqual([["column_mapping", JSON.stringify({ USD: "New" })]]);
  });

  it("appends column_mapping after existing categories when no mapping row exists", async () => {
    // Config exists with 3 rows of categories_list, no column_mapping
    setupFetchSequence([
      metadataWithSheets(["Expenses", "Config"]),
      valuesResponse([
        ["categories_list", "Categories"],
        ["", "Food & Groceries"],
        ["", "Dining Out"],
      ]),
      jsonResponse({}), // updateValues appended at row 4
    ]);
    await writeConfigSheetMapping(TOKEN, SHEET_ID, { USD: "Amount" });
    const updateCall = mockFetch.mock.calls[2];
    const body = JSON.parse(updateCall[1].body);
    expect(body.range).toBe("Config!A4:B4");
    expect(body.values).toEqual([["column_mapping", JSON.stringify({ USD: "Amount" })]]);
  });
});

describe("loadExpenses with column mapping", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";

  function metadataResponse(sheetNames) {
    return jsonResponse({
      sheets: sheetNames.map((title, i) => ({ properties: { sheetId: i, title } })),
    });
  }

  function valuesResponse(rows) {
    return jsonResponse({ values: rows });
  }

  it("reads data using user column names and returns QE field names", async () => {
    // User sheet has "Amount" instead of "USD" and "WhoSpent" instead of "Spent By"
    const header = ["Date", "Amount", "Category", "WhoSpent", "Spent For", "Comment"];
    const dataRow = ["2026-01-01", "42", "Food", "alice", "bob", "lunch"];
    const mapping = { USD: "Amount", "Spent By": "WhoSpent" };

    setupFetchSequence([
      metadataResponse(["Expenses"]),
      valuesResponse([header]),
      valuesResponse([header, dataRow]),
    ]);

    const result = await loadExpenses(TOKEN, SHEET_ID, mapping);
    expect(result.records).toHaveLength(1);
    const record = result.records[0];
    expect(record.USD).toBe("42");
    expect(record.spentBy).toBe("alice");
    expect(record.spentFor).toBe("bob");
    expect(record.Comment).toBe("lunch");
    expect(record.Category).toBe("Food");
  });
});

describe("createSpreadsheet", () => {
  const TOKEN = "test-token";
  const SA_TOKEN = "sa-mock-token";
  const TEMPLATE_ID = "1uE3OmvxHg03aETXg0msInAVniWZfoadwdpxf1gR2ENg";

  const mockTemplateSheets = {
    sheets: [
      { properties: { sheetId: 1001, title: "Expenses" } },
      { properties: { sheetId: 1002, title: "Config" } },
    ],
  };

  const createdSpreadsheet = {
    spreadsheetId: "new-id-123",
    sheets: [{ properties: { sheetId: 0 } }],
  };

  // 204 No Content response for the permission DELETE cleanup
  function noContentResponse() {
    return { ok: true, status: 204, json: () => Promise.resolve(undefined) };
  }

  beforeAll(() => {
    process.env.GOOGLE_API_KEY = "test-api-key";
  });

  // Standard mock sequence (no named ranges):
  // 1. fetchTemplateSheets (API key GET)
  // 2. POST /v4/spreadsheets   (create blank spreadsheet, user token)
  // 3. POST /drive/v3/files/{id}/permissions  (grant SA editor, user token)
  // 4. POST /v4/spreadsheets/{templateId}/sheets/1001:copyTo  (SA token)
  // 5. POST /v4/spreadsheets/{templateId}/sheets/1002:copyTo  (SA token)
  // 6. POST /v4/spreadsheets/{newId}:batchUpdate  (rename + delete default sheet, SA token)
  // 7. DELETE /drive/v3/files/{newId}/permissions/{permId}  (remove SA, user token)
  function mockAllCalls() {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(mockTemplateSheets))           // fetchTemplateSheets
      .mockResolvedValueOnce(jsonResponse(createdSpreadsheet))           // create spreadsheet
      .mockResolvedValueOnce(jsonResponse({ id: "perm-456" }))          // grant SA editor
      .mockResolvedValueOnce(jsonResponse({ sheetId: 2001 }))           // copyTo sheet 1001
      .mockResolvedValueOnce(jsonResponse({ sheetId: 2002 }))           // copyTo sheet 1002
      .mockResolvedValueOnce(jsonResponse({}))                          // batchUpdate rename+delete
      .mockResolvedValueOnce(noContentResponse());                       // DELETE permission
  }

  it("returns spreadsheetId and spreadsheetUrl on success", async () => {
    mockAllCalls();
    const result = await createSpreadsheet(TOKEN, "My Expenses");
    expect(result).toEqual({
      spreadsheetId: "new-id-123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/new-id-123/edit",
    });
  });

  it("creates a blank spreadsheet with the given title using the user token", async () => {
    mockAllCalls();
    await createSpreadsheet(TOKEN, "My Expenses");

    const createCall = mockFetch.mock.calls.find((c) => c[0] === "https://sheets.googleapis.com/v4/spreadsheets" && c[1]?.method === "POST");
    expect(createCall).toBeDefined();
    expect(JSON.parse(createCall[1].body).properties.title).toBe("My Expenses");
    expect(createCall[1].headers.Authorization).toBe("Bearer test-token");
  });

  it("fetches template metadata via API key (no OAuth)", async () => {
    mockAllCalls();
    await createSpreadsheet(TOKEN, "My Expenses");

    const templateCall = mockFetch.mock.calls.find((c) => c[0]?.includes(TEMPLATE_ID));
    expect(templateCall).toBeDefined();
    expect(templateCall[0]).toContain("fields=");
    expect(templateCall[0]).not.toContain("key=");
    expect(templateCall[0]).not.toContain("test-api-key");
    expect(templateCall[1].headers["X-Goog-Api-Key"]).toBe("test-api-key");
  });

  it("grants SA editor access on the new spreadsheet using the user token", async () => {
    mockAllCalls();
    await createSpreadsheet(TOKEN, "My Expenses");

    const permCall = mockFetch.mock.calls.find((c) => c[0]?.includes("permissions") && c[1]?.method === "POST");
    expect(permCall).toBeDefined();
    expect(permCall[0]).toContain("new-id-123");
    expect(permCall[1].headers.Authorization).toBe("Bearer test-token");
    const body = JSON.parse(permCall[1].body);
    expect(body.role).toBe("writer");
    expect(body.type).toBe("user");
    expect(body.emailAddress).toBe("integr-test@quickexpense-490222.iam.gserviceaccount.com");
  });

  it("calls copyTo for each template sheet using the SA token", async () => {
    mockAllCalls();
    await createSpreadsheet(TOKEN, "My Expenses");

    const copyCalls = mockFetch.mock.calls.filter((c) => c[0]?.includes(":copyTo"));
    expect(copyCalls).toHaveLength(2);
    expect(copyCalls[0][0]).toContain(`${TEMPLATE_ID}/sheets/1001:copyTo`);
    expect(copyCalls[0][1].headers.Authorization).toBe(`Bearer ${SA_TOKEN}`);
    expect(JSON.parse(copyCalls[0][1].body).destinationSpreadsheetId).toBe("new-id-123");
    expect(copyCalls[1][0]).toContain(`${TEMPLATE_ID}/sheets/1002:copyTo`);
  });

  it("renames copied sheets to original titles and deletes default Sheet1 via SA token", async () => {
    mockAllCalls();
    await createSpreadsheet(TOKEN, "My Expenses");

    const batchCall = mockFetch.mock.calls.find((c) => c[0]?.includes("new-id-123:batchUpdate"));
    expect(batchCall).toBeDefined();
    expect(batchCall[1].headers.Authorization).toBe(`Bearer ${SA_TOKEN}`);
    const { requests } = JSON.parse(batchCall[1].body);
    const renameReqs = requests.filter((r) => r.updateSheetProperties);
    expect(renameReqs).toHaveLength(2);
    expect(renameReqs[0].updateSheetProperties.properties).toEqual({ sheetId: 2001, title: "Expenses" });
    expect(renameReqs[1].updateSheetProperties.properties).toEqual({ sheetId: 2002, title: "Config" });
    expect(requests).toContainEqual({ deleteSheet: { sheetId: 0 } });
  });

  it("removes SA editor permission after copy using the user token", async () => {
    mockAllCalls();
    await createSpreadsheet(TOKEN, "My Expenses");

    const deleteCall = mockFetch.mock.calls.find((c) => c[1]?.method === "DELETE");
    expect(deleteCall).toBeDefined();
    expect(deleteCall[0]).toContain("new-id-123/permissions/perm-456");
    expect(deleteCall[1].headers.Authorization).toBe("Bearer test-token");
  });

  it("skips named range batchUpdate when template has no named ranges", async () => {
    mockAllCalls();
    await createSpreadsheet(TOKEN, "My Expenses");

    const batchCalls = mockFetch.mock.calls.filter((c) => c[0]?.includes(":batchUpdate"));
    expect(batchCalls).toHaveLength(1); // only the rename+delete batchUpdate
  });

  it("throws templateCopyFailed error when copyTo fails, still removes SA permission", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(mockTemplateSheets))          // fetchTemplateSheets
      .mockResolvedValueOnce(jsonResponse(createdSpreadsheet))          // create
      .mockResolvedValueOnce(jsonResponse({ id: "perm-456" }))         // grant SA
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Not found" } }, 404)) // copyTo fails
      .mockResolvedValueOnce(noContentResponse());                      // DELETE permission (cleanup)

    await expect(createSpreadsheet(TOKEN, "Fail")).rejects.toMatchObject({
      message: expect.stringContaining("Could not copy the template"),
      templateCopyFailed: true,
      templateUrl: expect.stringContaining(TEMPLATE_ID),
    });

    // SA permission cleanup still called despite the error
    const deleteCall = mockFetch.mock.calls.find((c) => c[1]?.method === "DELETE");
    expect(deleteCall).toBeDefined();
  });

  it("throws a friendly 'prepare the template service' error when the template fetch fails", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Template not found" } }, 404))
      .mockResolvedValueOnce(jsonResponse(createdSpreadsheet));
    await expect(createSpreadsheet(TOKEN, "Fail")).rejects.toMatchObject({
      message: "Couldn't prepare the template service. Please make a copy manually.",
      templateCopyFailed: true,
      templateUrl: expect.stringContaining(TEMPLATE_ID),
    });
  });

  it("throws a friendly 'prepare the template service' error when the SA token fetch fails", async () => {
    getServiceAccountAccessToken.mockRejectedValueOnce(new Error("SA auth unavailable"));
    mockFetch.mockResolvedValueOnce(jsonResponse(mockTemplateSheets));
    await expect(createSpreadsheet(TOKEN, "Fail")).rejects.toMatchObject({
      message: "Couldn't prepare the template service. Please make a copy manually.",
      templateCopyFailed: true,
      templateUrl: expect.stringContaining(TEMPLATE_ID),
    });
  });

  it("throws a friendly 'create your spreadsheet file' error when the spreadsheet create call fails", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(mockTemplateSheets))
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Insufficient permissions" } }, 403));
    await expect(createSpreadsheet(TOKEN, "Fail")).rejects.toMatchObject({
      message: "Couldn't create your spreadsheet file. Please make a copy manually.",
      templateCopyFailed: true,
      templateUrl: expect.stringContaining(TEMPLATE_ID),
    });
  });

  it("should surface missing Drive access without the manual-copy fallback", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(mockTemplateSheets))
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Request had insufficient authentication scopes." } }, 403));

    const error = await createSpreadsheet(TOKEN, "Fail").catch((err) => err);

    expect(error).toMatchObject({ code: "DRIVE_ACCESS_MISSING", logged: true });
    expect(error.templateCopyFailed).toBeUndefined();
  });

  it("throws a friendly 'grant setup access' error when the SA permission grant fails", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(mockTemplateSheets))          // fetchTemplateSheets
      .mockResolvedValueOnce(jsonResponse(createdSpreadsheet))          // create
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Permission denied" } }, 403)); // grant SA fails
    await expect(createSpreadsheet(TOKEN, "Fail")).rejects.toMatchObject({
      message: "Couldn't grant setup access to your spreadsheet. Please make a copy manually.",
      templateCopyFailed: true,
      templateUrl: expect.stringContaining(TEMPLATE_ID),
    });
  });

  it("throws Invalid spreadsheetId when the API returns a path-traversal id, without calling any downstream fetch", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(mockTemplateSheets))
      .mockResolvedValueOnce(jsonResponse({ ...createdSpreadsheet, spreadsheetId: "../evil/path" }));
    const callCountBefore = mockFetch.mock.calls.length;
    await expect(createSpreadsheet(TOKEN, "Fail")).rejects.toThrow("Invalid spreadsheetId");
    expect(mockFetch.mock.calls.length).toBe(callCountBefore + 2); // only the two setup calls, nothing downstream
  });

  describe("named ranges", () => {
    const templateWithNamedRanges = {
      sheets: [
        { properties: { sheetId: 1001, title: "Expenses" } },
        { properties: { sheetId: 1002, title: "Config" } },
      ],
      namedRanges: [
        {
          namedRangeId: "abc123",
          name: "CategoryList",
          range: { sheetId: 1002, startRowIndex: 1, endRowIndex: 10, startColumnIndex: 0, endColumnIndex: 1 },
        },
      ],
    };

    function mockNamedRangeCalls() {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(templateWithNamedRanges))    // fetchTemplateSheets
        .mockResolvedValueOnce(jsonResponse(createdSpreadsheet))          // create
        .mockResolvedValueOnce(jsonResponse({ id: "perm-456" }))         // grant SA
        .mockResolvedValueOnce(jsonResponse({ sheetId: 2001 }))          // copyTo 1001
        .mockResolvedValueOnce(jsonResponse({ sheetId: 2002 }))          // copyTo 1002
        .mockResolvedValueOnce(jsonResponse({}))                         // batchUpdate rename+delete
        .mockResolvedValueOnce(jsonResponse({}))                         // batchUpdate addNamedRange
        .mockResolvedValueOnce(noContentResponse());                      // DELETE permission
    }

    it("adds a second batchUpdate for named ranges when template has them", async () => {
      mockNamedRangeCalls();
      await createSpreadsheet(TOKEN, "Test");

      const batchCalls = mockFetch.mock.calls.filter((c) => c[0]?.includes(":batchUpdate"));
      expect(batchCalls).toHaveLength(2);
    });

    it("named range batchUpdate uses SA token and remaps sheetId to the copied sheet", async () => {
      mockNamedRangeCalls();
      await createSpreadsheet(TOKEN, "Test");

      const batchCalls = mockFetch.mock.calls.filter((c) => c[0]?.includes(":batchUpdate"));
      const namedRangeBatch = batchCalls[1];
      expect(namedRangeBatch[1].headers.Authorization).toBe(`Bearer ${SA_TOKEN}`);
      const { requests } = JSON.parse(namedRangeBatch[1].body);
      expect(requests).toHaveLength(1);
      const nr = requests[0].addNamedRange.namedRange;
      expect(nr.name).toBe("CategoryList");
      expect(nr.range.sheetId).toBe(2002); // remapped from template 1002 → new 2002
      expect(nr.namedRangeId).toBeUndefined(); // ID stripped, Google assigns a new one
    });
  });
});

describe("deleteLastExpenseRow", () => {
  const TOKEN = "test-token";
  const SHEET_ID = "spreadsheet-123";
  const SHEET_GID = 0;

  function colAResponse(dataRowCount) {
    // First row is header "Date", followed by dataRowCount data rows
    const rows = [["Date"], ...Array.from({ length: dataRowCount }, (_, i) => [`2026-01-0${i + 1}`])];
    return jsonResponse({ values: rows });
  }

  function metadataResponse() {
    return jsonResponse({
      sheets: [{ properties: { sheetId: SHEET_GID, title: "Expenses" } }],
    });
  }

  function noContent() {
    return { ok: true, status: 204, json: () => Promise.resolve(null) };
  }

  it("deletes the last row when expected count matches actual count", async () => {
    setupFetchSequence([
      colAResponse(3),      // getValues Expenses!A:A — 3 data rows
      metadataResponse(),   // getMetadata for sheetId
      noContent(),          // batchUpdate deleteDimension
    ]);

    await deleteLastExpenseRow(TOKEN, SHEET_ID, 3);

    const batchCall = mockFetch.mock.calls[2];
    expect(batchCall[0]).toContain(":batchUpdate");
    const body = JSON.parse(batchCall[1].body);
    const range = body.requests[0].deleteDimension.range;
    expect(range.dimension).toBe("ROWS");
    expect(range.startIndex).toBe(3); // 0-based: header=0, row1=1, row2=2, row3=3
    expect(range.endIndex).toBe(4);
    expect(range.sheetId).toBe(SHEET_GID);
  });

  it("throws CONFLICT error when actual row count differs from expected", async () => {
    setupFetchSequence([
      colAResponse(4), // sheet has 4 rows, caller expects 3
    ]);

    const err = await deleteLastExpenseRow(TOKEN, SHEET_ID, 3).catch((e) => e);
    expect(err.code).toBe("CONFLICT");
    expect(err.message).toMatch(/updated since last load/i);
    // batchUpdate must not have been called
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("throws when sheet has no data rows", async () => {
    setupFetchSequence([
      colAResponse(0), // only header row present
    ]);

    await expect(deleteLastExpenseRow(TOKEN, SHEET_ID, 0)).rejects.toThrow("No expense rows to delete");
  });
});

describe("getExpenseRowCount", () => {
  const TOKEN = "tok";
  const SHEET_ID = "sid";

  function colAResponse(totalRowsIncludingHeader) {
    const rows = Array.from({ length: totalRowsIncludingHeader }, (_, i) =>
      i === 0 ? ["Date"] : [`2024-01-0${i}`],
    );
    return jsonResponse({ values: rows });
  }

  it("returns data row count when sheet has header plus data rows", async () => {
    setupFetchSequence([colAResponse(4)]); // header + 3 data rows
    const count = await getExpenseRowCount(TOKEN, SHEET_ID);
    expect(count).toBe(3);
  });

  it("returns 0 when sheet has only the header row", async () => {
    setupFetchSequence([jsonResponse({ values: [["Date"]] })]);
    const count = await getExpenseRowCount(TOKEN, SHEET_ID);
    expect(count).toBe(0);
  });

  it("returns 0 when sheet is completely empty", async () => {
    setupFetchSequence([jsonResponse({})]); // no `values` key
    const count = await getExpenseRowCount(TOKEN, SHEET_ID);
    expect(count).toBe(0);
  });

  it("returns 0 when the Sheets API throws (safe fallback)", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Network error"));
    const count = await getExpenseRowCount(TOKEN, SHEET_ID);
    expect(count).toBe(0);
  });
});

describe("buildDateParser / parseDateToMs", () => {
  it("parses ISO YYYY-MM-DD dates", () => {
    const parser = buildDateParser(["2024-06-15"]);
    expect(parseDateToMs("2024-06-15", parser)).toBe(Date.UTC(2024, 5, 15));
  });

  it("detects MM/DD/YYYY when no segment exceeds 12 (defaults to month-first)", () => {
    const parser = buildDateParser(["01/06/2024"]);
    // Default assumption: month=01, day=06
    expect(parseDateToMs("01/06/2024", parser)).toBe(Date.UTC(2024, 0, 6));
  });

  it("detects DD/MM/YYYY when first segment exceeds 12", () => {
    const parser = buildDateParser(["15/06/2024", "20/03/2023"]);
    expect(parseDateToMs("15/06/2024", parser)).toBe(Date.UTC(2024, 5, 15));
  });

  it("detects MM/DD/YYYY when second segment exceeds 12", () => {
    const parser = buildDateParser(["06/15/2024", "03/20/2023"]);
    expect(parseDateToMs("06/15/2024", parser)).toBe(Date.UTC(2024, 5, 15));
  });

  it("parses dot-separated DD.MM.YYYY when first segment exceeds 12", () => {
    const parser = buildDateParser(["15.06.2024"]);
    expect(parseDateToMs("15.06.2024", parser)).toBe(Date.UTC(2024, 5, 15));
  });

  it("returns null for empty string", () => {
    const parser = buildDateParser(["2024-01-01"]);
    expect(parseDateToMs("", parser)).toBeNull();
  });

  it("returns null for null input", () => {
    const parser = buildDateParser(["2024-01-01"]);
    expect(parseDateToMs(null, parser)).toBeNull();
  });

  it("returns null when parser is null", () => {
    expect(parseDateToMs("2024-01-01", null)).toBeNull();
  });

  it("returns null for unrecognized format", () => {
    const parser = buildDateParser(["2024-01-01"]);
    expect(parseDateToMs("not-a-date", parser)).toBeNull();
  });

  it("buildDateParser returns null for empty samples array", () => {
    expect(buildDateParser([])).toBeNull();
  });

  it("buildDateParser returns null when samples are unrecognizable", () => {
    expect(buildDateParser(["foo", "bar"])).toBeNull();
  });
});

describe("findExpenseStartRow", () => {
  const TOKEN = "tok";
  const SHEET_ID = "sid";

  function colAResponse(dates) {
    const rows = [["Date"], ...dates.map((d) => [d])];
    return jsonResponse({ values: rows });
  }

  it("returns isSplit:false for an empty sheet", async () => {
    setupFetchSequence([jsonResponse({ values: [["Date"]] })]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result).toEqual({ startRow: 2, totalRows: 0, isSplit: false, dateOrderIssueRows: [], dateValues: [] });
  });

  it("returns isSplit:false when all records are within the recent window", async () => {
    const recentDates = Array.from({ length: 50 }, (_, i) => {
      const d = new Date();
      d.setMonth(d.getMonth() - 6);
      d.setDate(d.getDate() + i);
      return d.toISOString().slice(0, 10);
    });
    setupFetchSequence([colAResponse(recentDates)]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.isSplit).toBe(false);
    expect(result.startRow).toBe(2);
    expect(result.dateOrderIssueRows).toEqual([]);
  });

  it("splits correctly when enough historical rows exist", async () => {
    // Build 30 old rows (3 years ago) + 30 recent rows (6 months ago)
    const oldDates = Array.from({ length: 30 }, (_, i) => {
      const d = new Date();
      d.setFullYear(d.getFullYear() - 3);
      d.setDate(d.getDate() + i);
      return d.toISOString().slice(0, 10);
    });
    const recentDates = Array.from({ length: 30 }, (_, i) => {
      const d = new Date();
      d.setMonth(d.getMonth() - 6);
      d.setDate(d.getDate() + i);
      return d.toISOString().slice(0, 10);
    });
    setupFetchSequence([colAResponse([...oldDates, ...recentDates])]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.isSplit).toBe(true);
    expect(result.startRow).toBeGreaterThan(2);
    expect(result.totalRows).toBe(60);
    // startRow should point to the first recent record: index 30 → spreadsheet row 32
    expect(result.startRow).toBe(32);
  });

  it("returns isSplit:false when historical row count is below MIN_HISTORY_ROWS threshold", async () => {
    // Only 5 old rows — not worth splitting
    const fewOld = Array.from({ length: 5 }, (_, i) => {
      const d = new Date();
      d.setFullYear(d.getFullYear() - 3);
      d.setDate(d.getDate() + i);
      return d.toISOString().slice(0, 10);
    });
    const recent = Array.from({ length: 30 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - 30 + i);
      return d.toISOString().slice(0, 10);
    });
    setupFetchSequence([colAResponse([...fewOld, ...recent])]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.isSplit).toBe(false);
  });

  it("returns isSplit:false when date format is unrecognizable", async () => {
    const badDates = Array.from({ length: 40 }, () => "not-a-date");
    setupFetchSequence([colAResponse(badDates)]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.isSplit).toBe(false);
    expect(result.dateOrderIssueRows).toEqual([]);
  });

  it("sets dateOrderIssueRows with the out-of-order sheet row numbers", async () => {
    // dateValues index 2 (2026-01-10) is earlier than index 1 (2026-01-15) → sheet row 4 is out of order
    const outOfOrderDates = [
      "2026-01-01", "2026-01-15", "2026-01-10", "2026-01-20",
    ];
    setupFetchSequence([colAResponse(outOfOrderDates)]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.dateOrderIssueRows).toEqual([4]); // index 2 → sheet row 2+2=4
  });

  it("reports up to 3 out-of-order rows", async () => {
    // Indices 1, 3, 5 are each earlier than their predecessor → sheet rows 3, 5, 7
    const dates = ["2026-01-10", "2026-01-05", "2026-01-20", "2026-01-08", "2026-01-30", "2026-01-01", "2026-02-01"];
    setupFetchSequence([colAResponse(dates)]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.dateOrderIssueRows).toHaveLength(3);
    expect(result.dateOrderIssueRows).toEqual([3, 5, 7]);
  });

  it("sets dateOrderIssueRows to empty array when all rows are in ascending order", async () => {
    const orderedDates = ["2025-01-01", "2025-06-15", "2026-01-01", "2026-06-16"];
    setupFetchSequence([colAResponse(orderedDates)]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.dateOrderIssueRows).toEqual([]);
  });

  it("sets dateOrderIssueRows to empty array when rows share the same date (ties are allowed)", async () => {
    const sameDateRows = ["2026-01-01", "2026-01-01", "2026-06-16"];
    setupFetchSequence([colAResponse(sameDateRows)]);
    const result = await findExpenseStartRow(TOKEN, SHEET_ID, 24);
    expect(result.dateOrderIssueRows).toEqual([]);
  });
});

describe("addExpenseRow", () => {
  const TOKEN = "tok";
  const SHEET_ID = "sid";
  const CURRENCIES = ["PLN"];
  const CUSTOM = [];
  const canonicalValues = ["2026-01-01", "100", "50", "Food", "user@example.com", "Family", "Lunch"];

  function sheetMetaResponse(sheetId = 0) {
    return jsonResponse({
      sheets: [{ properties: { title: "Expenses", sheetId } }],
    });
  }

  function headerResponse(headers) {
    return jsonResponse({ values: [headers] });
  }

  function colAResponse(dates) {
    return jsonResponse({ values: [["Date"], ...dates.map((d) => [d])] });
  }

  it("uses append mode when submitted date >= last row date", async () => {
    const headers = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment"];
    // canonicalValues date = 2026-01-01; last row date = 2025-12-31 → submitted >= last → append
    setupFetchSequence([
      colAResponse(["2025-06-01", "2025-12-31"]),      // date column read
      sheetMetaResponse(),                               // validateSpreadsheet – getMetadata
      headerResponse(headers),                           // validateSpreadsheet – header row
      jsonResponse({ updates: { updatedRange: "Expenses!A3:F3" } }), // sheets append
      jsonResponse({}),                                  // writeExpenseValues USER_ENTERED
      jsonResponse({}),                                  // writeExpenseValues RAW
    ]);
    const result = await addExpenseRow(TOKEN, SHEET_ID, canonicalValues);
    expect(result.insertMode).toBe(false);
    expect(result.record).toBeDefined();
  });

  it("uses insert mode when submitted date < last row date on ordered sheet", async () => {
    const headers = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment"];
    const pastValues = ["2025-06-01", "100", "50", "Food", "user@example.com", "Family", "Lunch"];
    setupFetchSequence([
      colAResponse(["2025-01-01", "2025-06-15", "2026-01-01"]),  // date column read
      sheetMetaResponse(),                                         // validateSpreadsheet – getMetadata
      headerResponse(headers),                                     // validateSpreadsheet – header row
      sheetMetaResponse(),                                         // insert mode: getMetadata for sheetId
      { ok: true, status: 200, json: () => Promise.resolve({}) }, // batchUpdate insertDimension
      { ok: true, status: 200, json: () => Promise.resolve({}) }, // writeExpenseValues USER_ENTERED
      { ok: true, status: 200, json: () => Promise.resolve({}) }, // writeExpenseValues RAW
    ]);
    const result = await addExpenseRow(TOKEN, SHEET_ID, pastValues);
    expect(result.insertMode).toBe(true);
    // pastValues date 2025-06-01 falls between row index 1 (2025-06-15 is after it) — 
    // last date <= 2025-06-01 is at index 0 (2025-01-01). New row goes after data row 1 → sheet row 3.
    expect(result.record.rowNumber).toBe(3);
  });

  it("falls back to append mode when sheet has date order issue", async () => {
    const headers = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment"];
    // Out-of-order: 2025-01-01 appears after 2026-06-01
    setupFetchSequence([
      colAResponse(["2026-06-01", "2025-01-01"]),       // date column read (out of order)
      sheetMetaResponse(),                               // validateSpreadsheet – getMetadata
      headerResponse(headers),                           // validateSpreadsheet – header row
      jsonResponse({ updates: { updatedRange: "Expenses!A4:F4" } }), // sheets append
      jsonResponse({}),                                  // writeExpenseValues USER_ENTERED
      jsonResponse({}),                                  // writeExpenseValues RAW
    ]);
    const pastValues = ["2024-12-01", "100", "50", "Food", "user@example.com", "Family", "Lunch"];
    const result = await addExpenseRow(TOKEN, SHEET_ID, pastValues);
    expect(result.insertMode).toBe(false);
  });

  it("uses append mode when sheet has no data rows", async () => {
    const headers = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment"];
    setupFetchSequence([
      jsonResponse({ values: [["Date"]] }),              // date column read (header only)
      sheetMetaResponse(),                               // validateSpreadsheet – getMetadata
      headerResponse(headers),                           // validateSpreadsheet – header row
      jsonResponse({ updates: { updatedRange: "Expenses!A2:F2" } }), // sheets append
      jsonResponse({}),                                  // writeExpenseValues USER_ENTERED
      jsonResponse({}),                                  // writeExpenseValues RAW
    ]);
    const result = await addExpenseRow(TOKEN, SHEET_ID, canonicalValues);
    expect(result.insertMode).toBe(false);
  });
});

describe("moveExpenseRow", () => {
  const TOKEN = "tok";
  const SHEET_ID = "sid";
  const headers = ["Date", "PLN", "USD", "Category", "Spent By", "Spent For", "Comment"];

  function sheetMetaResponse(sheetId = 0) {
    return jsonResponse({ sheets: [{ properties: { title: "Expenses", sheetId } }] });
  }

  function headerResponse(h) {
    return jsonResponse({ values: [h] });
  }

  function colAResponse(dates) {
    return jsonResponse({ values: [["Date"], ...dates.map((d) => [d])] });
  }

  function updateValuesResponse() {
    return { ok: true, status: 200, json: () => Promise.resolve({}) };
  }

  function batchUpdateResponse() {
    return jsonResponse({ replies: [{}] });
  }

  const VALUES_JAN = ["2026-01-15", "100", "50", "Food", "user@example.com", "Family", "Lunch"];

  it("returns moveMode: false when date stays between neighbors (no move needed)", async () => {
    // Sheet: row2=2026-01-01, row3=2026-01-15 (original), row4=2026-02-01
    // New date 2026-01-20 stays between neighbors → in-place update
    const newValues = ["2026-01-20", "100", "50", "Food", "user@example.com", "Family", "Lunch"];
    setupFetchSequence([
      colAResponse(["2026-01-01", "2026-01-15", "2026-02-01"]),
      sheetMetaResponse(),
      headerResponse(headers),
      updateValuesResponse(),
      updateValuesResponse(),
    ]);
    const result = await moveExpenseRow(TOKEN, SHEET_ID, 3, newValues);
    expect(result.moveMode).toBe(false);
    expect(result.record.rowNumber).toBe(3);
    expect(result.record.Date).toBe("2026-01-20");
  });

  it("returns moveMode: false when only non-date fields changed", async () => {
    setupFetchSequence([
      colAResponse(["2026-01-01", "2026-01-15", "2026-02-01"]),
      sheetMetaResponse(),
      headerResponse(headers),
      updateValuesResponse(),
      updateValuesResponse(),
    ]);
    const result = await moveExpenseRow(TOKEN, SHEET_ID, 3, VALUES_JAN);
    expect(result.moveMode).toBe(false);
    expect(result.record.rowNumber).toBe(3);
  });

  it("moves row to earlier position: new row inserted before original (original shifts +1 before delete)", async () => {
    // Sheet: row2=2026-01-01, row3=2026-02-01 (original), row4=2026-03-01
    // New date 2025-12-01 < row2 → insert before all rows at row 2; original shifts to row 4
    const newValues = ["2025-12-01", "100", "50", "Food", "user@example.com", "Family", "Lunch"];
    setupFetchSequence([
      colAResponse(["2026-01-01", "2026-02-01", "2026-03-01"]),  // moveExpenseRow date read
      colAResponse(["2026-01-01", "2026-02-01", "2026-03-01"]),  // addExpenseRow inner date read
      sheetMetaResponse(),                                         // validateSpreadsheet getMetadata
      headerResponse(headers),                                     // validateSpreadsheet header
      sheetMetaResponse(),                                         // addExpenseRow getMetadata for sheetId
      batchUpdateResponse(),                                       // insertDimension (new row at 2)
      updateValuesResponse(),                                      // writeExpenseValues USER_ENTERED
      updateValuesResponse(),                                      // writeExpenseValues RAW
      sheetMetaResponse(),                                         // deleteSheetRowByIndex getMetadata
      batchUpdateResponse(),                                       // deleteDimension
    ]);
    const result = await moveExpenseRow(TOKEN, SHEET_ID, 3, newValues);
    expect(result.moveMode).toBe(true);
    expect(result.record.rowNumber).toBe(2);
    // Original was at row 3; new row inserted at row 2 (before it) → original shifted to row 4 (0-based index 3)
    const deleteBody = JSON.parse(mockFetch.mock.calls[9][1].body);
    expect(deleteBody.requests[0].deleteDimension.range.startIndex).toBe(3);
  });

  it("moves row to later position: new row inserted after original (original stays, no shift)", async () => {
    // Sheet: row2=2026-01-01, row3=2026-01-15 (original), row4=2026-02-01, row5=2026-03-01
    // New date 2026-02-15 > row4 neighbor → insert between row4 and row5; original row3 unchanged
    const newValues = ["2026-02-15", "100", "50", "Food", "user@example.com", "Family", "Lunch"];
    setupFetchSequence([
      colAResponse(["2026-01-01", "2026-01-15", "2026-02-01", "2026-03-01"]),
      colAResponse(["2026-01-01", "2026-01-15", "2026-02-01", "2026-03-01"]),
      sheetMetaResponse(),
      headerResponse(headers),
      sheetMetaResponse(),
      batchUpdateResponse(),   // insertDimension (new row at 5)
      updateValuesResponse(),  // writeExpenseValues USER_ENTERED
      updateValuesResponse(),  // writeExpenseValues RAW
      sheetMetaResponse(),
      batchUpdateResponse(),   // deleteDimension
    ]);
    const result = await moveExpenseRow(TOKEN, SHEET_ID, 3, newValues);
    expect(result.moveMode).toBe(true);
    expect(result.record.rowNumber).toBe(5);
    // Original at row 3; new row inserted at row 5 (after) → original stays at row 3 (0-based index 2)
    const deleteBody = JSON.parse(mockFetch.mock.calls[9][1].body);
    expect(deleteBody.requests[0].deleteDimension.range.startIndex).toBe(2);
  });

  it("falls back to in-place update when sheet has a date order issue", async () => {
    // Out-of-order: 2026-02-01 before 2026-01-01
    setupFetchSequence([
      colAResponse(["2026-02-01", "2026-01-01"]),
      sheetMetaResponse(),
      headerResponse(headers),
      updateValuesResponse(),
      updateValuesResponse(),
    ]);
    const result = await moveExpenseRow(TOKEN, SHEET_ID, 3, ["2025-06-01", "100", "50", "Food", "u@e.com", "Family", ""]);
    expect(result.moveMode).toBe(false);
  });

  it("falls back to in-place update when the row is the only row (no neighbors)", async () => {
    setupFetchSequence([
      colAResponse(["2026-01-15"]),
      sheetMetaResponse(),
      headerResponse(headers),
      updateValuesResponse(),
      updateValuesResponse(),
    ]);
    const result = await moveExpenseRow(TOKEN, SHEET_ID, 2, VALUES_JAN);
    expect(result.moveMode).toBe(false);
    expect(result.record.rowNumber).toBe(2);
  });

  it("falls back to in-place update when date parser is unavailable (no data rows)", async () => {
    setupFetchSequence([
      jsonResponse({ values: [["Date"]] }),  // header only
      sheetMetaResponse(),
      headerResponse(headers),
      updateValuesResponse(),
      updateValuesResponse(),
    ]);
    const result = await moveExpenseRow(TOKEN, SHEET_ID, 2, VALUES_JAN);
    expect(result.moveMode).toBe(false);
  });
});
