import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getServiceAccountAccessToken, SERVICE_ACCOUNT_EMAIL } from "./google-client.js";
import logger from "./logger.js";
import { serializeError } from "./utils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const currencyDictionary = JSON.parse(
  readFileSync(join(__dirname, "config", "currencies.json"), "utf-8"),
);
export const VALID_CURRENCY_CODES = new Set(currencyDictionary.currencies.map((c) => c.code));

const SHEET_NAME = "Expenses";
const DRIVE_ACCESS_MISSING_CODE = "DRIVE_ACCESS_MISSING";
export const DRIVE_ACCESS_MISSING_MESSAGE =
  "Quick Expense doesn't have Google Drive access. Sign in again and tick the Google Drive checkbox.";
const TEMPLATE_SPREADSHEET_ID = "1uE3OmvxHg03aETXg0msInAVniWZfoadwdpxf1gR2ENg";
// Fixed columns that always appear after the currency block, in this exact order.
const POST_CURRENCY_FIXED = ["USD", "Category", "Spent By", "Spent For", "Comment"];
// Default custom columns written to a brand-new empty sheet
const DEFAULT_CUSTOM_COLUMNS = ["Channel", "Theme"];
// Reserved column names (case-insensitive) that cannot be used for custom columns
const RESERVED_COLUMN_NAMES = new Set(["date", "usd", "category", "spent by", "spent for", "comment"]);
const MAX_DATASET_BYTES = 10 * 1024 * 1024;
// NOTE: intentional cross-boundary duplicate of src/constants/expenses.ts MAX_CUSTOM_COLUMNS.
// The server cannot import frontend TypeScript sources. Keep both values in sync.
const MAX_CUSTOM_COLUMNS = 10;
const MAX_OPTIONAL_CURRENCIES = 10;
// Row-count based chunking for large History fetches (see loadExpenses partial path).
const HISTORY_CHUNK_ROWS = 5000;
// Self-imposed safety margin on values:batchGet fan-out/URL length, not a documented Google hard limit.
const MAX_RANGES_PER_BATCH_GET = 20;

function assertValidSpreadsheetId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error("Invalid spreadsheetId");
  }
}

function buildExpenseHeaders(sheetCurrencies, customColumns = []) {
  return ["Date", ...sheetCurrencies, ...POST_CURRENCY_FIXED, ...customColumns];
}

/**
 * Parse the header row into { currencies, customColumns }.
 * currencies = codes between Date and USD.
 * customColumns = names after Comment (case-insensitive anchor).
 * Returns null if the fixed structure (Date ... USD Category SpentBy ... Comment) is not found.
 * Comment is located by search, not fixed offset, so custom columns may appear before or after it.
 */
function parseSheetStructure(headerRow) {
  const normalized = normalizeHeaders(headerRow);
  if (normalized[0]?.toLowerCase() !== "date") return null;

  const usdIdx = normalized.findIndex((h) => h.toLowerCase() === "usd");
  if (usdIdx < 1) return null;

  const categoryIdx = usdIdx + 1;
  const spentByIdx = usdIdx + 2;
  const spentForIdx = usdIdx + 3;

  if (
    normalized[categoryIdx]?.toLowerCase() !== "category" ||
    normalized[spentByIdx]?.toLowerCase() !== "spent by" ||
    normalized[spentForIdx]?.toLowerCase() !== "spent for"
  ) {
    return null;
  }

  // Comment may not be immediately after SpentFor (e.g. custom columns inserted before it)
  const commentIdx = normalized.findIndex(
    (h, i) => i > spentForIdx && h.toLowerCase() === "comment",
  );
  if (commentIdx === -1) return null;

  const currencies = normalized.slice(1, usdIdx);
  // Columns between SpentFor and Comment + columns after Comment are all custom columns
  const customColumns = [
    ...normalized.slice(spentForIdx + 1, commentIdx),
    ...normalized.slice(commentIdx + 1),
  ];
  return { currencies, customColumns };
}

function normalizeHeaders(row = []) {
  const normalized = row.map((value) => String(value ?? "").trim());
  while (normalized.length > 0 && normalized[normalized.length - 1] === "") {
    normalized.pop();
  }
  return normalized;
}

export function isStructuredHeader(name) {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  return lower === "date" || lower === "usd" || VALID_CURRENCY_CODES.has(trimmed.toUpperCase());
}

function parseEffectiveSheetStructure(headerRow, mapping = null) {
  const normalizedHeader = normalizeHeaders(headerRow);
  const effectiveHeader = mapping ? applyMappingToHeader(normalizedHeader, mapping) : normalizedHeader;
  const structure = parseSheetStructure(effectiveHeader);
  return { normalizedHeader, effectiveHeader, structure };
}

/**
 * Returns a human-readable explanation of why a header row failed to parse.
 */
function diagnoseSheetStructure(normalized) {
  if (!normalized || normalized.length === 0) return "The header row is empty.";
  if (normalized[0]?.toLowerCase() !== "date") return `First column must be "Date" but found "${normalized[0]}".`;
  const usdIdx = normalized.findIndex((h) => h.toLowerCase() === "usd");
  if (usdIdx < 1) return "Column \"USD\" was not found in the header row.";
  if (normalized[usdIdx + 1]?.toLowerCase() !== "category")
    return `Expected "Category" after "USD" but found "${normalized[usdIdx + 1] ?? "(missing)"}".`;
  if (normalized[usdIdx + 2]?.toLowerCase() !== "spent by")
    return `Expected "Spent By" after "Category" but found "${normalized[usdIdx + 2] ?? "(missing)"}"`;  
  if (normalized[usdIdx + 3]?.toLowerCase() !== "spent for")
    return `Expected "Spent For" after "Spent By" but found "${normalized[usdIdx + 3] ?? "(missing)"}"`;
  const spentForIdx = usdIdx + 3;
  const hasComment = normalized.some((h, i) => i > spentForIdx && h.toLowerCase() === "comment");
  if (!hasComment) return "Column \"Comment\" was not found after \"Spent For\".";
  return "Unrecognized structure.";
}

/**
 * Validate column name against naming rules.
 * Returns an error message string, or null if valid.
 */
export function validateColumnName(name, existingNames = [], excludeName = null) {
  if (!name || !name.trim()) return "Column name cannot be empty.";
  const trimmed = name.trim();
  if (trimmed.length > 30) return "Column name must be 30 characters or less.";
  if (RESERVED_COLUMN_NAMES.has(trimmed.toLowerCase())) return `"${trimmed}" is a reserved column name.`;
  const lowerNew = trimmed.toLowerCase();
  const duplicate = existingNames.some(
    (n) => n.toLowerCase() === lowerNew && n.toLowerCase() !== excludeName?.toLowerCase(),
  );
  if (duplicate) return `A column named "${trimmed}" already exists.`;
  return null;
}

export function hasExactItemSet(expectedItems = [], actualItems = []) {
  if (expectedItems.length !== actualItems.length) return false;

  const normalize = (value) => value.trim().toLowerCase();
  const expectedSet = new Set(expectedItems.map(normalize));
  const actualSet = new Set(actualItems.map(normalize));

  if (expectedSet.size !== expectedItems.length || actualSet.size !== actualItems.length) {
    return false;
  }

  if (expectedSet.size !== actualSet.size) return false;

  for (const value of expectedSet) {
    if (!actualSet.has(value)) return false;
  }

  return true;
}

function isHeaderRowEmpty(row) {
  return !row || row.every((value) => value.trim() === "");
}

