import { AppActivityTracker } from "../components/AppActivityTracker";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type JSX } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { ChartLine, RefreshCw, Search as SearchIcon, SearchX, X, FilterX, ChevronDown, ChevronUp } from "lucide-react";
import DatePicker from "react-datepicker";
import { HISTORY_PAGE_SIZE, FILTER_DEBOUNCE_MS } from "../constants/expenses";
import { AutosuggestInput } from "../components/AutosuggestInput";
import { BudgetTrackerPanel } from "../components/BudgetTrackerPanel";
import { EmptyStateCard } from "../components/EmptyStateCard";
import { ExpenseTable } from "../components/ExpenseTable";
import { FormattedAmount } from "../components/FormattedAmount";
import { Layout } from "../components/Layout";
import { LoadingBlock } from "../components/LoadingBlock";
import { StatusBanner } from "../components/StatusBanner";
import { useAuth } from "../contexts/AuthContext";
import { useConfig } from "../contexts/ConfigContext";
import { useDataset } from "../contexts/DatasetContext";
import { filterExpenses, getSearchTextTokens } from "../utils/search";
import { googleSheetsService } from "../services/googleSheets";
import { trackEvent } from "../services/analytics";
import { getDisplayAmountFull, groupByDate } from "../utils/expenseTable";
import { computeDayTotal, computeDualCurrency, DayTotal, parseUsd } from "../utils/currencyTotals";
import { ExpenseRecord, SearchFilters } from "../types/expense";
import { formatLocalDate, isValidIsoDate, getDateShortcutRanges } from "../utils/date";
import { emptySearchFilters as emptyFilters, isAnyFilterActive, isClearingChange } from "../utils/searchFilters";

function countPanelFilters(f: SearchFilters): number {
  let count = 0;
  if (f.categories.length > 0) count++;
  if (f.dateFrom !== "") count++;
  if (f.dateTo !== "") count++;
  if (f.amountFrom !== "") count++;
  if (f.amountTo !== "") count++;
  if (f.spentBy !== "") count++;
  if (f.spentFor !== "") count++;
  count += Object.values(f.customFields).filter((v) => v !== "").length;
  return count;
}

