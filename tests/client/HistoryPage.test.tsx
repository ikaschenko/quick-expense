import { useState } from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { HistoryPage } from "../../app-web/pages/HistoryPage";
import { FILTER_DEBOUNCE_MS } from "../../app-web/constants/expenses";
import { useDataset } from "../../app-web/contexts/DatasetContext";
import { trackEvent } from "../../app-web/services/analytics";
import { ExpenseRecord } from "../../app-web/types/expense";

const { mockUseAuth, mockNavigate, mockUseConfig } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockUseAuth: vi.fn(() => ({
    session: { guestAccessLevel: null as 'view' | 'edit' | null, email: "test@example.com", givenName: "Test", picture: null },
    error: null,
    status: "signed_in",
    signIn: vi.fn(),
    signOut: vi.fn(),
    refreshSession: vi.fn(),
    touchSession: vi.fn(),
    clearError: vi.fn(),
  })),
  mockUseConfig: vi.fn(() => ({
    config: {
      email: "test@example.com",
      spreadsheetId: "abc123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      sheetName: "Expenses",
      currencies: [],
      customColumns: [] as string[],
      configMode: "default",
      predefinedCategories: [],
      hiddenColumns: [] as string[],
      isGuest: false,
      accessLevel: "edit",
      ownerEmail: null,
    },
    isConfigLoading: false,
    error: null,
    clearError: vi.fn(),
  })),
}));