function createHeaders(accessToken, json = false) {
  return {
    Authorization: `Bearer ${accessToken}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

async function parseGoogleError(response) {
  let message = "Unexpected Google API error.";

  try {
    const payload = await response.json();
    if (payload.error?.message) {
      message = payload.error.message;
    }
  } catch {
    // Ignore parse failure.
  }

  // The user left drive.file unticked on the consent screen: their choice, not a server fault, so no alert.
  if (response.status === 403 && /insufficient authentication scopes/i.test(message)) {
    logger.warn("Google request rejected: Drive access not granted", { event: "drive_scope_missing" });
    return Object.assign(new Error(DRIVE_ACCESS_MISSING_MESSAGE), {
      status: 403,
      code: DRIVE_ACCESS_MISSING_CODE,
      logged: true,
    });
  }

  const error = new Error(message);
  error.status = response.status;
  return error;
}

const SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3/files";

/** Builds a Sheets API URL. The id is validated and encoded so it can only ever be a single path segment. */
function sheetsUrl(spreadsheetId, suffix = "") {
  assertValidSpreadsheetId(spreadsheetId);
  return `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}${suffix}`;
}

/** Builds a Drive API URL for a file id, with the same single-path-segment guarantee as sheetsUrl. */
function driveUrl(fileId, suffix = "") {
  assertValidSpreadsheetId(fileId);
  return `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}${suffix}`;
}

async function requestJson(accessToken, url, init) {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw await parseGoogleError(response);
  }

  return response.json();
}

async function requestNoContent(accessToken, url, init) {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw await parseGoogleError(response);
  }

  void accessToken;
}

async function getMetadata(accessToken, spreadsheetId) {
  const fields = encodeURIComponent("sheets.properties(sheetId,title)");
  return requestJson(accessToken, sheetsUrl(spreadsheetId, `?fields=${fields}`), {
    headers: createHeaders(accessToken),
  });
}

async function addSheet(accessToken, spreadsheetId, title) {
  await requestJson(accessToken, sheetsUrl(spreadsheetId, ":batchUpdate"), {
    method: "POST",
    headers: createHeaders(accessToken, true),
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title } } }],
    }),
  });
}

async function getValues(accessToken, spreadsheetId, range) {
  const payload = await requestJson(
    accessToken,
    sheetsUrl(spreadsheetId, `/values/${encodeURIComponent(range)}?majorDimension=ROWS`),
    {
      headers: createHeaders(accessToken),
    },
  );

  return payload.values ?? [];
}

/**
 * Split an inclusive row range into [start, end] chunks of at most chunkSize rows each,
 * preserving order. Returns [] when rowEnd < rowStart.
 */
export function buildRowChunks(rowStart, rowEnd, chunkSize) {
  const chunks = [];
  for (let start = rowStart; start <= rowEnd; start += chunkSize) {
    chunks.push([start, Math.min(start + chunkSize - 1, rowEnd)]);
  }
  return chunks;
}

async function getValuesBatch(accessToken, spreadsheetId, ranges) {
  const params = ranges.map((range) => `ranges=${encodeURIComponent(range)}`).join("&");
  const payload = await requestJson(
    accessToken,
    sheetsUrl(spreadsheetId, `/values:batchGet?${params}&majorDimension=ROWS`),
    {
      headers: createHeaders(accessToken),
    },
  );

  return (payload.valueRanges ?? []).map((valueRange) => valueRange.values ?? []);
}

/**
 * Fetch a (possibly very large) row range, splitting it into HISTORY_CHUNK_ROWS-row chunks
 * grouped into values:batchGet calls of at most MAX_RANGES_PER_BATCH_GET ranges each, fired
 * concurrently. Falls back to a single plain getValues call when the range fits one chunk.
 * Exported for direct testing of the multi-batch merge, independent of loadExpenses'
 * unrelated MAX_DATASET_BYTES payload cap.
 */
export async function getValuesChunked(accessToken, spreadsheetId, sheetName, colStart, colEnd, rowStart, rowEnd) {
  const chunks = buildRowChunks(rowStart, rowEnd, HISTORY_CHUNK_ROWS);
  if (chunks.length <= 1) {
    return getValues(accessToken, spreadsheetId, `${sheetName}!${colStart}${rowStart}:${colEnd}${rowEnd}`);
  }

  const batches = [];
  for (let i = 0; i < chunks.length; i += MAX_RANGES_PER_BATCH_GET) {
    batches.push(chunks.slice(i, i + MAX_RANGES_PER_BATCH_GET));
  }

  const batchResults = await Promise.all(
    batches.map((batchChunks) =>
      getValuesBatch(
        accessToken,
        spreadsheetId,
        batchChunks.map(([start, end]) => `${sheetName}!${colStart}${start}:${colEnd}${end}`),
      ),
    ),
  );

  // Each batch result is an array of per-range row arrays, in request order — flatten to a single row list.
  return batchResults.flatMap((rangeResults) => rangeResults.flat());
}

async function updateValues(accessToken, spreadsheetId, range, values) {
  await requestNoContent(
    accessToken,
    sheetsUrl(spreadsheetId, `/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`),
    {
      method: "PUT",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({
        range,
        majorDimension: "ROWS",
        values,
      }),
    },
  );
}

async function batchUpdateValues(accessToken, spreadsheetId, valueInputOption, data) {
  await requestNoContent(
    accessToken,
    sheetsUrl(spreadsheetId, "/values:batchUpdate"),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({ valueInputOption, data }),
    },
  );
}

export async function writeExpenseValues(accessToken, spreadsheetId, rowNumber, alignedValues, targetHeaders) {
  assertValidSpreadsheetId(spreadsheetId);
  const structuredData = [];
  const freeTextData = [];

  for (let i = 0; i < targetHeaders.length; i++) {
    const cellRange = `${SHEET_NAME}!${columnLetter(i + 1)}${rowNumber}`;
    const entry = { range: cellRange, majorDimension: "ROWS", values: [[alignedValues[i] ?? ""]] };
    if (isStructuredHeader(targetHeaders[i])) {
      structuredData.push(entry);
    } else {
      freeTextData.push(entry);
    }
  }

  if (structuredData.length > 0) {
    await batchUpdateValues(accessToken, spreadsheetId, "USER_ENTERED", structuredData);
  }
  if (freeTextData.length > 0) {
    await batchUpdateValues(accessToken, spreadsheetId, "RAW", freeTextData);
  }
}

/**
 * Map raw sheet rows to expense records using the actual full header array.
 * Column positions are derived from the actual header row so that custom columns
 * inserted before Comment (legacy sheets) are mapped correctly.
 * When a mapping is provided, QE field name lookups are aliased to the user's
 * actual column names so returned records always use QE field names.
 */
function mapRowsToExpenseRecords(rows, sheetCurrencies, customColumns = [], actualHeaderRow = [], mapping = null, rowOffset = 0) {
  const postStart = 1 + sheetCurrencies.length; // assumed index of USD (fallback)

  // Build a lookup: lowercase column name → actual column index
  const headerMap = new Map();
  normalizeHeaders(actualHeaderRow).forEach((h, i) => headerMap.set(h.toLowerCase(), i));

  // Add mapping aliases: QE field name (lowercase) → index of user's actual column
  if (mapping) {
    for (const [qeField, userCol] of Object.entries(mapping)) {
      const idx = headerMap.get(userCol.toLowerCase());
      if (idx !== undefined) {
        headerMap.set(qeField.toLowerCase(), idx);
      }
    }
  }

  const getIdx = (name, fallback) => {
    const idx = headerMap.get(name.toLowerCase());
    return idx !== undefined ? idx : fallback;
  };

  const usdIdx      = getIdx("usd",      postStart);
  const categoryIdx = getIdx("category", postStart + 1);
  const spentByIdx  = getIdx("spent by",  postStart + 2);
  const spentForIdx = getIdx("spent for", postStart + 3);
  const commentIdx  = getIdx("comment",  postStart + 4);

  const paddingTarget = actualHeaderRow.length > 0
    ? actualHeaderRow.length
    : postStart + 5 + customColumns.length;

  return rows.map((row, index) => {
    const padded = [...row];
    while (padded.length < paddingTarget) {
      padded.push("");
    }

    const currencyAmounts = {};
    for (let i = 0; i < sheetCurrencies.length; i++) {
      currencyAmounts[sheetCurrencies[i]] = padded[1 + i] ?? "";
    }

    const customFields = {};
    for (const colName of customColumns) {
      const colIdx = getIdx(colName, null);
      if (colIdx !== null) {
        customFields[colName] = padded[colIdx] ?? "";
      }
    }

    return {
      Date: padded[0] ?? "",
      currencyAmounts,
      USD: padded[usdIdx] ?? "",
      Category: padded[categoryIdx] ?? "",
      "spentBy": padded[spentByIdx] ?? "",
      "spentFor": padded[spentForIdx] ?? "",
      Comment: padded[commentIdx] ?? "",
      customFields,
      rowNumber: index + 2 + rowOffset,
    };
  });
}

function calculateJsonByteSize(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

const MIN_HISTORY_ROWS = 20;

/**
 * Parse a date string from a Google Sheet cell into epoch milliseconds (UTC midnight).
 * Supports: YYYY-MM-DD, MM/DD/YYYY, DD/MM/YYYY, DD.MM.YYYY, MM.DD.YYYY.
 * Returns null when the string cannot be parsed.
 * Requires a pre-built formatParser from buildDateParser(); the parser encodes the
 * detected field order so this function stays O(1) per call.
 */
export function parseDateToMs(dateStr, formatParser) {
  if (!dateStr || typeof dateStr !== "string") return null;
  if (!formatParser) return null;
  return formatParser(dateStr);
}

/**
 * Build a date-format parser by sampling up to 30 non-empty date strings.
 * Returns a function (dateStr) => epoch-ms | null, or null when the format
 * cannot be determined from the samples.
 *
 * Detection rules (applied in order):
 *   1. If any part[0] > 12 across samples → DD/sep/MM/sep/YYYY
 *   2. If any part[1] > 12 across samples → MM/sep/DD/sep/YYYY
 *   3. Default assumption: MM/sep/DD/sep/YYYY
 *
 * YYYY-MM-DD is detected by the 4-digit leading part and handled separately.
 */
export function buildDateParser(dateSamples) {
  // Fast path: ISO format (YYYY-MM-DD)
  const isoSample = dateSamples.find((s) => s && /^\d{4}-\d{2}-\d{2}$/.test(s));
  if (isoSample) {
    return (s) => {
      if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
      const ms = Date.parse(s);
      return Number.isNaN(ms) ? null : ms;
    };
  }

  // Detect separator and field order from non-ISO samples
  let sep = null;
  let dayFirst = null;

  const nonEmpty = dateSamples.filter(Boolean).slice(0, 30);
  for (const sample of nonEmpty) {
    const foundSep = ["/", "."].find((c) => sample.split(c).length === 3);
    if (!foundSep) continue;
    if (sep === null) sep = foundSep;
    else if (foundSep !== sep) continue;

    const parts = sample.split(foundSep);
    if (parts.some((p) => !/^\d+$/.test(p))) continue;
    // Identify year part (4 digits)
    const yIdx = parts.findIndex((p) => p.length === 4);
    if (yIdx !== 2) continue; // year must be last for MM/DD/YYYY or DD/MM/YYYY
    const a = Number.parseInt(parts[0], 10);
    const b = Number.parseInt(parts[1], 10);
    if (a > 12) { dayFirst = true; break; }
    if (b > 12) { dayFirst = false; break; }
  }

  if (sep === null) return null; // unrecognisable format
  const isoDayFirst = dayFirst ?? false; // default: month first

  return (s) => {
    if (!s) return null;
    const parts = s.split(sep);
    if (parts.length !== 3) return null;
    const [p0, p1, p2] = parts;
    if (p2.length !== 4) return null;
    const year = Number.parseInt(p2, 10);
    const month = isoDayFirst ? Number.parseInt(p1, 10) : Number.parseInt(p0, 10);
    const day   = isoDayFirst ? Number.parseInt(p0, 10) : Number.parseInt(p1, 10);
    if (Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(day)) return null;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return Date.UTC(year, month - 1, day);
  };
}

/**
 * Check whether the given date values array is in non-decreasing chronological order.
 * Returns an array of 1-based sheet row numbers (up to 3) of rows whose date is
 * earlier than the preceding non-empty date — i.e. the out-of-order entries.
 * Returns an empty array when the dates are perfectly ordered.
 * Skips unparseable values (they do not trigger a violation).
 * dateValues[i] corresponds to sheet row i + 2 (header is row 1).
 */
function detectDateOrderIssue(dateValues, parser) {
  const violatingRows = [];
  let prevMs = null;
  for (let i = 0; i < dateValues.length; i++) {
    const ms = parseDateToMs(dateValues[i], parser);
    if (ms === null) continue;
    if (prevMs !== null && ms < prevMs) {
      violatingRows.push(i + 2); // i+2: 1-based sheet row (header=1, first data=2)
      if (violatingRows.length >= 3) break;
    }
    prevMs = ms;
  }
  return violatingRows;
}

/**
 * Binary-search the date column of the Expenses sheet to find the first spreadsheet row
 * whose date is >= (today − recentMonths months).
 *
 * Returns { startRow, totalRows, isSplit, dateOrderIssueRows, dateValues }:
 *   startRow            — 1-based spreadsheet row of the first "recent" record (≥ 2).
 *   totalRows           — total data rows (excluding header).
 *   isSplit             — true when a meaningful split was found (enough historical rows to justify it).
 *   dateOrderIssueRows  — 1-based sheet row numbers (up to 3) of out-of-order entries; empty when ordered.
 *   dateValues          — column A data values (index i = spreadsheet row i + 2); pass through to
 *                         loadExpenses() so it doesn't have to re-fetch column A.
 *
 * Falls back to { startRow: 2, totalRows, isSplit: false, dateOrderIssueRows: [] } when:
 *   - All data is within the recent window (no historical rows).
 *   - Fewer than MIN_HISTORY_ROWS historical rows (split overhead not worth it).
 *   - Date format is unrecognizable.
 *   - Any unexpected error.
 */
export async function findExpenseStartRow(accessToken, spreadsheetId, recentMonths) {
  assertValidSpreadsheetId(spreadsheetId);
  const dateRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:A`);
  const totalRows = Math.max(0, dateRows.length - 1); // exclude header

  if (totalRows === 0) return { startRow: 2, totalRows: 0, isSplit: false, dateOrderIssueRows: [], dateValues: [] };

  const dateValues = dateRows.slice(1).map((r) => r[0] ?? "");
  const parser = buildDateParser(dateValues.filter(Boolean).slice(0, 30));
  if (!parser) return { startRow: 2, totalRows, isSplit: false, dateOrderIssueRows: [], dateValues };

  const dateOrderIssueRows = detectDateOrderIssue(dateValues, parser);

  const now = new Date();
  // Subtract recentMonths: JS Date handles month underflow correctly
  const cutoffMs = Date.UTC(
    new Date(now.getFullYear(), now.getMonth() - recentMonths, 1).getFullYear(),
    new Date(now.getFullYear(), now.getMonth() - recentMonths, 1).getMonth(),
    1,
  );

  // Binary search for first index i where date >= cutoffMs
  let lo = 0;
  let hi = dateValues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const ms = parseDateToMs(dateValues[mid], parser);
    if (ms === null || ms < cutoffMs) lo = mid + 1;
    else hi = mid;
  }

  const historicalRows = lo;
  if (historicalRows < MIN_HISTORY_ROWS) return { startRow: 2, totalRows, isSplit: false, dateOrderIssueRows, dateValues };

  // startRow: lo is 0-based index in dateValues; spreadsheet row = lo + 2 (header=1, data starts at 2)
  return { startRow: lo + 2, totalRows, isSplit: true, dateOrderIssueRows, dateValues };
}