export function HistoryPage(): JSX.Element {
  const { config, isConfigLoading, error: configError } = useConfig();
  const dataset = useDataset();
  const { session } = useAuth();
  const isViewOnly = session?.guestAccessLevel === "view";
  const navigate = useNavigate();
  const location = useLocation();

  const historyState = (location.state as {
    editResult?: { rowNumber: number; saved: boolean };
    returnDate?: string;
    returnTo?: string;
  } | null) ?? null;

  const [highlightedRowNumber] = useState<number | null>(
    historyState?.editResult?.rowNumber ?? null,
  );
  const dateFocusRowNumber = useMemo(() => {
    if (!historyState?.returnDate || !dataset.snapshot) return null;
    return dataset.snapshot.records.find((record) => record.Date === historyState.returnDate)?.rowNumber ?? null;
  }, [dataset.snapshot, historyState?.returnDate]);
  const effectiveHighlightedRowNumber = dateFocusRowNumber ?? highlightedRowNumber;
  const [savedRowNumber, setSavedRowNumber] = useState<number | null>(
    (location.state as { editResult?: { rowNumber: number; saved: boolean } } | null)?.editResult?.saved
      ? ((location.state as { editResult: { rowNumber: number } }).editResult.rowNumber)
      : null,
  );

  const [pageSize, setPageSize] = useState(HISTORY_PAGE_SIZE);
  const [filterOpen, setFilterOpen] = useState(() => {
    const fil = dataset.searchFilters;
    return (
      fil.categories.length > 0 ||
      fil.dateFrom !== "" ||
      fil.dateTo !== "" ||
      fil.amountFrom !== "" ||
      fil.amountTo !== "" ||
      fil.spentBy !== "" ||
      fil.spentFor !== "" ||
      Object.values(fil.customFields).some((v) => v !== "")
    );
  });
  const [appliedFilters, setAppliedFilters] = useState<SearchFilters>(dataset.searchFilters);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [confirmRecord, setConfirmRecord] = useState<ExpenseRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Auto-clear filters left untouched for over an hour: on arrival (before paint) and when the
  // app returns to the foreground. Leaving History or hiding the app restarts the inactivity timer.
  const { clearStaleSearchFilters, markSearchFiltersIdle } = dataset;
  useLayoutEffect(() => {
    const clearIfStale = (): void => {
      if (!clearStaleSearchFilters()) return;
      setAppliedFilters(emptyFilters);
      setFilterOpen(false);
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") markSearchFiltersIdle();
      else clearIfStale();
    };
    clearIfStale();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      markSearchFiltersIdle();
    };
  }, [clearStaleSearchFilters, markSearchFiltersIdle]);

  // Clear saved highlight after 4 seconds
  useEffect(() => {
    if (savedRowNumber === null) return;
    const timer = setTimeout(() => setSavedRowNumber(null), 4000);
    return () => clearTimeout(timer);
  }, [savedRowNumber]);

  // Load dataset when config is ready
  useEffect(() => {
    if (!config && !isConfigLoading && !configError) {
      navigate("/setup", { replace: true });
      return;
    }
    if (config && !dataset.snapshot && dataset.status !== "loading") {
      void dataset.loadDataset().catch(() => undefined);
    }
  }, [config, configError, isConfigLoading, dataset.snapshot, dataset.status, dataset.loadDataset, navigate]);

  // Live filters are applied after a short debounce; clearing a field is applied immediately.
  const applyFilters = useCallback((filters: SearchFilters) => {
    setAppliedFilters(filters);
    if (isAnyFilterActive(filters)) {
      trackEvent("search_performed", { result_count: undefined });
    }
  }, []);

  const isFilterPending = dataset.searchFilters !== appliedFilters;

  useLayoutEffect(() => {
    if (isFilterPending && isClearingChange(appliedFilters, dataset.searchFilters)) {
      applyFilters(dataset.searchFilters);
    }
  }, [isFilterPending, appliedFilters, dataset.searchFilters, applyFilters]);

  useEffect(() => {
    if (!isFilterPending) return;
    const t = setTimeout(() => applyFilters(dataset.searchFilters), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [isFilterPending, dataset.searchFilters, applyFilters]);

  // Reset page size whenever applied filters change
  useEffect(() => {
    setPageSize(HISTORY_PAGE_SIZE);
  }, [appliedFilters]);

  const isFiltered = isAnyFilterActive(appliedFilters);

  const visibleRecords = useMemo(
    () => dataset.snapshot?.records.slice(-pageSize) ?? [],
    [dataset.snapshot?.records, pageSize],
  );

  const datasetIsComplete = dataset.snapshot?.loadPhase === "full";

  const outcome = useMemo(
    () =>
      isFiltered && dataset.snapshot && datasetIsComplete
        ? filterExpenses(dataset.snapshot.records, appliedFilters)
        : null,
    [isFiltered, dataset.snapshot, datasetIsComplete, appliedFilters],
  );
  const highlightTokens = useMemo(() => getSearchTextTokens(appliedFilters.comment), [appliedFilters.comment]);
  const resultsReady = !!outcome && !dataset.isLoadingHistory && !dataset.error;
  const canTrackBudget = resultsReady && outcome.allMatches.length > 0;

  const filteredUsdTotal = useMemo(
    () => outcome?.allMatches.reduce((sum, record) => sum + parseUsd(record), 0) ?? null,
    [outcome],
  );
  const filteredDualCurrency = useMemo(
    () => outcome ? computeDualCurrency(outcome.allMatches) : null,
    [outcome],
  );

  const lastRecord = dataset.snapshot?.records.at(-1) ?? null;
  const totalRecords = dataset.snapshot?.records.length ?? 0;
  // "Empty" is judged on the fully loaded dataset, never on a partial/recent load.
  const isSheetEmpty = datasetIsComplete && !dataset.isLoadingHistory && totalRecords === 0;

  // Per-day totals for the displayed list (all records, or search matches when filtered), and only
  // for date groups whose displayed record count matches the full count for that date
  // (i.e. not truncated by pagination or the search results cap).
  const dayTotals = useMemo((): Map<string, DayTotal> | null => {
    const shown = isFiltered ? outcome?.visibleMatches : visibleRecords;
    const all = isFiltered ? outcome?.allMatches : dataset.snapshot?.records;
    if (!shown || !all) return null;

    const fullCounts = new Map<string, number>();
    for (const r of all) {
      const date = r.Date || "Unknown";
      fullCounts.set(date, (fullCounts.get(date) ?? 0) + 1);
    }

    const totals = new Map<string, DayTotal>();
    for (const group of groupByDate(shown)) {
      if (group.records.length === (fullCounts.get(group.date) ?? 0)) {
        totals.set(group.date, computeDayTotal(group.records));
      }
    }
    return totals;
  }, [isFiltered, outcome, dataset.snapshot?.records, visibleRecords]);

  const canShowEarlier = !isFiltered && (pageSize < totalRecords || dataset.isLoadingHistory);
  const showEarlierLoading = !isFiltered && pageSize >= totalRecords && dataset.isLoadingHistory;

  const panelFilterCount = countPanelFilters(dataset.searchFilters);

  const hiddenColumns = useMemo(() => config?.hiddenColumns ?? [], [config?.hiddenColumns]);
  const isSpentByHidden = hiddenColumns.includes("Spent By");
  const isSpentForHidden = hiddenColumns.includes("Spent For");
  const visibleCustomColumns = useMemo(
    () => (config?.customColumns ?? []).filter((c) => !hiddenColumns.includes(c)),
    [config?.customColumns, hiddenColumns],
  );

  const handleEditRequest = useCallback(
    (record: ExpenseRecord) => {
      navigate(`/edit/${record.rowNumber}`, { state: { record, origin: "/history" } });
    },
    [navigate],
  );

  const handleRepeatRequest = useCallback(
    (record: ExpenseRecord) => {
      navigate("/add", { state: { repeatRecord: record } });
    },
    [navigate],
  );

  const handleAddForDate = useCallback(
    (date: string) => {
      navigate("/add", {
        state: {
          prefillDate: date,
          returnTo: "/history",
          returnDate: date,
        },
      });
    },
    [navigate],
  );

  const handleDeleteConfirm = useCallback(async () => {
    if (!confirmRecord || !dataset.snapshot) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await googleSheetsService.deleteLastExpenseRow(dataset.snapshot.records.length);
      setConfirmRecord(null);
      dataset.removeLastFromDataset();
    } catch (error) {
      setDeleteError((error as Error).message);
    } finally {
      setIsDeleting(false);
    }
  }, [confirmRecord, dataset]);

  const handleDeleteCancel = useCallback(() => {
    setConfirmRecord(null);
    setDeleteError(null);
  }, []);

  const handleClear = useCallback(() => {
    dataset.setSearchFilters(emptyFilters);
    setAppliedFilters(emptyFilters); // bypass debounce
  }, [dataset]);

  const dateShortcuts = useMemo(() => getDateShortcutRanges(), []);

  const handleApplyDateShortcut = useCallback(
    (range: { dateFrom: string; dateTo: string }) => {
      dataset.setSearchFilters({
        ...dataset.searchFilters,
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
      });
    },
    [dataset],
  );

  const handleCategoryToggle = useCallback(
    (category: string) => {
      const cats = dataset.searchFilters.categories;
      const next = cats.includes(category)
        ? cats.filter((c) => c !== category)
        : [...cats, category];
      dataset.setSearchFilters({ ...dataset.searchFilters, categories: next });
    },
    [dataset],
  );

  return (
    <Layout title="History">
      <AppActivityTracker eligible={!isConfigLoading && (!!config || !!configError)} />
      {/* Header bar */}
      <div className="history-header">
        <span className="history-count">
          {dataset.snapshot
            ? isFiltered
              ? `${totalRecords} total`
              : `${totalRecords} total · showing last ${visibleRecords.length}`
            : "Loading…"}
        </span>
        <button
          className="btn btn-secondary btn-inline"
          onClick={() => void dataset.reloadDataset().catch(() => undefined)}
          type="button"
          aria-label="Reload full sheet data"
          title="Reload full sheet data"
        >
          <RefreshCw size={14} aria-hidden className={dataset.status === "loading" ? "icon-spin" : ""} />
        </button>
      </div>

      {/* Background history loading banner */}
      {dataset.isLoadingHistory && (
        <StatusBanner variant="info" message="Complete history is still loading…" />
      )}

      {/* Quick search input — matches words across all fields, plus >/</= amount conditions (placed before Filters section) */}
      <div className="input-label mb-2">Search</div>
      <div className="search-hero-input mb-4">
        {isFilterPending ? (
          <span className="spinner spinner-sm search-icon search-icon--pending" aria-hidden="true" />
        ) : (
          <SearchIcon size={18} className="search-icon" aria-hidden />
        )}
        <span className="sr-only" role="status" aria-live="polite">
          {isFilterPending ? "Updating results…" : ""}
        </span>
        <input
          className="input"
          value={dataset.searchFilters.comment}
          onChange={(e) =>
            dataset.setSearchFilters({ ...dataset.searchFilters, comment: e.target.value })
          }
          placeholder="Search by words, or >100, <50, =25.99…"
          inputMode="text"
          aria-label="Search all fields"
        />
        {dataset.searchFilters.comment !== "" && (
          <button
            className="search-hero-clear"
            type="button"
            aria-label="Clear search"
            onClick={() =>
              dataset.setSearchFilters({ ...dataset.searchFilters, comment: "" })
            }
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* Filter toggle and Clear Filters top row */}
      <div className="filter-toggle-row">
        <button
          className={`filter-toggle${panelFilterCount > 0 ? " filter-toggle--active" : ""}`}
          type="button"
          onClick={() => setFilterOpen((o) => !o)}
          aria-expanded={filterOpen}
        >
          <span>Filter</span>
          {panelFilterCount > 0 && (
            <span className="filter-toggle-badge">{panelFilterCount}</span>
          )}
          {filterOpen ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
        </button>
        <button
          className="btn btn-secondary btn-inline"
          type="button"
          onClick={handleClear}
          aria-label="Clear all filter fields"
          title="Clear all filter fields"
        >
          <FilterX size={14} aria-hidden />
        </button>
      </div>

      {/* Expandable filter panel */}
      {filterOpen && (
        <div className="filter-section">
          {/* Date range header with shortcuts */}
          <div className="date-filter-header mb-2">
            <span className="input-label">Dates</span>
            <div className="date-shortcuts">
              <button
                type="button"
                className="btn-shortcut"
                onClick={() => handleApplyDateShortcut(dateShortcuts.last7d)}
              >
                Last 7d
              </button>
              <button
                type="button"
                className="btn-shortcut"
                onClick={() => handleApplyDateShortcut(dateShortcuts.last30d)}
              >
                Last 30d
              </button>
              <button
                type="button"
                className="btn-shortcut"
                onClick={() => handleApplyDateShortcut(dateShortcuts.lastWeek)}
              >
                Last week
              </button>
              <button
                type="button"
                className="btn-shortcut"
                onClick={() => handleApplyDateShortcut(dateShortcuts.lastMonth)}
              >
                Last month
              </button>
            </div>
          </div>
          <div className="filter-amount-range mb-4">
            {(["dateFrom", "dateTo"] as const).map((field) => {
              const value = dataset.searchFilters[field];
              const selected = isValidIsoDate(value) ? new Date(`${value}T00:00:00`) : null;
              const label = field === "dateFrom" ? "From (YYYY-MM-DD)" : "To (YYYY-MM-DD)";
              return (
                <DatePicker
                  key={field}
                  className="input"
                  selected={selected}
                  onChange={(date: Date | null) =>
                    dataset.setSearchFilters({
                      ...dataset.searchFilters,
                      [field]: date ? formatLocalDate(date) : "",
                    })
                  }
                  dateFormat="yyyy-MM-dd"
                  placeholderText={label}
                  isClearable
                  popperPlacement="bottom-start"
                  showPopperArrow={false}
                  aria-label={`${field === "dateFrom" ? "From" : "To"} date`}
                />
              );
            })}
          </div>

          {/* Category chips */}
          {dataset.snapshot && (
            <>
              <div className="input-label mb-2">Category</div>
              <div className="category-chips mb-4">
                <button
                  type="button"
                  className={`category-chip${dataset.searchFilters.categories.length === 0 ? " active" : ""}`}
                  onClick={() =>
                    dataset.setSearchFilters({ ...dataset.searchFilters, categories: [] })
                  }
                >
                  All
                </button>
                {dataset.distinctValues.Category.map((category) => (
                  <button
                    key={category}
                    type="button"
                    className={`category-chip${dataset.searchFilters.categories.includes(category) ? " active" : ""}`}
                    onClick={() => handleCategoryToggle(category)}
                  >
                    {category}
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Amount range */}
          <div className="input-label mb-2">Amount (USD)</div>
          <div className="filter-amount-range mb-4">
            <input
              className="input"
              type="number"
              placeholder="From"
              value={dataset.searchFilters.amountFrom}
              onChange={(e) =>
                dataset.setSearchFilters({ ...dataset.searchFilters, amountFrom: e.target.value })
              }
              min="0"
              aria-label="Minimum amount"
            />
            <input
              className="input"
              type="number"
              placeholder="To"
              value={dataset.searchFilters.amountTo}
              onChange={(e) =>
                dataset.setSearchFilters({ ...dataset.searchFilters, amountTo: e.target.value })
              }
              min="0"
              aria-label="Maximum amount"
            />
          </div>

          {/* Spent By + Spent For */}
          {(!isSpentByHidden || !isSpentForHidden) ? (
            <div className="two-col-row mb-4">
              {!isSpentByHidden ? (
                <div>
                  <div className="input-label mb-2">Spent By</div>
                  <div className="search-hero-input">
                    <SearchIcon size={18} className="search-icon" aria-hidden />
                    <AutosuggestInput
                      value={dataset.searchFilters.spentBy}
                      onChange={(value) =>
                        dataset.setSearchFilters({ ...dataset.searchFilters, spentBy: value, spentByExact: false })
                      }
                      onSelect={(value) =>
                        dataset.setSearchFilters({ ...dataset.searchFilters, spentBy: value, spentByExact: true })
                      }
                      allSuggestions={dataset.distinctValues.spentBy}
                      minChars={1}
                      clearable
                      showChevron
                      aria-label="Filter by Spent By"
                    />
                  </div>
                </div>
              ) : null}
              {!isSpentForHidden ? (
                <div>
                  <div className="input-label mb-2">Spent For</div>
                  <div className="search-hero-input">
                    <SearchIcon size={18} className="search-icon" aria-hidden />
                    <AutosuggestInput
                      value={dataset.searchFilters.spentFor}
                      onChange={(value) =>
                        dataset.setSearchFilters({ ...dataset.searchFilters, spentFor: value, spentForExact: false })
                      }
                      onSelect={(value) =>
                        dataset.setSearchFilters({ ...dataset.searchFilters, spentFor: value, spentForExact: true })
                      }
                      allSuggestions={dataset.distinctValues.spentFor}
                      minChars={1}
                      clearable
                      showChevron
                      aria-label="Filter by Spent For"
                    />
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Custom column text filters */}
          {visibleCustomColumns.map((col) => (
            <div key={col}>
              <div className="input-label mb-2">{col}</div>
              <div className="search-hero-input mb-4">
                <SearchIcon size={18} className="search-icon" aria-hidden />
                <AutosuggestInput
                  value={dataset.searchFilters.customFields[col] ?? ""}
                  onChange={(value) =>
                    dataset.setSearchFilters({
                      ...dataset.searchFilters,
                      customFields: { ...dataset.searchFilters.customFields, [col]: value },
                      customFieldsExact: { ...dataset.searchFilters.customFieldsExact, [col]: false },
                    })
                  }
                  onSelect={(value) =>
                    dataset.setSearchFilters({
                      ...dataset.searchFilters,
                      customFields: { ...dataset.searchFilters.customFields, [col]: value },
                      customFieldsExact: { ...dataset.searchFilters.customFieldsExact, [col]: true },
                    })
                  }
                  allSuggestions={dataset.distinctValues.customFields[col] ?? []}
                  minChars={1}
                  clearable
                  showChevron
                  placeholder={`Search ${col}…`}
                  aria-label={`Filter by ${col}`}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Error and loading */}
      {dataset.error ? <StatusBanner variant="error" message={dataset.error} /> : null}
      {dataset.status === "loading" ? <LoadingBlock label="Loading expenses…" variant="skeleton" /> : null}

      {/* Results */}
      <div className={`history-results${isFilterPending ? " history-results--pending" : ""}`}>
      {dataset.status === "ready" ? (
        isFiltered ? (
          <>
            <div className={`search-results-count${budgetOpen && canTrackBudget ? " search-results-count--expanded" : ""}`}>
              <span>Results</span>
              {resultsReady && outcome ? (
                <>
                  <span className="search-results-badge">{outcome.allMatches.length}</span>
                  <span className="search-results-end">
                    <span className="search-results-total">
                      <span className="search-results-amount">Total <FormattedAmount prefix="$" value={filteredUsdTotal ?? 0} /></span>
                      {filteredDualCurrency ? (
                        <>
                          <span aria-hidden="true">&middot;</span>
                          <span className="search-results-amount">
                            <FormattedAmount prefix={`${filteredDualCurrency.code} `} value={filteredDualCurrency.amount} />
                          </span>
                        </>
                      ) : null}
                    </span>
                    {canTrackBudget ? (
                      <button
                        type="button"
                        className={`budget-tracker-toggle${budgetOpen ? " budget-tracker-toggle--active" : ""}`}
                        title="Track the budget over timeline"
                        aria-label="Track the budget over timeline"
                        aria-expanded={budgetOpen}
                        onClick={() => setBudgetOpen((open) => !open)}
                      >
                        <ChartLine size={14} aria-hidden />
                        Budget
                      </button>
                    ) : null}
                  </span>
                </>
              ) : dataset.isLoadingHistory ? (
                <span className="search-results-calculating" role="status" aria-live="polite">
                  <span className="spinner spinner-sm" aria-hidden="true" />
                  Calculating…
                </span>
              ) : null}
            </div>
            {budgetOpen && canTrackBudget && outcome && session?.email ? (
              <BudgetTrackerPanel records={outcome.allMatches} dateFrom={appliedFilters.dateFrom} email={session.email} />
            ) : null}
            {outcome ? outcome.allMatches.length === 0 ? (
              <div className="expense-empty">
                <SearchX size={40} className="expense-empty-icon" />
                <p>No expenses match your search</p>
                <p className="text-sm muted mt-4">Try adjusting your filters or search term</p>
              </div>
            ) : (
              <>
                {outcome.truncated ? (
                  <StatusBanner
                    variant="info"
                    message={`Showing most recent 100 of ${outcome.allMatches.length} results. Refine your search to see older entries.`}
                  />
                ) : null}
                <ExpenseTable
                  records={outcome.visibleMatches}
                  emptyMessage="Nothing found."
                  sheetCurrencies={config?.currencies}
                  activeCurrencies={config?.currencies}
                  customColumns={config?.customColumns}
                  onEditRequest={handleEditRequest}
                  onRepeatRequest={handleRepeatRequest}
                  onAddForDate={handleAddForDate}
                  highlightedRowNumber={effectiveHighlightedRowNumber}
                  savedRowNumber={savedRowNumber}
                  isViewOnly={isViewOnly}
                  dayTotals={dayTotals ?? undefined}
                  highlightTokens={highlightTokens}
                />
              </>
            ) : dataset.isLoadingHistory ? (
              <LoadingBlock label="Loading complete history before filtering\u2026" variant="skeleton" />
            ) : (
              <StatusBanner variant="error" message="History failed to load \u2014 filter results may be incomplete. Try reloading." />
            )}
          </>
        ) : isSheetEmpty ? (
          <EmptyStateCard variant="no-data" showGhostChart={false} />
        ) : (
          <>
            <ExpenseTable
              records={visibleRecords}
              sheetCurrencies={config?.currencies}
              activeCurrencies={config?.currencies}
              customColumns={config?.customColumns}
              lastRecordRowNumber={lastRecord?.rowNumber}
              onDeleteRequest={setConfirmRecord}
              onEditRequest={handleEditRequest}
              onRepeatRequest={handleRepeatRequest}
              onAddForDate={handleAddForDate}
              highlightedRowNumber={effectiveHighlightedRowNumber}
              savedRowNumber={savedRowNumber}
              isViewOnly={isViewOnly}
              dayTotals={dayTotals ?? undefined}
            />
            {canShowEarlier ? (
              <button
                className="btn btn-ghost show-earlier-link"
                type="button"
                disabled={showEarlierLoading}
                onClick={() => setPageSize((p) => p + HISTORY_PAGE_SIZE)}
              >
                {showEarlierLoading ? "Loading…" : "Show earlier"}
              </button>
            ) : null}
          </>
        )
      ) : null}
      </div>

      {/* Delete confirmation dialog */}
      {confirmRecord ? (
        <div className="confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
          <div className="confirm-dialog">
            <h3 className="confirm-title" id="confirm-title">Delete expense?</h3>
            <div className="confirm-record-preview">
              <div className="confirm-preview-row">
                <span className="confirm-preview-label">Date</span>
                <span>{confirmRecord.Date}</span>
              </div>
              <div className="confirm-preview-row">
                <span className="confirm-preview-label">Amount</span>
                <span>{getDisplayAmountFull(confirmRecord, config?.currencies ?? [])}</span>
              </div>
              <div className="confirm-preview-row">
                <span className="confirm-preview-label">Category</span>
                <span>{confirmRecord.Category}</span>
              </div>
            </div>
            <p className="confirm-warning">This will permanently remove the row from your spreadsheet.</p>
            {deleteError ? <StatusBanner variant="error" message={deleteError} /> : null}
            <div className="confirm-actions">
              <button
                className="btn btn-secondary btn-inline"
                type="button"
                onClick={handleDeleteCancel}
                disabled={isDeleting}
              >
                Cancel
              </button>
              <button
                className="btn btn-danger btn-inline"
                type="button"
                onClick={() => void handleDeleteConfirm()}
                disabled={isDeleting}
                aria-busy={isDeleting}
              >
                {isDeleting ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </Layout>
  );
}