vi.mock("../../app-web/contexts/AuthContext", () => ({
  useAuth: mockUseAuth,
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock("../../app-web/contexts/ConfigContext", () => ({
  useConfig: mockUseConfig,
}));

vi.mock("../../app-web/contexts/DatasetContext", () => ({
  useDataset: vi.fn(),
}));

vi.mock("../../app-web/services/analytics", () => ({
  trackEvent: vi.fn(),
}));

vi.mock("../../app-web/services/googleSheets", () => ({
  googleSheetsService: {
    deleteLastExpenseRow: vi.fn(),
  },
}));

function makeRecord(rowNumber: number, date: string, usd: string): ExpenseRecord {
  return {
    Date: date,
    USD: usd,
    Category: "Misc",
    spentBy: "test",
    spentFor: "test",
    Comment: "",
    currencyAmounts: {},
    customFields: {},
    rowNumber,
  };
}

const emptyFilters = { comment: "", categories: [] as string[], amountFrom: "", amountTo: "", spentBy: "", spentByExact: false, spentFor: "", spentForExact: false, customFields: {}, customFieldsExact: {} };

function mockDataset(overrides: Partial<ReturnType<typeof useDataset>>) {
  vi.mocked(useDataset).mockReturnValue({
    status: "ready",
    snapshot: null,
    error: null,
    isLoadingHistory: false,
    searchFilters: { ...emptyFilters, dateFrom: "", dateTo: "" },
    setSearchFilters: vi.fn(),
    markSearchFiltersIdle: vi.fn(),
    clearStaleSearchFilters: vi.fn().mockReturnValue(false),
    loadDataset: vi.fn().mockResolvedValue(undefined),
    reloadDataset: vi.fn().mockResolvedValue(undefined),
    invalidateDataset: vi.fn(),
    appendToDataset: vi.fn(),
    updateInDataset: vi.fn(),
    removeLastFromDataset: vi.fn(),
    clearError: vi.fn(),
    distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
    ...overrides,
  });
}

function renderHistory() {
  return render(
    <MemoryRouter initialEntries={["/history"]}>
      <HistoryPage />
    </MemoryRouter>,
  );
}

function findDateGroupBadge(container: HTMLElement, dateText: string): Element | null {
  const groups = Array.from(container.querySelectorAll(".expense-date-group"));
  const group = groups.find((g) => g.querySelector(".expense-date-header")?.textContent?.startsWith(dateText));
  return group?.querySelector(".expense-date-badge") ?? null;
}

describe("HistoryPage — filtered total", () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it("retains History as the page title", () => {
    mockDataset({});
    const { container } = renderHistory();
    expect(container.querySelector(".topbar-title")?.textContent).toBe("History");
  });

  it("shows the result count and USD total across all matching records", () => {
    const records = [makeRecord(1, "2026-06-09", "10.25"), makeRecord(2, "2026-06-10", "$1,200.50")];
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, dateFrom: "2026-01-01", dateTo: "" },
    });

    renderHistory();

    expect(screen.getByText("2", { selector: ".search-results-badge" })).toBeTruthy();
    expect(document.querySelector(".search-results-total")?.textContent).toBe("Total $1,210.75");
  });

  it("totals all matches when only the most recent 100 results are rendered", () => {
    const records = Array.from({ length: 101 }, (_, index) => makeRecord(index + 1, "2026-06-09", "1"));
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    expect(document.querySelector(".search-results-total")?.textContent).toBe("Total $101.00");
    expect(screen.getByText(/showing most recent 100 of 101 results/i)).toBeTruthy();
  });

  it("shows a zero total and the empty state when no records match", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, categories: ["Travel"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    expect(screen.getByText("0", { selector: ".search-results-badge" })).toBeTruthy();
    expect(document.querySelector(".search-results-total")?.textContent).toBe("Total $0.00");
    expect(screen.getByText(/no expenses match your search/i)).toBeTruthy();
  });

  it("uses existing USD parsing rules and never renders NaN", () => {
    const records = [
      makeRecord(1, "2026-06-09", "$1,200.50"),
      makeRecord(2, "2026-06-09", "-50.25"),
      makeRecord(3, "2026-06-09", ""),
      makeRecord(4, "2026-06-09", "invalid"),
    ];
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    expect(document.querySelector(".search-results-total")?.textContent).toBe("Total $1,150.25");
    expect(document.body.textContent).not.toContain("NaN");
  });

  it("shows only the USD aggregate when matches contain different local currencies", () => {
    const plnRecord = { ...makeRecord(1, "2026-06-09", "10"), currencyAmounts: { PLN: "40" } };
    const eurRecord = { ...makeRecord(2, "2026-06-09", "20"), currencyAmounts: { EUR: "18" } };
    mockDataset({
      snapshot: { records: [plnRecord, eurRecord], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    const summary = document.querySelector(".search-results-count");
    expect(summary?.textContent).toContain("Total $30.00");
    expect(summary?.textContent).not.toMatch(/PLN|EUR/);
  });

  it.each([
    ["40", "-16", "PLN 24.00"],
    ["40", "-40", "PLN 0.00"],
  ])("shows the same-currency total including refunds %s and %s", (expense, refund, expected) => {
    const records = [
      { ...makeRecord(1, "2026-06-09", "10"), currencyAmounts: { PLN: expense } },
      { ...makeRecord(2, "2026-06-09", "-4"), currencyAmounts: { PLN: refund } },
    ];
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    const summary = document.querySelector(".search-results-total");
    expect(summary?.textContent).toContain("Total $6.00");
    expect(summary?.textContent).toContain(expected);
    expect(screen.getByRole("button", { name: "Track the budget over timeline" })).toBeTruthy();
  });

  it.each([
    [{ PLN: "4" }, "PLN 404.00"],
    [{}, null],
    [{ PLN: "0" }, null],
    [{ EUR: "4" }, null],
  ])("checks all 101 matches including the hidden oldest row %j", (oldestCurrency, expected) => {
    const records = Array.from({ length: 101 }, (_, index) => ({
      ...makeRecord(index + 1, "2026-06-09", "1"),
      currencyAmounts: index === 0 ? oldestCurrency : { PLN: "4" },
    }));
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    const summary = document.querySelector(".search-results-total");
    expect(summary?.textContent).toContain("Total $101.00");
    if (expected) expect(summary?.textContent).toContain(expected);
    else expect(summary?.textContent).not.toMatch(/PLN|EUR/);
    expect(screen.getByText(/showing most recent 100 of 101 results/i)).toBeTruthy();
  });

  it("recalculates the optional total after filtering out a different currency", async () => {
    const records: ExpenseRecord[] = [
      { ...makeRecord(1, "2026-06-09", "10"), Category: "Groceries", currencyAmounts: { PLN: "40" } },
      { ...makeRecord(2, "2026-06-09", "20"), currencyAmounts: { EUR: "18" } },
    ];
    const snapshot = { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" as const };
    mockDataset({ snapshot, searchFilters: { ...emptyFilters, dateFrom: "2026-01-01", dateTo: "" } });
    const { rerender } = renderHistory();
    expect(document.querySelector(".search-results-total")?.textContent).toBe("Total $30.00");

    mockDataset({ snapshot, searchFilters: { ...emptyFilters, categories: ["Groceries"], dateFrom: "", dateTo: "" } });
    rerender(<MemoryRouter initialEntries={["/history"]}><HistoryPage /></MemoryRouter>);

    await waitFor(() => {
      const summary = document.querySelector(".search-results-total");
      expect(summary?.textContent).toContain("Total $10.00");
      expect(summary?.textContent).toContain("PLN 40.00");
    }, { timeout: FILTER_DEBOUNCE_MS + 1000 });
  });

  it("shows an accessible calculating state without a partial count or total", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "recent" },
      isLoadingHistory: true,
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    expect(screen.getByText("Calculating…").closest('[role="status"]')).not.toBeNull();
    expect(document.querySelector(".search-results-badge")).toBeNull();
    expect(document.querySelector(".search-results-total")).toBeNull();
  });

  it("shows the incomplete-history error without a calculating state or total", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "recent" },
      isLoadingHistory: false,
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    expect(screen.getByText(/history failed to load/i)).toBeTruthy();
    expect(screen.queryByText("Calculating…")).toBeNull();
    expect(document.querySelector(".search-results-total")).toBeNull();
  });

  it("does not show a filtered total in the unfiltered history view", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
    });

    const { container } = renderHistory();

    expect(container.querySelector(".search-results-total")).toBeNull();
    expect(findDateGroupBadge(container, "2026-06-09")).not.toBeNull();
  });
});