/**
 * Fetch QuickExpense template sheet list and named ranges (publicly shared, no OAuth required).
 * Lightweight request — no grid data, just the metadata needed for the copyTo flow.
 */
async function fetchTemplateSheets() {
  const apiKey = process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("GOOGLE_API_KEY is not configured.");
  const fields = encodeURIComponent("sheets.properties(sheetId,title),namedRanges(name,range)");
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${TEMPLATE_SPREADSHEET_ID}?fields=${fields}`,
    { headers: { "X-Goog-Api-Key": apiKey } },
  );
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(`Failed to fetch template: ${body.error?.message ?? response.status}`);
  }
  return response.json();
}

// Wraps a caught error with a distinct, stage-specific friendly message and the
// existing "make a copy manually" fallback, after logging the original cause.
function stageFailure(stage, message, cause) {
  // Copying the template manually can't help without Drive access.
  if (cause.code === DRIVE_ACCESS_MISSING_CODE) return cause;
  const { message: errorMessage, stack } = serializeError(cause);
  logger.error(`createSpreadsheet: ${stage} failed`, { event: "create_spreadsheet_stage_failed", stage, error: errorMessage, stack });
  const error = new Error(message);
  error.templateCopyFailed = true;
  error.templateUrl = `https://docs.google.com/spreadsheets/d/${TEMPLATE_SPREADSHEET_ID}/copy`;
  error.logged = true;
  return error;
}

export async function createSpreadsheet(accessToken, title) {
  // Step 1 [parallel]: SA token + template sheet metadata
  let saToken, templateSheets;
  try {
    [saToken, templateSheets] = await Promise.all([getServiceAccountAccessToken(), fetchTemplateSheets()]);
  } catch (err) {
    throw stageFailure("prepare-template-service", "Couldn't prepare the template service. Please make a copy manually.", err);
  }

  // Step 2: create the blank spreadsheet (user token)
  let created;
  try {
    created = await requestJson(accessToken, "https://sheets.googleapis.com/v4/spreadsheets", {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({ properties: { title } }),
    });
  } catch (err) {
    throw stageFailure("create-spreadsheet", "Couldn't create your spreadsheet file. Please make a copy manually.", err);
  }

  const spreadsheetId = created.spreadsheetId;
  assertValidSpreadsheetId(spreadsheetId);
  const defaultSheetId = created.sheets?.[0]?.properties?.sheetId ?? 0;
  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
  const batchUrl = sheetsUrl(spreadsheetId, ":batchUpdate");

  // Step 3: grant SA editor access to the new spreadsheet so copyTo can write into it
  let permission;
  try {
    permission = await requestJson(accessToken, driveUrl(spreadsheetId, "/permissions"), {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({ role: "writer", type: "user", emailAddress: SERVICE_ACCOUNT_EMAIL }),
    });
  } catch (err) {
    throw stageFailure("grant-sa-permission", "Couldn't grant setup access to your spreadsheet. Please make a copy manually.", err);
  }
  const permissionId = permission.id;

  try {
    // Step 4: copy each template sheet into the new spreadsheet (SA token)
    // copyTo preserves all cell data, formatting, banding, filters, and validation.
    const copyResults = [];
    for (const sheet of templateSheets.sheets) {
      const result = await requestJson(saToken, `https://sheets.googleapis.com/v4/spreadsheets/${TEMPLATE_SPREADSHEET_ID}/sheets/${sheet.properties.sheetId}:copyTo`, {
        method: "POST",
        headers: createHeaders(saToken, true),
        body: JSON.stringify({ destinationSpreadsheetId: spreadsheetId }),
      });
      copyResults.push({ originalSheetId: sheet.properties.sheetId, title: sheet.properties.title, newSheetId: result.sheetId });
    }

    // Step 5: rename "Copy of X" → "X" + delete the default blank sheet (SA token)
    await requestJson(saToken, batchUrl, {
      method: "POST",
      headers: createHeaders(saToken, true),
      body: JSON.stringify({
        requests: [
          ...copyResults.map(({ title: sheetTitle, newSheetId }) => ({
            updateSheetProperties: {
              properties: { sheetId: newSheetId, title: sheetTitle },
              fields: "title",
            },
          })),
          { deleteSheet: { sheetId: defaultSheetId } },
        ],
      }),
    });

    // Step 6: copy spreadsheet-level named ranges (not transferred by copyTo)
    const namedRanges = templateSheets.namedRanges ?? [];
    if (namedRanges.length > 0) {
      const sheetIdMap = new Map(copyResults.map(({ originalSheetId, newSheetId }) => [originalSheetId, newSheetId]));
      await requestJson(saToken, batchUrl, {
        method: "POST",
        headers: createHeaders(saToken, true),
        body: JSON.stringify({
          requests: namedRanges.map((nr) => ({
            addNamedRange: {
              namedRange: {
                name: nr.name,
                range: { ...nr.range, sheetId: sheetIdMap.get(nr.range.sheetId) ?? nr.range.sheetId },
              },
            },
          })),
        }),
      });
    }
  } catch (err) {
    throw stageFailure("copy-template", "Could not copy the template spreadsheet. Please make a copy manually.", err);
  } finally {
    // Step 7: remove SA editor permission (best-effort cleanup)
    await fetch(
      driveUrl(spreadsheetId, `/permissions/${encodeURIComponent(permissionId)}`),
      { method: "DELETE", headers: createHeaders(accessToken) },
    ).catch((revokeErr) => {
      const { message, stack } = serializeError(revokeErr);
      logger.error("createSpreadsheet: revoke-sa-permission failed", { event: "revoke_sa_permission_failed", error: message, stack });
    });
  }

  return { spreadsheetId, spreadsheetUrl };
}


export function parseSpreadsheetUrl(url) {
  const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match?.[1] ?? null;
}

/**
 * Fetch the Drive display name for a spreadsheet file.
 * Requires the file to have been opened or created by this app (drive.file scope).
 * Returns { fileName } or throws on API error.
 */
export async function getSpreadsheetFileMeta(accessToken, spreadsheetId) {
  assertValidSpreadsheetId(spreadsheetId);
  const data = await requestJson(accessToken, driveUrl(spreadsheetId, "?fields=name"), {
    headers: createHeaders(accessToken),
  });
  return { fileName: data.name ?? null };
}

/**
 * Fetch the Drive last-modified timestamp for a spreadsheet file.
 * Returns { modifiedTime: string } (ISO 8601) on success.
 * Returns { modifiedTime: null } when the file is not accessible via drive.file scope
 * (e.g. shared-setup guests, or files not opened via Google Picker).
 * Throws on unexpected API errors.
 */
export async function getSpreadsheetModifiedTime(accessToken, spreadsheetId) {
  assertValidSpreadsheetId(spreadsheetId);
  try {
    const data = await requestJson(accessToken, driveUrl(spreadsheetId, "?fields=modifiedTime"), {
      headers: createHeaders(accessToken),
    });
    return { modifiedTime: data.modifiedTime ?? null };
  } catch (err) {
    if (err.status === 404) return { modifiedTime: null };
    throw err;
  }
}

/**
 * Count data rows in the Expenses sheet (excluding the header row).
 * Returns 0 if the sheet has no rows, no header, or does not exist yet.
 */
export async function getExpenseRowCount(accessToken, spreadsheetId) {
  assertValidSpreadsheetId(spreadsheetId);
  try {
    const rows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:A`);
    return Math.max(0, rows.length - 1);
  } catch {
    return 0;
  }
}

/**
 * Apply a column mapping (QE field → user column name) to a normalized header row.
 * Replaces each user column name with its QE field equivalent where a mapping entry exists.
 * Columns not in the mapping are returned unchanged.
 */
function applyMappingToHeader(normalizedHeader, mapping) {
  const inverseMapping = new Map();
  for (const [qeField, userCol] of Object.entries(mapping)) {
    inverseMapping.set(userCol.toLowerCase(), qeField);
  }
  return normalizedHeader.map((h) => inverseMapping.get(h.toLowerCase()) ?? h);
}

/**
 * Read the column mapping from the Config sheet.
 * Returns:
 * Detect the Config sheet and determine the configuration mode.
 * Returns one of:
 *   { mode: "default",          predefinedCategories: [] }              — no Config sheet found
 *   { mode: "config-no-mapping", predefinedCategories: string[] }       — Config sheet with no column_mapping
 *   { mode: "config-driven",    predefinedCategories: string[], mapping: {...} } — valid mapping present
 *   { mode: "config-invalid",   predefinedCategories: string[], reason: "..." } — column_mapping is malformed
 * schema_version rows are silently ignored (backward compatibility).
 * Never throws — callers receive a safe fallback result on any error.
 */
export async function detectConfigSheet(accessToken, spreadsheetId) {
  assertValidSpreadsheetId(spreadsheetId);
  try {
    const metadata = await getMetadata(accessToken, spreadsheetId);
    const configSheet = metadata.sheets?.find((s) => s.properties?.title === "Config");
    if (!configSheet) return { mode: "default", predefinedCategories: [], metadata };

    const rows = await getValues(accessToken, spreadsheetId, "Config!A:B");

    // Parse categories_list block: the key row marks the start; its column B is a human label (skipped).
    // Subsequent rows with empty column A and non-empty column B are category values.
    // The block ends at the next row with a non-empty column A.
    const predefinedCategories = [];
    const catStartIdx = rows.findIndex((r) => r[0] === "categories_list");
    if (catStartIdx !== -1) {
      for (let i = catStartIdx + 1; i < rows.length; i++) {
        if (rows[i][0]) break;
        const val = rows[i][1]?.trim();
        if (val) predefinedCategories.push(val);
      }
    }

    // Parse column_mapping — absence is not an error.
    const mappingRow = rows.find((r) => r[0] === "column_mapping");
    if (!mappingRow || !mappingRow[1]) {
      return { mode: "config-no-mapping", predefinedCategories, metadata };
    }

    try {
      const parsed = JSON.parse(mappingRow[1]);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { mode: "config-invalid", reason: "column_mapping is not a valid JSON object.", predefinedCategories, metadata };
      }
      return { mode: "config-driven", mapping: parsed, predefinedCategories, metadata };
    } catch {
      return { mode: "config-invalid", reason: "column_mapping contains invalid JSON.", predefinedCategories, metadata };
    }
  } catch {
    return { mode: "default", predefinedCategories: [], metadata: null };
  }
}

/**
 * Write the column mapping to the Config sheet.
 * Creates the Config sheet if it does not exist (the one and only place it is created).
 * If the sheet already exists, updates the column_mapping row in place or appends it
 * after the last data row — preserving any existing categories_list block.
 */
export async function writeConfigSheetMapping(accessToken, spreadsheetId, mapping) {
  assertValidSpreadsheetId(spreadsheetId);
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const configSheet = metadata.sheets?.find((s) => s.properties?.title === "Config");
  if (!configSheet) {
    await addSheet(accessToken, spreadsheetId, "Config");
    await updateValues(accessToken, spreadsheetId, "Config!A1:B1", [
      ["column_mapping", JSON.stringify(mapping)],
    ]);
    return;
  }

  const rows = await getValues(accessToken, spreadsheetId, "Config!A:B");
  const mappingRowIdx = rows.findIndex((r) => r[0] === "column_mapping");
  const rowNumber = mappingRowIdx !== -1 ? mappingRowIdx + 1 : rows.length + 1;
  await updateValues(accessToken, spreadsheetId, `Config!A${rowNumber}:B${rowNumber}`, [
    ["column_mapping", JSON.stringify(mapping)],
  ]);
}

/**
 * Read the first row of the Expenses sheet and return column names as a string[].
 * Returns an empty array if the sheet or header row does not exist.
 * Never throws — callers receive an empty array on any error.
 */
export async function readExpensesSheetHeader(accessToken, spreadsheetId) {
  assertValidSpreadsheetId(spreadsheetId);
  try {
    const rows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!1:1`);
    return rows[0] ?? [];
  } catch {
    return [];
  }
}