describe("HistoryPage — per-day totals", () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it.each([
    ["categories", { ...emptyFilters, categories: ["Misc"] }, "$45.00"],
    ["comment", { ...emptyFilters, comment: "coffee" }, "$45.00"],
    ["amountFrom", { ...emptyFilters, amountFrom: "10" }, "$5,045.00"], // excludes only the $5 record
    ["amountTo", { ...emptyFilters, amountTo: "100" }, "$50.00"], // excludes only the $5000 record
    ["customFields", { ...emptyFilters, customFields: { SpentFor: "trip" } }, "$45.00"],
  ])("shows per-day totals of matching records only when the %s filter is active", (_label, searchFilters, expectedTotal) => {
    const matching = {
      ...makeRecord(1, "2026-06-09", "45"),
      Comment: "coffee",
      Category: "Misc",
      customFields: { SpentFor: "trip" },
    };
    const other = { ...makeRecord(2, "2026-06-09", "5000"), Category: "Other", Comment: "rent", customFields: {} };
    const small = { ...makeRecord(3, "2026-06-09", "5"), Category: "Other", Comment: "rent", customFields: {} };
    mockDataset({
      snapshot: { records: [other, small, matching], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...searchFilters, dateFrom: "", dateTo: "" },
    });
    const { container } = renderHistory();
    expect(findDateGroupBadge(container, "2026-06-09")?.textContent).toBe(expectedTotal);
  });

  it("shows the non-USD day total alongside USD when the day includes a refund", () => {
    const records = [
      { ...makeRecord(1, "2026-06-09", "10"), currencyAmounts: { PLN: "40" } },
      { ...makeRecord(2, "2026-06-09", "-4"), currencyAmounts: { PLN: "-16" } },
    ];
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, dateFrom: "", dateTo: "" },
    });
    const { container } = renderHistory();
    const badges = Array.from(container.querySelectorAll(".expense-date-badge")).map((b) => b.textContent);
    expect(badges).toEqual(["PLN 24.00", "$6.00"]);
  });

  it("shows no per-day totals when the filter has no matches", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "45")], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, comment: "nomatch", dateFrom: "", dateTo: "" },
    });
    const { container } = renderHistory();
    expect(container.querySelector(".expense-date-badge")).toBeNull();
  });

  it("suppresses the total for a day cut by the search results cap", () => {
    const records: ExpenseRecord[] = [
      makeRecord(1, "2026-01-01", "10"), // cut by the cap
      makeRecord(2, "2026-01-01", "10"), // included, day only partially shown
    ];
    for (let i = 3; i <= 101; i++) {
      records.push(makeRecord(i, "2026-06-09", "1"));
    }
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
    });
    const { container } = renderHistory();
    expect(findDateGroupBadge(container, "2026-01-01")).toBeNull();
    expect(findDateGroupBadge(container, "2026-06-09")).not.toBeNull();
  });

  it("suppresses the total for a boundary day truncated by pagination, then shows it once 'Show earlier' loads the remainder", async () => {
    const user = userEvent.setup();
    const records: ExpenseRecord[] = [
      makeRecord(1, "2026-01-01", "1"), // filler, excluded from initial page
      makeRecord(2, "2026-06-01", "10"), // boundary day — 1st of 2 records, excluded from initial page
      makeRecord(3, "2026-06-01", "20"), // boundary day — 2nd of 2 records, included
    ];
    // Pad with filler records on unique dates so the total dataset has 52 records — the visible
    // window (last 50) then cuts off the first two records (the filler and the boundary day's first record).
    for (let i = 4; i <= 52; i++) {
      const month = 3 + Math.floor((i - 4) / 28);
      const day = ((i - 4) % 28) + 1;
      records.push(makeRecord(i, `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, "1"));
    }
    mockDataset({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
    });

    const { container } = renderHistory();
    // Boundary day "2026-06-01" only has 1 of its 2 records visible — total should be suppressed.
    expect(findDateGroupBadge(container, "2026-06-01")).toBeNull();

    const showEarlierBtn = screen.getByRole("button", { name: /show earlier/i });
    await user.click(showEarlierBtn);

    // All 52 records are now visible — the boundary day's total should appear.
    expect(findDateGroupBadge(container, "2026-06-01")).not.toBeNull();
  });
});

describe("HistoryPage — search keyword highlight", () => {
  const distinctValues = { Category: [], spentBy: [], spentFor: [], customFields: {} };
  const records = [{ ...makeRecord(1, "2026-06-09", "10"), Category: "Groceries", Comment: "Weekly shopping" }];

  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it("highlights the searched word in the results", () => {
    mockDataset({
      snapshot: { records, distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, comment: "shop", dateFrom: "", dateTo: "" },
    });
    const { container } = renderHistory();
    expect(Array.from(container.querySelectorAll("mark.search-highlight")).map((m) => m.textContent)).toEqual(["shop"]);
  });

  it("does not highlight amount conditions or panel-only filters", () => {
    mockDataset({
      snapshot: { records, distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...emptyFilters, comment: ">5", categories: ["Groceries"], spentBy: "test", dateFrom: "", dateTo: "" },
    });
    const { container } = renderHistory();
    expect(container.querySelector("mark")).toBeNull();
  });

  it("does not highlight anything on the unfiltered list", () => {
    mockDataset({
      snapshot: { records, distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
    });
    const { container } = renderHistory();
    expect(container.querySelector("mark")).toBeNull();
  });
});

describe("HistoryPage — Add for this date", () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    mockNavigate.mockReset();
  });

  it("shows the quick-add button and sends the selected date back into Add mode", async () => {
    const user = userEvent.setup();
    const record = makeRecord(1, "2026-06-09", "25");
    mockDataset({
      snapshot: {
        records: [record],
        distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
        loadedAt: 0,
        payloadBytes: 0,
        loadPhase: "full",
      },
    });

    renderHistory();

    const addButton = screen.getByRole("button", { name: /add the expense for this date/i });
    await user.click(addButton);

    expect(mockNavigate).toHaveBeenCalledWith("/add", {
      state: {
        prefillDate: "2026-06-09",
        returnTo: "/history",
        returnDate: "2026-06-09",
      },
    });
  });
});

describe("HistoryPage — Repeat button", () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    mockNavigate.mockReset();
    mockUseAuth.mockReset();
    mockUseAuth.mockReturnValue({
      session: { guestAccessLevel: null, email: "test@example.com", givenName: "Test", picture: null },
      error: null,
      status: "signed_in",
      signIn: vi.fn(),
      signOut: vi.fn(),
      refreshSession: vi.fn(),
      touchSession: vi.fn(),
      clearError: vi.fn(),
    });
  });

  afterEach(() => {
    mockNavigate.mockReset();
    mockUseAuth.mockReset();
    mockUseAuth.mockReturnValue({
      session: { guestAccessLevel: null, email: "test@example.com", givenName: "Test", picture: null },
      error: null,
      status: "signed_in",
      signIn: vi.fn(),
      signOut: vi.fn(),
      refreshSession: vi.fn(),
      touchSession: vi.fn(),
      clearError: vi.fn(),
    });
  });

  it("shows Repeat button in expanded card for edit-access users", async () => {
    const user = userEvent.setup();
    mockDataset({
      snapshot: {
        records: [makeRecord(1, "2026-07-01", "25")],
        distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
        loadedAt: 0,
        payloadBytes: 0,
        loadPhase: "full",
      },
    });
    renderHistory();
    const card = document.querySelector(".expense-card--interactive")!;
    await user.click(card);
    expect(screen.getByRole("button", { name: /repeat this expense/i })).toBeTruthy();
  });

  it("navigates to /add with the source record in state when Repeat is clicked", async () => {
    const user = userEvent.setup();
    const record = makeRecord(1, "2026-07-01", "25");
    mockDataset({
      snapshot: {
        records: [record],
        distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
        loadedAt: 0,
        payloadBytes: 0,
        loadPhase: "full",
      },
    });
    renderHistory();
    const card = document.querySelector(".expense-card--interactive")!;
    await user.click(card);
    const repeatBtn = screen.getByRole("button", { name: /repeat this expense/i });
    await user.click(repeatBtn);
    expect(mockNavigate).toHaveBeenCalledWith("/add", { state: { repeatRecord: record } });
  });

  it("hides Repeat button for view-only users", async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      session: { guestAccessLevel: "view", email: "guest@example.com", givenName: "Guest", picture: null },
      error: null,
      status: "signed_in",
      signIn: vi.fn(),
      signOut: vi.fn(),
      refreshSession: vi.fn(),
      touchSession: vi.fn(),
      clearError: vi.fn(),
    });
    mockDataset({
      snapshot: {
        records: [makeRecord(1, "2026-07-01", "25")],
        distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
        loadedAt: 0,
        payloadBytes: 0,
        loadPhase: "full",
      },
    });
    renderHistory();
    // For view-only users, onRepeatRequest is not passed so card may not be interactive via actions.
    // Verify the Repeat button is absent.
    expect(screen.queryByRole("button", { name: /repeat this expense/i })).toBeNull();
  });
});

describe("HistoryPage — UI Enhancements", () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it("renders the quick search input before the Filter toggle button", () => {
    mockDataset({});
    const { container } = renderHistory();

    const searchInput = screen.getByRole("textbox", { name: /search all fields/i });
    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });

    expect(searchInput).toBeTruthy();
    expect(filterToggleBtn).toBeTruthy();

    // Verify DOM order: search input precedes the filter toggle button
    expect(searchInput.compareDocumentPosition(filterToggleBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("has empty placeholders for Spent By and Spent For fields", async () => {
    const user = userEvent.setup();
    mockDataset({});
    renderHistory();

    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });
    await user.click(filterToggleBtn);

    const spentByInput = screen.getByRole("combobox", { name: /filter by spent by/i });
    const spentForInput = screen.getByRole("combobox", { name: /filter by spent for/i });

    expect(spentByInput.getAttribute("placeholder")).toBeNull();
    expect(spentForInput.getAttribute("placeholder")).toBeNull();
  });

  it("has date format hints in date field placeholders", async () => {
    const user = userEvent.setup();
    mockDataset({});
    renderHistory();

    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });
    await user.click(filterToggleBtn);

    const fromInput = screen.getByRole("textbox", { name: /from date/i });
    const toInput = screen.getByRole("textbox", { name: /to date/i });

    expect(fromInput.getAttribute("placeholder")).toBe("From (YYYY-MM-DD)");
    expect(toInput.getAttribute("placeholder")).toBe("To (YYYY-MM-DD)");
  });

  it("applies date range shortcuts when clicked", async () => {
    const user = userEvent.setup();
    const mockSetSearchFilters = vi.fn();
    mockDataset({
      setSearchFilters: mockSetSearchFilters,
    });
    renderHistory();

    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });
    await user.click(filterToggleBtn);

    const last7dBtn = screen.getByRole("button", { name: /last 7d/i });
    await user.click(last7dBtn);

    expect(mockSetSearchFilters).toHaveBeenCalledWith(
      expect.objectContaining({
        dateFrom: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        dateTo: "",
      }),
    );
  });

  it("renders a single icon-only Clear Filters button with tooltip, unaffected by panel expansion", async () => {
    const user = userEvent.setup();
    mockDataset({});
    renderHistory();

    const topClearBtn = screen.getByRole("button", { name: /clear all filter fields/i });
    expect(topClearBtn.textContent?.trim()).toBe("");
    expect(topClearBtn.getAttribute("title")).toBe("Clear all filter fields");

    // Expand filter section -> no additional Clear Filters button should appear
    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });
    await user.click(filterToggleBtn);

    expect(screen.getAllByRole("button", { name: /clear all filter fields/i })).toHaveLength(1);
  });

  it("picking a Spent By suggestion applies an exact-match filter", async () => {
    const user = userEvent.setup();
    const mockSetSearchFilters = vi.fn();
    mockDataset({
      snapshot: {
        records: [],
        distinctValues: { Category: [], spentBy: ["Ivan", "Maria"], spentFor: [], customFields: {} },
        loadedAt: 0,
        payloadBytes: 0,
        loadPhase: "full",
      },
      distinctValues: { Category: [], spentBy: ["Ivan", "Maria"], spentFor: [], customFields: {} },
      setSearchFilters: mockSetSearchFilters,
    });
    renderHistory();

    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });
    await user.click(filterToggleBtn);

    // Chevron forces the full, unfiltered suggestion list open regardless of typed value.
    const chevronBtns = screen.getAllByRole("button", { name: /show suggestions/i });
    await user.click(chevronBtns[0]);
    await user.click(screen.getByRole("option", { name: "Ivan" }));

    expect(mockSetSearchFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ spentBy: "Ivan", spentByExact: true }),
    );
  });

  it("typing free text in Spent By keeps substring (non-exact) matching", async () => {
    const mockSetSearchFilters = vi.fn();
    mockDataset({
      snapshot: {
        records: [],
        distinctValues: { Category: [], spentBy: ["Ivan", "Maria"], spentFor: [], customFields: {} },
        loadedAt: 0,
        payloadBytes: 0,
        loadPhase: "full",
      },
      distinctValues: { Category: [], spentBy: ["Ivan", "Maria"], spentFor: [], customFields: {} },
      setSearchFilters: mockSetSearchFilters,
    });
    renderHistory();

    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });
    fireEvent.click(filterToggleBtn);

    const spentByInput = screen.getByRole("combobox", { name: /filter by spent by/i });
    fireEvent.change(spentByInput, { target: { value: "Iv" } });

    expect(mockSetSearchFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ spentBy: "Iv", spentByExact: false }),
    );
  });
});

describe("HistoryPage — hidden columns in Filters panel", () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    mockUseConfig.mockClear();
  });

  it("omits a hidden custom column and hidden Spent By/For fields from the Filters panel", async () => {
    const user = userEvent.setup();
    mockUseConfig.mockReturnValue({
      config: {
        email: "test@example.com",
        spreadsheetId: "abc123",
        spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
        sheetName: "Expenses",
        currencies: [],
        customColumns: ["Channel", "Theme"],
        configMode: "default",
        predefinedCategories: [],
        hiddenColumns: ["Spent By", "Spent For", "Channel"],
        isGuest: false,
        accessLevel: "edit",
        ownerEmail: null,
      },
      isConfigLoading: false,
      error: null,
      clearError: vi.fn(),
    });
    mockDataset({});
    renderHistory();

    const filterToggleBtn = screen.getByRole("button", { name: /^filter$/i });
    await user.click(filterToggleBtn);

    expect(screen.queryByRole("combobox", { name: /filter by spent by/i })).toBeNull();
    expect(screen.queryByRole("combobox", { name: /filter by spent for/i })).toBeNull();
    expect(screen.queryByRole("combobox", { name: /filter by channel/i })).toBeNull();
    expect(screen.getByRole("combobox", { name: /filter by theme/i })).toBeTruthy();
  });
});

describe("HistoryPage — stale filter auto-clear", () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  function setVisibility(state: "hidden" | "visible") {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  }

  afterEach(() => {
    setVisibility("visible");
  });

  it("collapses the filter panel on arrival when the stale filters were cleared", () => {
    mockDataset({
      searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" },
      clearStaleSearchFilters: vi.fn().mockReturnValue(true),
    });
    renderHistory();
    expect(screen.queryByText("Date range")).toBeNull();
    expect(screen.getByRole("button", { name: /^filter/i }).getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the filter panel open on arrival when filters are still fresh", () => {
    mockDataset({ searchFilters: { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" } });
    renderHistory();
    expect(screen.getByRole("button", { name: /^filter/i }).getAttribute("aria-expanded")).toBe("true");
  });

  it("restarts the inactivity timer when the app is hidden and re-checks when it is shown", () => {
    const markSearchFiltersIdle = vi.fn();
    const clearStaleSearchFilters = vi.fn().mockReturnValue(false);
    mockDataset({ markSearchFiltersIdle, clearStaleSearchFilters });
    renderHistory();
    markSearchFiltersIdle.mockClear();
    clearStaleSearchFilters.mockClear();

    setVisibility("hidden");
    expect(markSearchFiltersIdle).toHaveBeenCalledTimes(1);
    expect(clearStaleSearchFilters).not.toHaveBeenCalled();

    setVisibility("visible");
    expect(clearStaleSearchFilters).toHaveBeenCalledTimes(1);
  });

  it("restarts the inactivity timer when the user leaves History", () => {
    const markSearchFiltersIdle = vi.fn();
    mockDataset({ markSearchFiltersIdle });
    const { unmount } = renderHistory();
    markSearchFiltersIdle.mockClear();

    unmount();
    expect(markSearchFiltersIdle).toHaveBeenCalledTimes(1);
  });
});

describe("HistoryPage — Track budget toggle", () => {
  const distinctValues = { Category: [], spentBy: [], spentFor: [], customFields: {} };
  const miscFilter = { ...emptyFilters, categories: ["Misc"], dateFrom: "", dateTo: "" };

  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    localStorage.clear();
  });

  function queryToggle() {
    return screen.queryByRole("button", { name: /track the budget over timeline/i });
  }

  it("should not show the toggle in the unfiltered view", () => {
    mockDataset({ snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "full" } });

    renderHistory();

    expect(queryToggle()).toBeNull();
  });

  it("should not show the toggle when no record matches", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: { ...miscFilter, categories: ["Travel"] },
    });

    renderHistory();

    expect(queryToggle()).toBeNull();
  });

  it("should hide Total and the Budget button together while the complete history is loading", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "recent" },
      isLoadingHistory: true,
      searchFilters: miscFilter,
    });

    renderHistory();

    expect(queryToggle()).toBeNull();
    expect(screen.getByText("Calculating…")).toBeTruthy();
    expect(document.querySelector(".search-results-total")).toBeNull();
  });

  it("should not show the toggle when the history load failed", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "recent" },
      isLoadingHistory: false,
      searchFilters: miscFilter,
    });

    renderHistory();

    expect(queryToggle()).toBeNull();
  });

  it("should expand and collapse the budget panel", () => {
    mockDataset({
      snapshot: { records: [makeRecord(1, "2026-06-09", "10")], distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "full" },
      searchFilters: miscFilter,
    });
    renderHistory();
    const toggle = queryToggle() as HTMLButtonElement;

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("title")).toBe("Track the budget over timeline");
    expect(toggle.parentElement?.className).toContain("search-results-end");
    expect(document.querySelector(".budget-tracker")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.className).toContain("budget-tracker-toggle--active");
    expect(screen.getByLabelText("Budget (USD)")).toBeTruthy();

    fireEvent.click(toggle);
    expect(document.querySelector(".budget-tracker")).toBeNull();
  });
});

describe("HistoryPage — empty sheet prompt (onboarding Story E)", () => {
  const distinctValues = { Category: [], spentBy: [], spentFor: [], customFields: {} };
  const emptySnapshot = { records: [], distinctValues, loadedAt: 0, payloadBytes: 0, loadPhase: "full" as const };
  const defaultAuth = mockUseAuth.getMockImplementation()!;

  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    mockUseAuth.mockImplementation(defaultAuth);
  });

  it("shows the add-first-expense card without a chart for a fully loaded empty sheet", () => {
    mockDataset({ snapshot: emptySnapshot });

    const { container } = renderHistory();

    expect(screen.getByRole("heading", { name: "No expenses yet" })).toBeTruthy();
    expect(screen.getByText("Add your first expense and this screen will show your spending summary.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "+ Add Expense" }).getAttribute("href")).toBe("/add");
    expect(container.querySelector(".home-ghost-chart")).toBeNull();
    expect(screen.queryByText("No records found.")).toBeNull();
    expect(screen.getByPlaceholderText(/Search by words/i)).toBeTruthy();
  });

  it("disables the Add button with a visible reason for view-only guests", () => {
    mockUseAuth.mockReturnValue({ ...defaultAuth(), session: { guestAccessLevel: "view", email: "guest@example.com", givenName: "Guest", picture: null } });
    mockDataset({ snapshot: emptySnapshot });

    renderHistory();

    const button = screen.getByRole("button", { name: "+ Add Expense" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText("Ask the owner of this setup for edit access to add expenses.").id).toBe(button.getAttribute("aria-describedby"));
  });

  it.each([
    ["the history is still loading", { snapshot: { ...emptySnapshot, loadPhase: "recent" as const }, isLoadingHistory: true }],
    ["the dataset is loading", { status: "loading" as const, snapshot: null }],
    ["the dataset failed to load", { status: "error" as const, snapshot: null, error: "Boom" }],
  ])("does not show the card while %s", (_label, overrides) => {
    mockDataset(overrides);

    renderHistory();

    expect(screen.queryByRole("heading", { name: "No expenses yet" })).toBeNull();
  });

  it("keeps the no-match message when a filter finds nothing in a non-empty sheet", () => {
    mockDataset({
      snapshot: { ...emptySnapshot, records: [makeRecord(1, "2026-06-09", "10")] },
      searchFilters: { ...emptyFilters, categories: ["Travel"], dateFrom: "", dateTo: "" },
    });

    renderHistory();

    expect(screen.getByText("No expenses match your search")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "No expenses yet" })).toBeNull();
  });
});

describe("HistoryPage — search progress indicator", () => {
  const snapshot = { records: [makeRecord(1, "2026-06-09", "10")], distinctValues: { Category: ["Misc"], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full" as const };

  // Stateful dataset mock so typing in the UI actually changes the live filters.
  function mockStatefulDataset(initial: typeof emptyFilters & { dateFrom: string; dateTo: string }) {
    mockDataset({ snapshot, distinctValues: snapshot.distinctValues });
    const base = vi.mocked(useDataset)();
    vi.mocked(useDataset).mockImplementation(() => {
      const [searchFilters, setSearchFilters] = useState(initial);
      return { ...base, searchFilters, setSearchFilters };
    });
  }

  const pendingIcon = () => document.querySelector(".search-icon--pending");
  const resultsPending = () => document.querySelector(".history-results--pending");
  const searchInput = () => screen.getByLabelText("Search all fields");

  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.mocked(trackEvent).mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a spinner, an announcement and dimmed results until the debounce elapses", () => {
    mockStatefulDataset({ ...emptyFilters, dateFrom: "", dateTo: "" });
    renderHistory();
    expect(pendingIcon()).toBeNull();

    fireEvent.change(searchInput(), { target: { value: "tea" } });
    expect(pendingIcon()).not.toBeNull();
    expect(resultsPending()).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Updating results…");

    act(() => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); });
    expect(pendingIcon()).toBeNull();
    expect(resultsPending()).toBeNull();
    expect(trackEvent).toHaveBeenCalledTimes(1);
  });

  it("applies clearing the search instantly, without a spinner or a duplicate analytics event", () => {
    mockStatefulDataset({ ...emptyFilters, comment: "tea", dateFrom: "", dateTo: "" });
    renderHistory();

    fireEvent.click(screen.getByLabelText("Clear search"));
    expect(pendingIcon()).toBeNull();
    expect(resultsPending()).toBeNull();

    act(() => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); });
    expect(trackEvent).not.toHaveBeenCalled();
  });

  it("applies emptying the text instantly but still tracks the remaining active filters once", () => {
    mockStatefulDataset({ ...emptyFilters, comment: "tea", categories: ["Misc"], dateFrom: "", dateTo: "" });
    renderHistory();

    fireEvent.change(searchInput(), { target: { value: "" } });
    expect(pendingIcon()).toBeNull();
    act(() => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); });
    expect(trackEvent).toHaveBeenCalledTimes(1);
  });

  it("shows the spinner for filter panel changes too", () => {
    mockStatefulDataset({ ...emptyFilters, dateFrom: "", dateTo: "" });
    renderHistory();

    fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));
    fireEvent.click(screen.getByRole("button", { name: "Misc" }));
    expect(pendingIcon()).not.toBeNull();

    act(() => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); });
    expect(pendingIcon()).toBeNull();
  });
});