export async function validateSpreadsheet(accessToken, spreadsheetId, mapping = null, cachedMetadata = null) {
  assertValidSpreadsheetId(spreadsheetId);
  const report = { tabAction: "found", headersAction: "valid", sheetCurrencies: [], customColumns: [], headerRow: [] };

  const metadata = cachedMetadata ?? await getMetadata(accessToken, spreadsheetId);
  const hasExpenseSheet = metadata.sheets?.some(
    (sheet) => sheet.properties?.title === SHEET_NAME,
  );

  if (!hasExpenseSheet) {
    await addSheet(accessToken, spreadsheetId, SHEET_NAME);
    report.tabAction = "created";
  }

  const headerRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!1:1`);
  const headerRow = headerRows[0];

  if (isHeaderRowEmpty(headerRow)) {
    if (mapping) {
      // With a mapping in place the Expenses tab must already have column headers.
      const error = new Error(
        `The "${SHEET_NAME}" tab header row is empty. Cannot apply column mapping to a sheet without headers.`,
      );
      error.headerDetails = {
        expected: ["Date", "(currencies...)", "USD", "Category", "Spent By", "Spent For", "Comment", "(custom columns...)"],
        actual: [],
        detectedColumns: [],
      };
      throw error;
    }
    // New empty sheet: write default headers
    const headers = buildExpenseHeaders([], DEFAULT_CUSTOM_COLUMNS);
    const endCol = columnLetter(headers.length);
    await updateValues(accessToken, spreadsheetId, `${SHEET_NAME}!A1:${endCol}1`, [headers]);
    report.headersAction = "created";
    report.sheetCurrencies = [];
    report.customColumns = [...DEFAULT_CUSTOM_COLUMNS];
    report.headerRow = headers;
    return report;
  }

  const normalizedHeader = normalizeHeaders(headerRow);
  // When a mapping is provided, translate user column names to QE field names before parsing.
  const effectiveHeader = mapping ? applyMappingToHeader(normalizedHeader, mapping) : normalizedHeader;

  // Try to parse dynamic header structure
  const structure = parseSheetStructure(effectiveHeader);
  if (structure === null) {
    const error = new Error(
      `The "${SHEET_NAME}" sheet header must start with "Date", have currency columns, then "USD, Category, Spent By, Spent For, Comment", followed by any custom columns.`,
    );
    error.headerDetails = {
      expected: ["Date", "(currencies...)", "USD", "Category", "Spent By", "Spent For", "Comment", "(custom columns...)"],
      actual: normalizedHeader,
      detectedColumns: normalizedHeader,
    };
    throw error;
  }

  report.sheetCurrencies = structure.currencies;
  report.customColumns = structure.customColumns;
  report.headerRow = headerRow;
  return report;
}

const STRUCTURE_CACHE_TTL_MS = 60_000;
const structureCache = new Map();

/**
 * Cached { mode, mapping, report } for a spreadsheet, refreshed via detectConfigSheet +
 * validateSpreadsheet on cache miss/expiry. Consulted only by read routes — mutation routes
 * always revalidate directly and must call invalidateSheetStructureCache after a structural change.
 */
export async function getCachedStructureReport(accessToken, spreadsheetId) {
  const cached = structureCache.get(spreadsheetId);
  if (cached && Date.now() - cached.timestamp < STRUCTURE_CACHE_TTL_MS) {
    return { mode: cached.mode, mapping: cached.mapping, report: cached.report };
  }

  const configResult = await detectConfigSheet(accessToken, spreadsheetId);
  const mapping = configResult.mode === "config-driven" ? configResult.mapping : null;
  const report = await validateSpreadsheet(accessToken, spreadsheetId, mapping, configResult.metadata);

  structureCache.set(spreadsheetId, { mode: configResult.mode, mapping, report, timestamp: Date.now() });
  return { mode: configResult.mode, mapping, report };
}

export function invalidateSheetStructureCache(spreadsheetId) {
  structureCache.delete(spreadsheetId);
}

/**
 * Insert a single optional currency column immediately before USD.
 * Validates: max 10 currencies, no duplicates.
 * Returns the updated structure { currencies, customColumns }.
 */
export async function insertCurrencyColumnInSheet(accessToken, spreadsheetId, currencyCode) {
  assertValidSpreadsheetId(spreadsheetId);
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find(
    (sheet) => sheet.properties?.title === SHEET_NAME,
  );

  if (!expenseSheet) throw new Error("Expenses sheet not found.");

  const sheetId = expenseSheet.properties.sheetId;
  const headerRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!1:1`);
  const headerRow = headerRows[0];

  if (isHeaderRowEmpty(headerRow)) {
    const headers = buildExpenseHeaders([currencyCode], DEFAULT_CUSTOM_COLUMNS);
    const endCol = columnLetter(headers.length);
    await updateValues(accessToken, spreadsheetId, `${SHEET_NAME}!A1:${endCol}1`, [headers]);
    return { currencies: [currencyCode], customColumns: [...DEFAULT_CUSTOM_COLUMNS] };
  }

  const structure = parseSheetStructure(headerRow);
  if (structure === null) {
    const actual = normalizeHeaders(headerRow);
    const reason = diagnoseSheetStructure(actual);
    throw new Error(`Cannot add currency: sheet header structure is unrecognized. ${reason}`);
  }

  if (structure.currencies.length >= MAX_OPTIONAL_CURRENCIES) {
    throw new Error(`Cannot add more than ${MAX_OPTIONAL_CURRENCIES} optional currency columns.`);
  }

  const duplicate = structure.currencies.some(
    (c) => c.toLowerCase() === currencyCode.toLowerCase(),
  );
  if (duplicate) {
    throw new Error(`Currency "${currencyCode}" already exists in the sheet.`);
  }

  // Insert column before USD (which is at index 1 + existing currencies count)
  const usdColumnIndex = 1 + structure.currencies.length;

  const allRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:A`);
  if (allRows.length > 1) {
    // Sheet has data rows — insert a new dimension
    await requestJson(
      accessToken,
      sheetsUrl(spreadsheetId, ":batchUpdate"),
      {
        method: "POST",
        headers: createHeaders(accessToken, true),
        body: JSON.stringify({
          requests: [{
            insertDimension: {
              range: { sheetId, dimension: "COLUMNS", startIndex: usdColumnIndex, endIndex: usdColumnIndex + 1 },
              inheritFromBefore: false,
            },
          }],
        }),
      },
    );
  }

  // Write full header row with new currency
  const newCurrencies = [...structure.currencies, currencyCode];
  const newHeaders = buildExpenseHeaders(newCurrencies, structure.customColumns);
  const endCol = columnLetter(newHeaders.length);
  await updateValues(accessToken, spreadsheetId, `${SHEET_NAME}!A1:${endCol}1`, [newHeaders]);

  return { currencies: newCurrencies, customColumns: structure.customColumns };
}

/** Insert a new custom column at the end of the sheet header. Returns the column index (1-based). */
export async function insertCustomColumnInSheet(accessToken, spreadsheetId, columnName) {
  assertValidSpreadsheetId(spreadsheetId);
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  if (!expenseSheet) throw new Error("Expenses sheet not found.");

  const headerRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!1:1`);
  const headerRow = normalizeHeaders(headerRows[0] ?? []);
  const newColIndex = headerRow.length; // 0-based index for insertion

  const allRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:A`);
  if (allRows.length > 1) {
    // Sheet has data — insert a new dimension
    const sheetId = expenseSheet.properties.sheetId;
    await requestJson(
      accessToken,
      sheetsUrl(spreadsheetId, ":batchUpdate"),
      {
        method: "POST",
        headers: createHeaders(accessToken, true),
        body: JSON.stringify({
          requests: [{
            insertDimension: {
              range: { sheetId, dimension: "COLUMNS", startIndex: newColIndex, endIndex: newColIndex + 1 },
              inheritFromBefore: false,
            },
          }],
        }),
      },
    );
  }

  const newColLetter = columnLetter(newColIndex + 1);
  await updateValues(accessToken, spreadsheetId, `${SHEET_NAME}!${newColLetter}1`, [[columnName]]);
  return newColIndex + 1; // 1-based
}

/** Rename a column header cell by 1-based column index. */
export async function renameColumnInSheet(accessToken, spreadsheetId, colIndex1Based, newName) {
  assertValidSpreadsheetId(spreadsheetId);
  const colLetter = columnLetter(colIndex1Based);
  await updateValues(accessToken, spreadsheetId, `${SHEET_NAME}!${colLetter}1`, [[newName]]);
}

/**
 * Reorder custom columns in the sheet to match the given ordered list of names.
 * Reads the current header, finds current positions, issues moveDimension requests.
 */
export async function reorderCustomColumnsInSheet(accessToken, spreadsheetId, orderedNames, mapping = null) {
  assertValidSpreadsheetId(spreadsheetId);
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  if (!expenseSheet) throw new Error("Expenses sheet not found.");
  const sheetId = expenseSheet.properties.sheetId;

  const headerRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!1:1`);
  const { normalizedHeader, effectiveHeader, structure } = parseEffectiveSheetStructure(
    headerRows[0] ?? [],
    mapping,
  );

  if (!structure) {
    const reason = diagnoseSheetStructure(effectiveHeader);
    throw new Error(
      `Cannot reorder custom columns: ${reason} Expected header pattern: Date | [currencies] | USD | Category | Spent By | Spent For | Comment | [custom columns].`,
    );
  }

  const customNameSet = new Set(structure.customColumns.map((name) => name.toLowerCase()));
  const customPositions = effectiveHeader
    .map((name, index) => ({ name, index }))
    .filter(({ name }) => customNameSet.has(name.toLowerCase()))
    .map(({ index }) => index);

  if (customPositions.length !== orderedNames.length) {
    throw new Error("Cannot reorder custom columns: custom column count in header does not match the requested order.");
  }

  // Build moves using selection-sort logic to avoid index shifting issues.
  // Each iteration: find where desired[i] currently is, move it to the next custom slot.
  const workingRaw = [...normalizedHeader];
  const workingEffective = [...effectiveHeader];
  const requests = [];

  for (let i = 0; i < orderedNames.length; i++) {
    const targetIdx = customPositions[i];
    const currentIdx = workingEffective.findIndex(
      (h) => h.toLowerCase() === orderedNames[i].toLowerCase(),
    );
    if (currentIdx === -1) {
      throw new Error(
        `Cannot reorder custom columns: column "${orderedNames[i]}" was not found in the sheet header after applying mapping.`,
      );
    }
    if (currentIdx === targetIdx) continue;

    // The Sheets API destinationIndex is relative to the grid *before* the source column is
    // removed. Moving right (currentIdx < targetIdx): after removal indices shift left by 1,
    // so add 1 to land at the intended position. Moving left: no adjustment needed.
    const destinationIndex = currentIdx < targetIdx ? targetIdx + 1 : targetIdx;

    requests.push({
      moveDimension: {
        source: { sheetId, dimension: "COLUMNS", startIndex: currentIdx, endIndex: currentIdx + 1 },
        destinationIndex,
      },
    });

    // Update working arrays to reflect each move.
    const [movedRaw] = workingRaw.splice(currentIdx, 1);
    workingRaw.splice(targetIdx, 0, movedRaw);
    const [movedEffective] = workingEffective.splice(currentIdx, 1);
    workingEffective.splice(targetIdx, 0, movedEffective);
  }

  if (requests.length === 0) return;

  await requestJson(
    accessToken,
    sheetsUrl(spreadsheetId, ":batchUpdate"),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({ requests }),
    },
  );
}

/**
 * Reorder optional currency columns in the sheet to match the given ordered list of codes.
 * Currency columns live between Date (index 0) and USD.
 */
export async function reorderCurrencyColumnsInSheet(accessToken, spreadsheetId, orderedCodes, mapping = null) {
  assertValidSpreadsheetId(spreadsheetId);
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  if (!expenseSheet) throw new Error("Expenses sheet not found.");
  const sheetId = expenseSheet.properties.sheetId;

  const headerRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!1:1`);
  const { effectiveHeader, structure } = parseEffectiveSheetStructure(headerRows[0] ?? [], mapping);

  if (!structure) {
    const reason = diagnoseSheetStructure(effectiveHeader);
    throw new Error(
      `Cannot reorder currency columns: ${reason} Expected header pattern: Date | [currencies] | USD | Category | Spent By | Spent For | Comment | [custom columns].`,
    );
  }

  const currencyNameSet = new Set(structure.currencies.map((code) => code.toLowerCase()));
  const currencyPositions = effectiveHeader
    .map((name, index) => ({ name, index }))
    .filter(({ name }) => currencyNameSet.has(name.toLowerCase()))
    .map(({ index }) => index);

  if (currencyPositions.length !== orderedCodes.length) {
    throw new Error("Cannot reorder currency columns: currency column count in header does not match the requested order.");
  }

  const working = [...effectiveHeader];
  const requests = [];

  for (let i = 0; i < orderedCodes.length; i++) {
    const targetIdx = currencyPositions[i];
    const currentIdx = working.findIndex(
      (h) => h.toLowerCase() === orderedCodes[i].toLowerCase(),
    );
    if (currentIdx === -1) {
      throw new Error(
        `Cannot reorder currency columns: column "${orderedCodes[i]}" was not found in the sheet header after applying mapping.`,
      );
    }
    if (currentIdx === targetIdx) continue;

    const destinationIndex = currentIdx < targetIdx ? targetIdx + 1 : targetIdx;

    requests.push({
      moveDimension: {
        source: { sheetId, dimension: "COLUMNS", startIndex: currentIdx, endIndex: currentIdx + 1 },
        destinationIndex,
      },
    });

    const [moved] = working.splice(currentIdx, 1);
    working.splice(targetIdx, 0, moved);
  }

  if (requests.length === 0) return;

  await requestJson(
    accessToken,
    sheetsUrl(spreadsheetId, ":batchUpdate"),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({ requests }),
    },
  );
}

/**
 * Check if a column (1-based index) has any data below the header row.
 * Returns true if all cells below row 1 are empty.
 */
export async function isCustomColumnEmpty(accessToken, spreadsheetId, colIndex1Based) {
  assertValidSpreadsheetId(spreadsheetId);
  const colLetter = columnLetter(colIndex1Based);
  const range = `${SHEET_NAME}!${colLetter}2:${colLetter}`;
  const rows = await getValues(accessToken, spreadsheetId, range);
  return rows.length === 0 || rows.every((row) => !row[0]?.trim());
}

/** Hard-delete a column (1-based index) from the sheet. */
export async function deleteColumnFromSheet(accessToken, spreadsheetId, colIndex1Based) {
  assertValidSpreadsheetId(spreadsheetId);
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  if (!expenseSheet) throw new Error("Expenses sheet not found.");
  const sheetId = expenseSheet.properties.sheetId;
  const idx0 = colIndex1Based - 1;
  await requestJson(
    accessToken,
    sheetsUrl(spreadsheetId, ":batchUpdate"),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({
        requests: [{
          deleteDimension: {
            range: { sheetId, dimension: "COLUMNS", startIndex: idx0, endIndex: idx0 + 1 },
          },
        }],
      }),
    },
  );
}

/**
 * Delete the last data row from the Expenses sheet.
 * Performs a conflict check: if the sheet's actual data row count does not match
 * expectedDataRowCount, throws an error with code "CONFLICT" instead of deleting.
 */
export async function deleteLastExpenseRow(accessToken, spreadsheetId, expectedDataRowCount) {
  assertValidSpreadsheetId(spreadsheetId);
  // Conflict check: count actual data rows (column A minus header)
  const colA = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:A`);
  const actualDataRowCount = Math.max(0, colA.length - 1);

  if (actualDataRowCount !== expectedDataRowCount) {
    const err = new Error("The sheet was updated since last load. Please reload before deleting.");
    err.code = "CONFLICT";
    throw err;
  }

  if (actualDataRowCount === 0) {
    throw new Error("No expense rows to delete.");
  }

  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  if (!expenseSheet) throw new Error("Expenses sheet not found.");
  const sheetId = expenseSheet.properties.sheetId;

  // Last data row: 0-based index = actualDataRowCount (header is index 0)
  const rowIdx0 = actualDataRowCount;
  await requestNoContent(
    accessToken,
    sheetsUrl(spreadsheetId, ":batchUpdate"),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({
        requests: [{
          deleteDimension: {
            range: { sheetId, dimension: "ROWS", startIndex: rowIdx0, endIndex: rowIdx0 + 1 },
          },
        }],
      }),
    },
  );
}

/** Find the 1-based column index of a named column in the sheet header (case-insensitive). */
export async function findColumnIndex(accessToken, spreadsheetId, columnName, mapping = null) {
  assertValidSpreadsheetId(spreadsheetId);
  const headerRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!1:1`);
  const { effectiveHeader } = parseEffectiveSheetStructure(headerRows[0] ?? [], mapping);
  const idx = effectiveHeader.findIndex((h) => h.toLowerCase() === columnName.toLowerCase());
  return idx === -1 ? null : idx + 1;
}

/** Convert 1-based column count to A1 letter (1→A, 26→Z, 27→AA, etc.) */
function columnLetter(n) {
  let result = "";
  let num = n;
  while (num > 0) {
    num--;
    result = String.fromCharCode(65 + (num % 26)) + result;
    num = Math.floor(num / 26);
  }
  return result;
}

export async function loadExpenses(accessToken, spreadsheetId, mapping = null, options = {}) {
  assertValidSpreadsheetId(spreadsheetId);
  const { startRow = null, endRow = null, precomputedReport = null, dateValues = null } = options;
  const report = precomputedReport ?? await validateSpreadsheet(accessToken, spreadsheetId, mapping);
  const { sheetCurrencies, customColumns } = report;
  const headers = buildExpenseHeaders(sheetCurrencies, customColumns);
  const endCol = columnLetter(headers.length);

  let rows;
  let actualHeaderRow;
  let rowOffset;

  if (dateValues) {
    // Caller already fetched column A (e.g. findExpenseStartRow) — fetch B: onward and
    // splice the cached dates back in, instead of re-reading column A from the sheet.
    const fetchFromRow = startRow ?? 2;
    const rangeEnd = endRow !== null ? `${endCol}${endRow}` : endCol;
    const dataRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!B${fetchFromRow}:${rangeEnd}`);
    rowOffset = fetchFromRow - 2;
    rows = dataRows.map((row, i) => [dateValues[rowOffset + i] ?? "", ...row]);
    actualHeaderRow = report.headerRow;
  } else if (startRow === null) {
    // Default path (full load, backward-compatible): fetch from A1 including header row
    rows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:${endCol}`);
    actualHeaderRow = rows[0];
    rows = rows.slice(1);
    rowOffset = 0;
  } else {
    // Partial path: fetch only [startRow..endRow] — data rows only, no header.
    // Chunked via getValuesChunked when bounded (History); unbounded fetches fall back to a single call.
    if (endRow !== null) {
      rows = await getValuesChunked(accessToken, spreadsheetId, SHEET_NAME, "A", endCol, startRow, endRow);
    } else {
      rows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A${startRow}:${endCol}`);
    }
    actualHeaderRow = report.headerRow;
    rowOffset = startRow - 2;
  }

  const records = mapRowsToExpenseRecords(rows, sheetCurrencies, customColumns, actualHeaderRow, mapping, rowOffset);
  const payloadBytes = calculateJsonByteSize(records);

  if (payloadBytes > MAX_DATASET_BYTES) {
    throw new Error("Spreadsheet data is too large for History. The JSON payload exceeds 10 MB.");
  }

  return {
    records,
    payloadBytes,
    sheetCurrencies,
    customColumns,
  };
}

export async function appendExpenseRow(accessToken, spreadsheetId, values, mapping = null) {
  assertValidSpreadsheetId(spreadsheetId);
  const report = await validateSpreadsheet(accessToken, spreadsheetId, mapping);
  const canonicalHeaders = buildExpenseHeaders(report.sheetCurrencies, report.customColumns);

  // Align outgoing row values to the actual sheet header order.
  // Some legacy sheets can have custom columns before Comment.
  const targetHeaders = resolveTargetHeaders(report, canonicalHeaders);

  const { alignedValues, endCol } = alignValuesToHeaders(canonicalHeaders, targetHeaders, values, mapping);

  // Blank free-text slots — formula injection cannot reach USER_ENTERED.
  const safeValues = alignedValues.map((v, i) =>
    isStructuredHeader(targetHeaders[i]) ? v : ""
  );

  const appendResult = await requestJson(
    accessToken,
    sheetsUrl(
      spreadsheetId,
      `/values/${encodeURIComponent(`${SHEET_NAME}!A:${endCol}`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    ),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({
        majorDimension: "ROWS",
        values: [safeValues],
      }),
    },
  );

  const updatedRange = appendResult?.updates?.updatedRange ?? "";
  const rowNumber = Number.parseInt(/([0-9]+)$/.exec(updatedRange)?.[1] ?? "0", 10);

  // Write actual free-text values with RAW (structured fields also re-affirmed idempotently).
  if (rowNumber > 0) {
    await writeExpenseValues(accessToken, spreadsheetId, rowNumber, alignedValues, targetHeaders);
  }

  const record = buildRecordFromCanonicalValues(values, rowNumber, report.sheetCurrencies, report.customColumns);

  return { record, sheetCurrencies: report.sheetCurrencies, customColumns: report.customColumns };
}

/**
 * Align an array of canonical-order expense values to the actual sheet header order,
 * applying column mapping when provided.
 * Returns { alignedValues, endCol }.
 */
/**
 * Resolve the actual sheet header order to align values against, reusing the header row
 * already captured by validateSpreadsheet instead of re-fetching it from the API.
 */
function resolveTargetHeaders(report, canonicalHeaders) {
  const actualHeaders = normalizeHeaders(report.headerRow);
  return actualHeaders.length > 0 ? actualHeaders : canonicalHeaders;
}

function alignValuesToHeaders(canonicalHeaders, targetHeaders, values, mapping) {
  const valueByCanonicalHeader = new Map();
  for (let index = 0; index < canonicalHeaders.length; index += 1) {
    valueByCanonicalHeader.set(canonicalHeaders[index].toLowerCase(), values[index] ?? "");
  }
  if (mapping) {
    for (const [qeField, userCol] of Object.entries(mapping)) {
      if (!targetHeaders.some((h) => h.toLowerCase() === userCol.toLowerCase())) {
        throw new Error(`Column '${userCol}' (mapped from '${qeField}') not found in sheet.`);
      }
      const val = valueByCanonicalHeader.get(qeField.toLowerCase());
      if (val !== undefined) {
        valueByCanonicalHeader.set(userCol.toLowerCase(), val);
      }
    }
  }
  const alignedValues = targetHeaders.map((header) => valueByCanonicalHeader.get(header.toLowerCase()) ?? "");
  const endCol = columnLetter(targetHeaders.length);
  return { alignedValues, endCol };
}

/**
 * Add a new expense row using append or insert mode depending on the submitted date.
 *
 * - If the sheet has no data, the date parser is unavailable, the sheet dates are
 *   out of order, or the submitted date is >= the last row's date → append (current behaviour).
 * - Otherwise the submitted date is in the past relative to at least one existing row:
 *   scan backward to find the last row whose date <= submitted date, then insert a
 *   new sheet row immediately after it using batchUpdate insertDimension.
 *
 * Returns { record, insertMode, sheetCurrencies, customColumns }.
 */
export async function addExpenseRow(accessToken, spreadsheetId, values, mapping = null) {
  assertValidSpreadsheetId(spreadsheetId);
  // Read date column to decide append vs insert.
  const dateRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:A`);
  const dateValues = dateRows.slice(1).map((r) => r[0] ?? "");
  const parser = buildDateParser(dateValues.filter(Boolean).slice(0, 30));

  const dateOrderIssueRows = parser ? detectDateOrderIssue(dateValues, parser) : [];
  const submittedMs = parser ? parseDateToMs(values[0], parser) : null;
  const lastMs = (parser && dateValues.length > 0)
    ? parseDateToMs(dateValues[dateValues.length - 1], parser)
    : null;

  const useInsert =
    dateOrderIssueRows.length === 0 &&
    submittedMs !== null &&
    lastMs !== null &&
    dateValues.length > 0 &&
    submittedMs < lastMs;

  if (!useInsert) {
    const result = await appendExpenseRow(accessToken, spreadsheetId, values, mapping);
    return { ...result, insertMode: false };
  }

  // ── Insert mode ────────────────────────────────────────────────────────────
  const report = await validateSpreadsheet(accessToken, spreadsheetId, mapping);
  const canonicalHeaders = buildExpenseHeaders(report.sheetCurrencies, report.customColumns);

  const targetHeaders = resolveTargetHeaders(report, canonicalHeaders);

  const { alignedValues } = alignValuesToHeaders(canonicalHeaders, targetHeaders, values, mapping);

  // Find the last 0-based index in dateValues where date <= submittedMs.
  let insertAfterDataIndex = -1; // -1 means insert before all data rows (right after header)
  for (let i = dateValues.length - 1; i >= 0; i--) {
    const ms = parseDateToMs(dateValues[i], parser);
    if (ms !== null && ms <= submittedMs) {
      insertAfterDataIndex = i;
      break;
    }
  }

  // Sheet row numbers: header = 1, first data row = 2.
  // insertAfterDataIndex is 0-based in dateValues (data rows only).
  // The new row should be inserted after sheet row (insertAfterDataIndex + 2) when index >= 0,
  // or after sheet row 1 (the header) when index === -1.
  const insertAfterSheetRow = insertAfterDataIndex + 2; // e.g. index -1 → after row 1; index 0 → after row 2
  const newRowNumber = insertAfterSheetRow + 1; // the row number of the newly inserted row

  // Obtain sheet (tab) ID for batchUpdate.
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  if (!expenseSheet) throw new Error("Expenses sheet not found.");
  const sheetId = expenseSheet.properties.sheetId;

  // Insert a blank row: 0-based startIndex = insertAfterSheetRow (rows after that shift down by 1).
  await requestNoContent(
    accessToken,
    sheetsUrl(spreadsheetId, ":batchUpdate"),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({
        requests: [{
          insertDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: insertAfterSheetRow,
              endIndex: insertAfterSheetRow + 1,
            },
            inheritFromBefore: true,
          },
        }],
      }),
    },
  );

  // Write the expense data into the newly inserted blank row.
  await writeExpenseValues(accessToken, spreadsheetId, newRowNumber, alignedValues, targetHeaders);

  const record = buildRecordFromCanonicalValues(values, newRowNumber, report.sheetCurrencies, report.customColumns);
  return { record, insertMode: true, sheetCurrencies: report.sheetCurrencies, customColumns: report.customColumns };
}

export async function updateExpenseRow(accessToken, spreadsheetId, rowNumber, values, mapping = null) {
  assertValidSpreadsheetId(spreadsheetId);
  const report = await validateSpreadsheet(accessToken, spreadsheetId, mapping);
  const canonicalHeaders = buildExpenseHeaders(report.sheetCurrencies, report.customColumns);

  const targetHeaders = resolveTargetHeaders(report, canonicalHeaders);

  const { alignedValues } = alignValuesToHeaders(canonicalHeaders, targetHeaders, values, mapping);

  await writeExpenseValues(accessToken, spreadsheetId, rowNumber, alignedValues, targetHeaders);

  const record = buildRecordFromCanonicalValues(values, rowNumber, report.sheetCurrencies, report.customColumns);
  return { record, sheetCurrencies: report.sheetCurrencies, customColumns: report.customColumns };
}

/** Delete one sheet row by its 0-based row index (header = index 0). */
async function deleteSheetRowByIndex(accessToken, spreadsheetId, rowIdx0) {
  const metadata = await getMetadata(accessToken, spreadsheetId);
  const expenseSheet = metadata.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  if (!expenseSheet) throw new Error("Expenses sheet not found.");
  const sheetId = expenseSheet.properties.sheetId;
  await requestNoContent(
    accessToken,
    sheetsUrl(spreadsheetId, ":batchUpdate"),
    {
      method: "POST",
      headers: createHeaders(accessToken, true),
      body: JSON.stringify({
        requests: [{
          deleteDimension: {
            range: { sheetId, dimension: "ROWS", startIndex: rowIdx0, endIndex: rowIdx0 + 1 },
          },
        }],
      }),
    },
  );
}

/**
 * Save an edited expense, repositioning the sheet row when the date change breaks
 * chronological order relative to the row's immediate neighbors.
 *
 * - Falls back to in-place update when: the date parser is unavailable, the sheet has a
 *   date-order issue, or the new date keeps the row between its neighbors.
 * - Move path (insert-before-delete): calls addExpenseRow (reuses all existing
 *   insert/append decision logic), then deletes the original row.
 *   If the new row was inserted before the original, the original's row number is
 *   adjusted by +1 before deletion.
 *
 * Returns { record, moveMode }.
 */
export async function moveExpenseRow(accessToken, spreadsheetId, originalRowNumber, values, mapping = null) {
  assertValidSpreadsheetId(spreadsheetId);
  const dateRows = await getValues(accessToken, spreadsheetId, `${SHEET_NAME}!A:A`);
  const dateValues = dateRows.slice(1).map((r) => r[0] ?? "");
  const parser = buildDateParser(dateValues.filter(Boolean).slice(0, 30));

  if (!parser || detectDateOrderIssue(dateValues, parser).length > 0) {
    const { record } = await updateExpenseRow(accessToken, spreadsheetId, originalRowNumber, values, mapping);
    return { record, moveMode: false };
  }

  const rowIndex = originalRowNumber - 2; // 0-based into dateValues
  const submittedMs = parseDateToMs(values[0], parser);
  const prevMs = rowIndex > 0 ? parseDateToMs(dateValues[rowIndex - 1], parser) : null;
  const nextMs = rowIndex < dateValues.length - 1 ? parseDateToMs(dateValues[rowIndex + 1], parser) : null;

  const needsMove =
    submittedMs !== null &&
    ((prevMs !== null && submittedMs < prevMs) || (nextMs !== null && submittedMs > nextMs));

  if (!needsMove) {
    const { record } = await updateExpenseRow(accessToken, spreadsheetId, originalRowNumber, values, mapping);
    return { record, moveMode: false };
  }

  // ── Move path: insert first (safe), then delete original ───────────────────
  const result = await addExpenseRow(accessToken, spreadsheetId, values, mapping);

  // If the new row landed before (or at) the original position, the original shifted by +1.
  const adjustedOriginalRow =
    result.record.rowNumber <= originalRowNumber ? originalRowNumber + 1 : originalRowNumber;

  await deleteSheetRowByIndex(accessToken, spreadsheetId, adjustedOriginalRow - 1);

  return { record: result.record, moveMode: true };
}

/**
 * Build an ExpenseRecord from canonical-order values (the order produced by buildExpenseHeaders).
 * Used to construct the return payload for write operations without a second sheet read.
 */
function buildRecordFromCanonicalValues(values, rowNumber, sheetCurrencies, customColumns) {
  const currencyAmounts = {};
  for (let i = 0; i < sheetCurrencies.length; i++) {
    currencyAmounts[sheetCurrencies[i]] = values[1 + i] ?? "";
  }
  const fixedStart = 1 + sheetCurrencies.length;
  const customFields = {};
  for (let i = 0; i < customColumns.length; i++) {
    customFields[customColumns[i]] = values[fixedStart + 5 + i] ?? "";
  }
  return {
    Date: values[0] ?? "",
    currencyAmounts,
    USD: values[fixedStart] ?? "",
    Category: values[fixedStart + 1] ?? "",
    spentBy: values[fixedStart + 2] ?? "",
    spentFor: values[fixedStart + 3] ?? "",
    Comment: values[fixedStart + 4] ?? "",
    customFields,
    rowNumber,
  };
}

export { SHEET_NAME, DEFAULT_CUSTOM_COLUMNS, MAX_CUSTOM_COLUMNS, MAX_OPTIONAL_CURRENCIES };
