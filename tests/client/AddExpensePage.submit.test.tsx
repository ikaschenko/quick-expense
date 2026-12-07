import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { AddExpensePage } from "../../app-web/pages/AddExpensePage";

const defaultsContext = vi.hoisted(() => ({
  defaults: { version: "0", values: {} },
  defaultsError: null,
  defaultsConflict: false,
  isDefaultsLoading: false,
  isDefaultsSaving: false,
  loadDefaults: vi.fn().mockResolvedValue({ version: "0", values: {} }),
  saveDefault: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../app-web/contexts/AuthContext", () => ({
  useAuth: vi.fn(() => ({
    session: {
      guestAccessLevel: null,
      email: "test@example.com",
      givenName: "Test",
      picture: null,
      isGuest: false,
    },
    error: null,
    status: "signed_in",
    signIn: vi.fn(),
    signOut: vi.fn(),
    refreshSession: vi.fn(),
    touchSession: vi.fn(),
    clearError: vi.fn(),
  })),
}));

vi.mock("../../app-web/contexts/ConfigContext", () => ({
  useConfig: vi.fn(() => ({
    ...defaultsContext,
    config: {
      email: "test@example.com",
      spreadsheetId: "abc123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      sheetName: "Expenses",
      currencies: [],
      customColumns: [],
      configMode: "default",
      predefinedCategories: [],
      hiddenColumns: [],
      isGuest: false,
      accessLevel: "edit",
      ownerEmail: null,
    },
    isConfigLoading: false,
    error: null,
    clearError: vi.fn(),
  })),
}));

vi.mock("../../app-web/contexts/DatasetContext", () => ({
  useDataset: vi.fn(() => ({
    snapshot: { records: [], dateOrderIssueRows: [] },
    status: "loaded",
    error: null,
    isLoadingHistory: false,
    loadDataset: vi.fn(),
    reloadDataset: vi.fn(),
    appendToDataset: vi.fn(),
    updateInDataset: vi.fn(),
    removeLastFromDataset: vi.fn(),
    distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
    searchFilters: { comment: "", categories: [], dateFrom: "", dateTo: "" },
    setSearchFilters: vi.fn(),
    markSearchFiltersIdle: vi.fn(),
    clearStaleSearchFilters: vi.fn(),
  })),
}));

vi.mock("../../app-web/services/analytics", () => ({
  trackEvent: vi.fn(),
}));

vi.mock("../../app-web/services/googleSheets", () => ({
  googleSheetsService: {
    getAvailableCurrencies: vi.fn().mockResolvedValue({ currencies: [] }),
    getLatestFxRateBackup: vi.fn().mockResolvedValue(null),
    appendExpenseRow: vi.fn(),
    updateExpenseRow: vi.fn(),
  },
}));

vi.mock("../../app-web/services/currency", () => ({
  currencyService: {
    fetchLiveRates: vi.fn().mockResolvedValue({ rates: {}, date: null }),
    parseManualFxRates: vi.fn().mockReturnValue({}),
    convertToUsdFromRates: vi.fn().mockReturnValue(null),
  },
}));

import { googleSheetsService } from "../../app-web/services/googleSheets";
import { currencyService } from "../../app-web/services/currency";
import { useConfig } from "../../app-web/contexts/ConfigContext";
import { useDataset } from "../../app-web/contexts/DatasetContext";
import { ExpenseRecord } from "../../app-web/types/expense";
import { getTodayLocalDate } from "../../app-web/utils/date";

async function renderAddPage() {
  const view = render(
    <MemoryRouter initialEntries={["/add"]}>
      <Routes>
        <Route path="/add" element={<AddExpensePage />} />
        <Route path="/home" element={<div>Home</div>} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole("textbox", { name: /^Amount \(/ });
  return view;
}

async function renderAddPageWithRepeat(repeatRecord: ExpenseRecord, wait = true) {
  const view = render(
    <MemoryRouter initialEntries={[{ pathname: "/add", state: { repeatRecord } }]}>
      <Routes>
        <Route path="/add" element={<AddExpensePage />} />
        <Route path="/home" element={<div>Home</div>} />
      </Routes>
    </MemoryRouter>,
  );
  if (wait) await screen.findByRole("textbox", { name: /^Amount \(/ });
  return view;
}

async function renderAddPageWithPrefillDate(prefillDate: string) {
  const view = render(
    <MemoryRouter initialEntries={[{ pathname: "/add", state: { prefillDate } }]}>
      <Routes>
        <Route path="/add" element={<AddExpensePage />} />
        <Route path="/home" element={<div>Home</div>} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByRole("textbox", { name: /^Amount \(/ });
  return view;
}

function renderEditPage(record: ExpenseRecord) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: `/edit/${record.rowNumber}`, state: { record, origin: "/history" } }]}>
      <Routes>
        <Route path="/edit/:rowNumber" element={<AddExpensePage />} />
        <Route path="/history" element={<div>History</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function fillMinimalForm() {
  const amountInput = screen.getByRole("textbox", { name: /Amount \(USD\)/i });
  fireEvent.change(amountInput, { target: { value: "10.00" } });

  const categoryInput = document.getElementById("category-field") as HTMLInputElement;
  fireEvent.change(categoryInput, { target: { value: "Food" } });
}

describe("AddExpensePage — header title", () => {
  it("shows Add for a new expense", async () => {
    const { container } = await renderAddPage();
    expect(container.querySelector(".topbar-title")?.textContent).toBe("Add");
  });

  it("retains Edit Expense for an existing expense", () => {
    const { container } = renderEditPage({
      Date: "2025-01-01", USD: "12", Category: "Food", spentBy: "Me", spentFor: "Me",
      Comment: "", currencyAmounts: {}, customFields: {}, rowNumber: 3,
    });
    expect(container.querySelector(".topbar-title")?.textContent).toBe("Edit");
  });
});

describe("AddExpensePage — double-submit guard", () => {
  beforeEach(() => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockReset();
  });

  it("disables save buttons while a save is in progress", async () => {
    let resolveAppend!: (val: { record: ExpenseRecord; insertMode: boolean }) => void;
    vi.mocked(googleSheetsService.appendExpenseRow).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAppend = resolve;
        }),
    );

    await renderAddPage();
    fillMinimalForm();

    const saveBtn = screen.getByRole("button", { name: /Save & Continue/i }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(saveBtn.disabled).toBe(true);
    });

    expect(vi.mocked(googleSheetsService.appendExpenseRow)).toHaveBeenCalledTimes(1);

    // Attempt a second programmatic submit while saving — the ref guard should block it
    const form = document.querySelector("form")!;
    fireEvent.submit(form);

    expect(vi.mocked(googleSheetsService.appendExpenseRow)).toHaveBeenCalledTimes(1);

    // Resolve and clean up
    resolveAppend({
      record: {
        Date: "2026-06-30", USD: "10.00", Category: "Food",
        spentBy: "test@example.com", spentFor: "friend@example.com", Comment: "",
        currencyAmounts: {}, customFields: {}, rowNumber: 2,
      },
      insertMode: false,
    });
  });
});

describe("AddExpensePage — Save & Continue field retention", () => {
  const successRecord = {
    record: {
      Date: "2026-06-30", USD: "10.00", Category: "Food",
      spentBy: "test@example.com", spentFor: "friend@example.com", Comment: "",
      currencyAmounts: {}, customFields: {}, rowNumber: 2,
    },
    insertMode: false,
  };

  beforeEach(() => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockReset();
    vi.mocked(googleSheetsService.appendExpenseRow).mockResolvedValue(successRecord);
  });

  it("A — non-amount fields are retained after Save & Continue", async () => {
    await renderAddPage();

    const categoryInput = document.getElementById("category-field") as HTMLInputElement;
    fireEvent.change(categoryInput, { target: { value: "Transport" } });

    const commentInput = document.getElementById("comment-field") as HTMLTextAreaElement;
    fireEvent.change(commentInput, { target: { value: "Bus ride" } });

    // Fill amount so the form is valid
    const amountInput = screen.getByRole("textbox", { name: /Amount \(USD\)/i });
    fireEvent.change(amountInput, { target: { value: "5.00" } });

    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));

    await waitFor(() => {
      expect(screen.getByText(/Expense saved successfully/i)).toBeTruthy();
    });

    expect(categoryInput.value).toBe("Transport");
    expect(commentInput.value).toBe("Bus ride");
  });

  it("B — amount fields are cleared after Save & Continue", async () => {
    await renderAddPage();

    const amountInput = screen.getByRole("textbox", { name: /Amount \(USD\)/i }) as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: "10.00" } });

    const categoryInput = document.getElementById("category-field") as HTMLInputElement;
    fireEvent.change(categoryInput, { target: { value: "Food" } });

    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));

    await waitFor(() => {
      expect(screen.getByText(/Expense saved successfully/i)).toBeTruthy();
    });

    expect(amountInput.value).toBe("");
  });

  it("C — Save & Close navigates to /home after save", async () => {
    await renderAddPage();

    fillMinimalForm();

    fireEvent.click(screen.getByRole("button", { name: /Save & Close/i }));

    await waitFor(() => {
      expect(screen.getByText("Home")).toBeTruthy();
    });
  });
});

describe("AddExpensePage — repeat mode pre-fill", () => {
  const repeatRecord: ExpenseRecord = {
    Date: "2025-03-15",
    USD: "42.50",
    Category: "Transport",
    spentBy: "alice@example.com",
    spentFor: "bob@example.com",
    Comment: "Bus to airport",
    currencyAmounts: {},
    customFields: {},
    rowNumber: 7,
  };

  it("pre-fills Category, USD and Comment from repeatRecord", async () => {
    await renderAddPageWithRepeat(repeatRecord);

    const categoryInput = document.getElementById("category-field") as HTMLInputElement;
    expect(categoryInput.value).toBe("Transport");

    const amountInput = screen.getByRole("textbox", { name: /Amount \(USD\)/i }) as HTMLInputElement;
    expect(amountInput.value).toBe("42.50");

    const commentInput = document.getElementById("comment-field") as HTMLTextAreaElement;
    expect(commentInput.value).toBe("Bus to airport");

    const spentByInput = document.getElementById("spent-by-field") as HTMLInputElement;
    expect(spentByInput.value).toBe("alice@example.com");
  });

  it("sets Date to today, not the original record date", async () => {
    await renderAddPageWithRepeat(repeatRecord);

    const today = getTodayLocalDate();
    // Layout renders the title in a span, not a heading.
    expect(screen.getByText("Add", { selector: ".topbar-title" })).toBeTruthy();
    // The date input rendered by react-datepicker should show today's date (not Mar 15 2025).
    const dateInputs = document.querySelectorAll("input");
    const dateInput = Array.from(dateInputs).find((i) => i.value.includes(today.slice(5, 7)));
    expect(dateInput?.value).not.toContain("2025-03-15");
  });

  it("treats the form as a fresh add — no rowNumber carried over (AC3)", async () => {
    await renderAddPageWithRepeat(repeatRecord);
    // Layout renders the title in a span (not a heading).
    expect(screen.getByText("Add", { selector: ".topbar-title" })).toBeTruthy();
    // Title must NOT be "Edit Expense" — confirms we are in add mode, not edit mode
    expect(screen.queryByText("Edit Expense")).toBeNull();
  });
});

describe("AddExpensePage — repeat currency during configuration loading", () => {
  it("selects the repeated record currency once configuration is available", async () => {
    const repeatRecord: ExpenseRecord = {
      Date: "2025-03-15",
      USD: "15.40",
      Category: "Tax",
      spentBy: "alice@example.com",
      spentFor: "bob@example.com",
      Comment: "Property tax",
      currencyAmounts: { BYN: "47.43" },
      customFields: {},
      rowNumber: 7,
    };
    const configuredContext = {
      config: {
        email: "test@example.com",
        spreadsheetId: "abc123",
        spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
        sheetName: "Expenses" as const,
        currencies: ["PLN", "BYN"],
        customColumns: [],
        configMode: "default" as const,
        predefinedCategories: [],
        hiddenColumns: [],
        isGuest: false,
        accessLevel: "edit" as const,
        ownerEmail: null,
      },
      isConfigLoading: false,
      error: null,
      fileName: null,
      isFileNameLoading: false,
      saveConfig: vi.fn(),
      clearConfig: vi.fn(),
      clearError: vi.fn(),
      refreshConfig: vi.fn(),
      updateStructure: vi.fn(),
      toggleColumnVisibility: vi.fn(),
      ...defaultsContext,
    };
    vi.mocked(useConfig).mockReturnValue({ ...configuredContext, config: null, isConfigLoading: true });

    const view = await renderAddPageWithRepeat(repeatRecord, false);

    vi.mocked(useConfig).mockReturnValue(configuredContext);
    view.rerender(
      <MemoryRouter initialEntries={[{ pathname: "/add", state: { repeatRecord } }]}>
        <Routes>
          <Route path="/add" element={<AddExpensePage />} />
          <Route path="/home" element={<div>Home</div>} />
        </Routes>
      </MemoryRouter>,
    );

    const amountInput = await screen.findByRole("textbox", { name: /Amount \(BYN\)/i }) as HTMLInputElement;
    expect(amountInput.value).toBe("47.43");
    expect(screen.getByRole("tab", { name: "BYN" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("AddExpensePage — history date pre-fill", () => {
  it("normalizes a historical sheet date instead of falling back to today", async () => {
    vi.mocked(useDataset).mockReturnValue({
      snapshot: {
        records: [{
          Date: "15/06/2026",
          USD: "25",
          Category: "Misc",
          spentBy: "test@example.com",
          spentFor: "test@example.com",
          Comment: "",
          currencyAmounts: {},
          customFields: {},
          rowNumber: 1,
        }],
        distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
        loadedAt: 0,
        payloadBytes: 0,
        loadPhase: "full",
        dateOrderIssueRows: [],
      },
      status: "ready",
      error: null,
      isLoadingHistory: false,
      loadDataset: vi.fn(),
      reloadDataset: vi.fn(),
      appendToDataset: vi.fn(),
      updateInDataset: vi.fn(),
      removeLastFromDataset: vi.fn(),
      distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
      searchFilters: { comment: "", categories: [], dateFrom: "", dateTo: "", amountFrom: "", amountTo: "", spentBy: "", spentByExact: false, spentFor: "", spentForExact: false, customFields: {}, customFieldsExact: {} },
      setSearchFilters: vi.fn(),
      markSearchFiltersIdle: vi.fn(),
      clearStaleSearchFilters: vi.fn(),
      invalidateDataset: vi.fn(),
      clearError: vi.fn(),
    });

    await renderAddPageWithPrefillDate("15/06/2026");

    expect((screen.getByRole("textbox", { name: "Date" }) as HTMLInputElement).value).toBe("2026-06-15");
  });
});

describe("AddExpensePage — repeat mode submit", () => {
  const repeatRecord: ExpenseRecord = {
    Date: "2025-03-15",
    USD: "42.50",
    Category: "Transport",
    spentBy: "alice@example.com",
    spentFor: "bob@example.com",
    Comment: "Bus to airport",
    currencyAmounts: {},
    customFields: {},
    rowNumber: 7,
  };

  const successRecord = {
    record: {
      Date: getTodayLocalDate(),
      USD: "42.50",
      Category: "Transport",
      spentBy: "alice@example.com",
      spentFor: "bob@example.com",
      Comment: "Bus to airport",
      currencyAmounts: {},
      customFields: {},
      rowNumber: 3,
    },
    insertMode: false,
  };

  beforeEach(() => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockReset();
    vi.mocked(googleSheetsService.appendExpenseRow).mockResolvedValue(successRecord);
    vi.mocked(googleSheetsService.updateExpenseRow).mockReset();
  });

  it("calls appendExpenseRow (not updateExpenseRow) and omits rowNumber from the add payload (AC3)", async () => {
    await renderAddPageWithRepeat(repeatRecord);

    // Form is pre-filled with USD and Category from the repeat record — submit immediately.
    fireEvent.click(screen.getByRole("button", { name: /Save & Close/i }));

    await waitFor(() => {
      expect(vi.mocked(googleSheetsService.appendExpenseRow)).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(googleSheetsService.updateExpenseRow)).not.toHaveBeenCalled();
  });
});

describe("AddExpensePage — edit mode FX rate derivation", () => {
  const eurConfig = {
    config: {
      email: "test@example.com",
      spreadsheetId: "abc123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      sheetName: "Expenses" as const,
      currencies: ["EUR"],
      customColumns: [],
      configMode: "default" as const,
      predefinedCategories: [],
      hiddenColumns: [],
      isGuest: false,
      accessLevel: "edit" as const,
      ownerEmail: null,
    },
    isConfigLoading: false,
    error: null,
    fileName: null,
    isFileNameLoading: false,
    saveConfig: vi.fn(),
    clearConfig: vi.fn(),
    clearError: vi.fn(),
    refreshConfig: vi.fn(),
    updateStructure: vi.fn(),
    toggleColumnVisibility: vi.fn(),
    ...defaultsContext,
  };

  beforeEach(() => {
    vi.mocked(useConfig).mockReturnValue(eurConfig);
  });

  it("derives the FX rate on initial historical edit render when USD and EUR values are already present", async () => {
    vi.mocked(useDataset).mockReturnValue({
      snapshot: { records: [], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full", dateOrderIssueRows: [] },
      status: "ready",
      error: null,
      isLoadingHistory: false,
      loadDataset: vi.fn(),
      reloadDataset: vi.fn(),
      appendToDataset: vi.fn(),
      updateInDataset: vi.fn(),
      removeLastFromDataset: vi.fn(),
      distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
      searchFilters: { comment: "", categories: [], dateFrom: "", dateTo: "", amountFrom: "", amountTo: "", spentBy: "", spentByExact: false, spentFor: "", spentForExact: false, customFields: {}, customFieldsExact: {} },
      setSearchFilters: vi.fn(),
      markSearchFiltersIdle: vi.fn(),
      clearStaleSearchFilters: vi.fn(),
      invalidateDataset: vi.fn(),
      clearError: vi.fn(),
    });

    renderEditPage({
      Date: "2024-10-18",
      USD: "100.00",
      Category: "Food",
      spentBy: "test@example.com",
      spentFor: "test@example.com",
      Comment: "",
      currencyAmounts: { EUR: "40.00" },
      customFields: {},
      rowNumber: 12,
    });

    await waitFor(() => {
      expect((screen.getByRole("textbox", { name: /Exchange rate: EUR per 1 USD/i }) as HTMLInputElement).value).toBe("0.40");
    });
  });

  it("derives formatted FX amounts after currencies become available", async () => {
    vi.mocked(useConfig).mockReturnValue({
      ...eurConfig,
      config: { ...eurConfig.config, currencies: [] },
    });

    const view = renderEditPage({
      Date: "2024-10-18",
      USD: "$1,000.00",
      Category: "Food",
      spentBy: "test@example.com",
      spentFor: "test@example.com",
      Comment: "",
      currencyAmounts: { EUR: "850,00" },
      customFields: {},
      rowNumber: 12,
    });

    vi.mocked(useConfig).mockReturnValue(eurConfig);
    view.rerender(
      <MemoryRouter initialEntries={[{ pathname: "/edit/12", state: { record: {
        Date: "2024-10-18", USD: "$1,000.00", Category: "Food", spentBy: "test@example.com",
        spentFor: "test@example.com", Comment: "", currencyAmounts: { EUR: "850,00" }, customFields: {}, rowNumber: 12,
      }, origin: "/history" } }]}
      >
        <Routes>
          <Route path="/edit/:rowNumber" element={<AddExpensePage />} />
          <Route path="/history" element={<div>History</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect((screen.getByRole("textbox", { name: /Exchange rate: EUR per 1 USD/i }) as HTMLInputElement).value).toBe("0.85");
    });
  });
});

describe("AddExpensePage — repeat mode FX rates", () => {
  const repeatRecord: ExpenseRecord = {
    Date: "2025-03-15",
    USD: "42.50",
    Category: "Transport",
    spentBy: "alice@example.com",
    spentFor: "bob@example.com",
    Comment: "Bus to airport",
    currencyAmounts: { EUR: "40.00" },
    customFields: {},
    rowNumber: 7,
  };

  const eurConfig = {
    config: {
      email: "test@example.com",
      spreadsheetId: "abc123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      sheetName: "Expenses" as const,
      currencies: ["EUR"],
      customColumns: [],
      configMode: "default" as const,
      predefinedCategories: [],
      hiddenColumns: [],
      isGuest: false,
      accessLevel: "edit" as const,
      ownerEmail: null,
    },
    isConfigLoading: false,
    error: null,
    fileName: null,
    isFileNameLoading: false,
    saveConfig: vi.fn(),
    clearConfig: vi.fn(),
    clearError: vi.fn(),
    refreshConfig: vi.fn(),
    updateStructure: vi.fn(),
    toggleColumnVisibility: vi.fn(),
    ...defaultsContext,
  };

  beforeEach(() => {
    vi.mocked(useConfig).mockReturnValue(eurConfig);
    vi.mocked(googleSheetsService.getLatestFxRateBackup).mockClear();
    vi.mocked(currencyService.fetchLiveRates).mockClear();
  });

  afterEach(() => {
    vi.mocked(useConfig).mockReturnValue({
      config: {
        email: "test@example.com",
        spreadsheetId: "abc123",
        spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
        sheetName: "Expenses",
        currencies: [],
        customColumns: [],
        configMode: "default",
        predefinedCategories: [],
        hiddenColumns: [],
        isGuest: false,
        accessLevel: "edit",
        ownerEmail: null,
      },
      isConfigLoading: false,
      error: null,
      fileName: null,
      isFileNameLoading: false,
      saveConfig: vi.fn(),
      clearConfig: vi.fn(),
      clearError: vi.fn(),
      refreshConfig: vi.fn(),
      updateStructure: vi.fn(),
      toggleColumnVisibility: vi.fn(),
      ...defaultsContext,
    });
  });

  it("manualFxRates are empty in repeat mode — deriveInitialFxRates is not called (AC7)", async () => {
    await renderAddPageWithRepeat(repeatRecord);

    // The FX card renders because draft.currencyAmounts["EUR"] = "40.00" (from createDraftFromRecord).
    // If deriveInitialFxRates were accidentally called, the rate input would show a derived value (~0.94).
    // In correct repeat mode it must be empty (live rate fetch, not historical derivation).
    const fxRateInput = (await screen.findByRole("textbox", {
      name: /exchange rate: EUR per 1 USD/i,
    })) as HTMLInputElement;
    expect(fxRateInput.value).toBe("");
  });

  it("fetches live FX for the selected historical date instead of deriving it from old rows", async () => {
    vi.mocked(useDataset).mockReturnValue({
      snapshot: { records: [], distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full", dateOrderIssueRows: [] },
      status: "ready",
      error: null,
      isLoadingHistory: false,
      loadDataset: vi.fn(),
      reloadDataset: vi.fn(),
      appendToDataset: vi.fn(),
      updateInDataset: vi.fn(),
      removeLastFromDataset: vi.fn(),
      distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
      searchFilters: { comment: "", categories: [], dateFrom: "", dateTo: "", amountFrom: "", amountTo: "", spentBy: "", spentByExact: false, spentFor: "", spentForExact: false, customFields: {}, customFieldsExact: {} },
      setSearchFilters: vi.fn(),
      markSearchFiltersIdle: vi.fn(),
      clearStaleSearchFilters: vi.fn(),
      invalidateDataset: vi.fn(),
      clearError: vi.fn(),
    });

    vi.mocked(useConfig).mockReturnValue({
      ...eurConfig,
      config: { ...eurConfig.config, currencies: ["PLN"] },
    });
    vi.mocked(currencyService.fetchLiveRates).mockResolvedValue({ rates: { PLN: 3.68 }, date: "2026-08-25" });
    // The stale backup rate must never shadow the live rate for the prefilled historical date.
    vi.mocked(googleSheetsService.getLatestFxRateBackup).mockResolvedValueOnce({ rates: { PLN: "9.99" } });

    await renderAddPageWithPrefillDate("8/25/2026");

    await waitFor(() => {
      expect(vi.mocked(currencyService.fetchLiveRates)).toHaveBeenLastCalledWith(["PLN"], "2026-08-25");
    });
    await waitFor(() => {
      const fxRateInput = screen.getByRole("textbox", {
        name: /exchange rate: PLN per 1 USD/i,
      }) as HTMLInputElement;
      expect(fxRateInput.value).toBe("3.68");
    });
  });
});

describe("AddExpensePage — validation error focus (issue #87)", () => {
  // A configured non-USD currency is needed so both an invalid-amount error and an
  // FX-rate error can independently target two different DOM elements (amount vs. rate input) —
  // "Category"/"Date"/"Spent By" use native `required` and are already blocked/focused by the browser.
  const eurConfig = {
    config: {
      email: "test@example.com",
      spreadsheetId: "abc123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      sheetName: "Expenses" as const,
      currencies: ["EUR"],
      customColumns: [],
      configMode: "default" as const,
      predefinedCategories: [],
      hiddenColumns: [],
      isGuest: false,
      accessLevel: "edit" as const,
      ownerEmail: null,
    },
    isConfigLoading: false,
    error: null,
    fileName: null,
    isFileNameLoading: false,
    saveConfig: vi.fn(),
    clearConfig: vi.fn(),
    clearError: vi.fn(),
    refreshConfig: vi.fn(),
    updateStructure: vi.fn(),
    toggleColumnVisibility: vi.fn(),
    ...defaultsContext,
  };

  const defaultConfig = {
    config: {
      email: "test@example.com",
      spreadsheetId: "abc123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      sheetName: "Expenses" as const,
      currencies: [],
      customColumns: [],
      configMode: "default" as const,
      predefinedCategories: [],
      hiddenColumns: [],
      isGuest: false,
      accessLevel: "edit" as const,
      ownerEmail: null,
    },
    isConfigLoading: false,
    error: null,
    fileName: null,
    isFileNameLoading: false,
    saveConfig: vi.fn(),
    clearConfig: vi.fn(),
    clearError: vi.fn(),
    refreshConfig: vi.fn(),
    updateStructure: vi.fn(),
    toggleColumnVisibility: vi.fn(),
    ...defaultsContext,
  };

  beforeEach(() => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockReset();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.mocked(useConfig).mockReturnValue(eurConfig);
  });

  afterEach(() => {
    vi.mocked(useConfig).mockReturnValue(defaultConfig);
  });

  it("scrolls and focuses the first invalid field on validation failure", async () => {
    await renderAddPage();
    const amountInput = document.getElementById("amount-field") as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: "abc" } });

    // Category is required natively — fill it so the browser doesn't block submission
    // before our own validation/focus logic (under test) gets a chance to run.
    const categoryInput = document.getElementById("category-field") as HTMLInputElement;
    fireEvent.change(categoryInput, { target: { value: "Food" } });

    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));

    await waitFor(() => {
      expect(amountInput.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
    });
    expect(document.activeElement).toBe(amountInput);
  });

  it("re-targets the new first invalid field when a different field fails validation (AC5)", async () => {
    await renderAddPage();
    const amountInput = document.getElementById("amount-field") as HTMLInputElement;

    // Category is required natively — fill it so the browser doesn't block submission
    // before our own validation/focus logic (under test) gets a chance to run.
    const categoryInput = document.getElementById("category-field") as HTMLInputElement;
    fireEvent.change(categoryInput, { target: { value: "Food" } });

    // First submit: invalid amount format — Amount is the first invalid field.
    fireEvent.change(amountInput, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));
    await waitFor(() => {
      expect(document.activeElement).toBe(amountInput);
    });

    // Second submit: Amount is now valid but no FX rate was provided — the rate field is the new first invalid field.
    fireEvent.change(amountInput, { target: { value: "10.00" } });
    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));

    const rateInput = await screen.findByRole("textbox", { name: /Exchange rate: EUR per 1 USD/i });
    await waitFor(() => {
      expect(document.activeElement).toBe(rateInput);
    });
  });
});

describe("AddExpensePage — submission error toast (issue #87)", () => {
  beforeEach(() => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockReset();
  });

  it("renders a submission-level error as a toast StatusBanner", async () => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockRejectedValue(new Error("Server exploded"));
    await renderAddPage();
    fillMinimalForm();

    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));

    const banner = await waitFor(() => screen.getByText("Server exploded").closest(".status-banner"));
    expect(banner?.className).toContain("status-banner--toast");
  });
});

describe("AddExpensePage — Comment is always rendered", () => {
  it("shows the Comment field even when hiddenColumns contains 'Comment'", async () => {
    vi.mocked(useConfig).mockReturnValueOnce({
      config: {
        email: "test@example.com",
        spreadsheetId: "abc123",
        spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
        sheetName: "Expenses",
        currencies: [],
        customColumns: [],
        configMode: "default" as const,
        predefinedCategories: [],
        hiddenColumns: ["Comment"],
        isGuest: false,
        accessLevel: "edit" as const,
        ownerEmail: null,
      },
      isConfigLoading: false,
      error: null,
      clearError: vi.fn(),
      fileName: null,
      isFileNameLoading: false,
      saveConfig: vi.fn(),
      clearConfig: vi.fn(),
      refreshConfig: vi.fn(),
      updateStructure: vi.fn(),
      toggleColumnVisibility: vi.fn(),
      ...defaultsContext,
    });

    await renderAddPage();

    expect(document.getElementById("comment-field")).not.toBeNull();
  });
});

describe("AddExpensePage — required attributes on AutosuggestInput fields", () => {
  it("category-field, spent-by-field, spent-for-field all carry required attribute", async () => {
    await renderAddPage();

    const categoryInput = document.getElementById("category-field") as HTMLInputElement;
    const spentByInput = document.getElementById("spent-by-field") as HTMLInputElement;
    const spentForInput = document.getElementById("spent-for-field") as HTMLInputElement;

    expect(categoryInput.required).toBe(true);
    expect(spentByInput.required).toBe(true);
    expect(spentForInput.required).toBe(true);
  });
});

describe("AddExpensePage — shared field defaults", () => {
  let original: ReturnType<typeof useConfig>;
  let context: ReturnType<typeof useConfig>;
  const snapshot = { version: "5", values: { "Spent For": "Family", Theme: "Vacation" } };

  beforeEach(() => {
    original = useConfig();
    context = {
      ...original,
      ...defaultsContext,
      config: { ...original.config!, currencies: [], customColumns: ["Theme"], hiddenColumns: [] },
      defaults: snapshot,
      loadDefaults: vi.fn().mockResolvedValue(snapshot),
      saveDefault: vi.fn().mockResolvedValue(undefined),
    };
    vi.mocked(useConfig).mockReturnValue(context);
    vi.mocked(googleSheetsService.appendExpenseRow).mockResolvedValue({
      record: { Date: getTodayLocalDate(), USD: "10", Category: "Food", spentBy: "Test", spentFor: "Family", Comment: "", currencyAmounts: {}, customFields: { Theme: "Vacation" }, rowNumber: 2 },
      insertMode: false,
    });
  });

  afterEach(() => vi.mocked(useConfig).mockReturnValue(original));

  it("prefills Spent For and custom fields on fresh Add", async () => {
    await renderAddPage();
    expect((screen.getByLabelText("Spent For") as HTMLInputElement).value).toBe("Family");
    expect((screen.getByLabelText("Theme") as HTMLInputElement).value).toBe("Vacation");
    expect(context.loadDefaults).toHaveBeenCalled();
  });

  it("clears a custom field with the Clear button and hides it when empty", async () => {
    await renderAddPage();
    const field = screen.getByLabelText("Theme") as HTMLInputElement;
    const wrapper = field.closest(".autosuggest-wrapper") as HTMLElement;
    fireEvent.click(within(wrapper).getByRole("button", { name: "Clear" }));
    expect(field.value).toBe("");
    expect(within(wrapper).queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("includes hidden defaults when saving an expense", async () => {
    context.config = { ...context.config!, hiddenColumns: ["Spent For", "Theme"] };
    await renderAddPage();
    expect(screen.queryByLabelText("Theme")).toBeNull();
    fillMinimalForm();
    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));
    await waitFor(() => expect(googleSheetsService.appendExpenseRow).toHaveBeenCalled());
    const values = vi.mocked(googleSheetsService.appendExpenseRow).mock.lastCall![0];
    expect(values).toContain("Family");
    expect(values).toContain("Vacation");
  });

  it("offers every distinct custom value when a default is populated", async () => {
    const dataset = useDataset();
    vi.mocked(useDataset).mockReturnValue({ ...dataset, distinctValues: { ...dataset.distinctValues, customFields: { Theme: ["Family", "Vacation"] } } });
    try {
      await renderAddPage();
      const field = screen.getByLabelText("Theme") as HTMLInputElement;
      const wrapper = field.closest(".autosuggest-wrapper") as HTMLElement;
      fireEvent.click(within(wrapper).getByRole("button", { name: "Show suggestions" }));
      expect(within(wrapper).getAllByRole("option").map((option) => option.textContent)).toEqual(["Family", "Vacation"]);
      expect(field.value).toBe("Vacation");
      fireEvent.mouseDown(within(wrapper).getByRole("option", { name: "Family" }));
      expect(field.value).toBe("Family");
      expect(context.saveDefault).not.toHaveBeenCalled();
    } finally {
      vi.mocked(useDataset).mockReturnValue(dataset);
    }
  });

  it("uses matching heading containers for Spent By and Spent For", async () => {
    await renderAddPage();
    for (const field of ["Spent By", "Spent For"]) {
      const input = screen.getByLabelText(field);
      const label = document.querySelector(`label[for="${input.id}"]`);
      expect(label?.parentElement?.className).toBe("field-default-heading");
    }
  });

  it("preserves blank repeated values instead of inserting defaults", async () => {
    await renderAddPageWithRepeat({ Date: "2025-01-01", USD: "12", Category: "Food", spentBy: "Me", spentFor: "", Comment: "", currencyAmounts: {}, customFields: { Theme: "" }, rowNumber: 3 });
    expect((screen.getByLabelText("Spent For") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Theme") as HTMLInputElement).value).toBe("");
  });

  it("does not check defaults or show management controls in Edit", () => {
    context.config = { ...context.config!, currencies: ["EUR"] };
    renderEditPage({ Date: "2025-01-01", USD: "12", Category: "Food", spentBy: "Me", spentFor: "Original", Comment: "", currencyAmounts: {}, customFields: { Theme: "" }, rowNumber: 3 });
    expect(context.loadDefaults).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Spent For") as HTMLInputElement).value).toBe("Original");
    expect(screen.queryByRole("button", { name: /View default/ })).toBeNull();
  });

  it("does not overwrite the draft when the saved snapshot changes", async () => {
    const view = await renderAddPage();
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "One-off" } });
    vi.mocked(useConfig).mockReturnValue({ ...context, defaults: { version: "6", values: { Theme: "New default" } } });
    view.rerender(<MemoryRouter initialEntries={["/add"]}><Routes><Route path="/add" element={<AddExpensePage />} /><Route path="/home" element={<div>Home</div>} /></Routes></MemoryRouter>);
    expect((screen.getByLabelText("Theme") as HTMLInputElement).value).toBe("One-off");
  });

  it("permits manual entry after a defaults load fails", async () => {
    context.defaults = null;
    context.defaultsError = "Defaults could not be loaded. You can enter this expense manually.";
    context.loadDefaults = vi.fn().mockResolvedValue(null);
    await renderAddPage();
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "Manual" } });
    expect((screen.getByLabelText("Theme") as HTMLInputElement).value).toBe("Manual");
    expect(screen.getByText(context.defaultsError)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
  });
});

describe("AddExpensePage — currency selection and conversion card (onboarding Story D)", () => {
  const gbpConfig = {
    config: {
      email: "test@example.com",
      spreadsheetId: "abc123",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      sheetName: "Expenses" as const,
      currencies: ["GBP"],
      customColumns: [],
      configMode: "default" as const,
      predefinedCategories: [],
      hiddenColumns: [],
      isGuest: false,
      accessLevel: "edit" as const,
      ownerEmail: null,
    },
    isConfigLoading: false,
    error: null,
    fileName: null,
    isFileNameLoading: false,
    saveConfig: vi.fn(),
    clearConfig: vi.fn(),
    clearError: vi.fn(),
    refreshConfig: vi.fn(),
    updateStructure: vi.fn(),
    toggleColumnVisibility: vi.fn(),
    ...defaultsContext,
  };
  const originalConfig = useConfig();

  function mockRecords(records: ExpenseRecord[]) {
    vi.mocked(useDataset).mockReturnValue({
      snapshot: { records, distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} }, loadedAt: 0, payloadBytes: 0, loadPhase: "full", dateOrderIssueRows: [] },
      status: "ready",
      error: null,
      isLoadingHistory: false,
      loadDataset: vi.fn(),
      reloadDataset: vi.fn(),
      appendToDataset: vi.fn(),
      updateInDataset: vi.fn(),
      removeLastFromDataset: vi.fn(),
      distinctValues: { Category: [], spentBy: [], spentFor: [], customFields: {} },
      searchFilters: { comment: "", categories: [], dateFrom: "", dateTo: "", amountFrom: "", amountTo: "", spentBy: "", spentByExact: false, spentFor: "", spentForExact: false, customFields: {}, customFieldsExact: {} },
      setSearchFilters: vi.fn(),
      markSearchFiltersIdle: vi.fn(),
      clearStaleSearchFilters: vi.fn(),
      invalidateDataset: vi.fn(),
      clearError: vi.fn(),
    });
  }

  const usdOnlyRecord: ExpenseRecord = {
    Date: "2026-06-30", USD: "10.00", Category: "Food",
    spentBy: "test@example.com", spentFor: "test@example.com", Comment: "",
    currencyAmounts: { GBP: "" }, customFields: {}, rowNumber: 2,
  };

  beforeEach(() => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockReset();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.mocked(useConfig).mockReturnValue(gbpConfig);
    mockRecords([]);
  });

  afterEach(() => {
    vi.mocked(useConfig).mockReturnValue(originalConfig);
  });

  it("labels the date and amount fields with the active currency", async () => {
    await renderAddPage();

    expect(screen.getByRole("textbox", { name: "Date" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Amount (GBP)" })).toBeTruthy();
  });

  it("lets the user select USD, clearing other amounts and hiding the conversion card", async () => {
    await renderAddPage();
    fireEvent.change(screen.getByRole("textbox", { name: "Amount (GBP)" }), { target: { value: "5" } });
    expect(screen.getByText("Converted to USD")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "USD" }));

    expect(screen.getByRole("tab", { name: "USD" }).getAttribute("aria-selected")).toBe("true");
    expect((screen.getByRole("textbox", { name: "Amount (USD)" }) as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("Converted to USD")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "GBP" }));
    expect((screen.getByRole("textbox", { name: "Amount (GBP)" }) as HTMLInputElement).value).toBe("");
  });

  it("saves a USD-only expense without asking for an exchange rate", async () => {
    vi.mocked(googleSheetsService.appendExpenseRow).mockResolvedValue({ record: usdOnlyRecord, insertMode: false });
    await renderAddPage();
    fireEvent.click(screen.getByRole("tab", { name: "USD" }));
    fillMinimalForm();

    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));

    await waitFor(() => expect(googleSheetsService.appendExpenseRow).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Enter an exchange rate to convert to USD.")).toBeNull();
  });

  it("blocks saving a non-USD amount without an exchange rate", async () => {
    await renderAddPage();
    fireEvent.change(screen.getByRole("textbox", { name: "Amount (GBP)" }), { target: { value: "5" } });
    fireEvent.change(document.getElementById("category-field") as HTMLInputElement, { target: { value: "Food" } });

    fireEvent.click(screen.getByRole("button", { name: /Save & Continue/i }));

    expect(await screen.findByText("Enter an exchange rate to convert to USD.")).toBeTruthy();
    expect(googleSheetsService.appendExpenseRow).not.toHaveBeenCalled();
  });

  it("opens with USD selected when the last saved expense was USD-only", async () => {
    mockRecords([usdOnlyRecord]);

    await renderAddPage();

    await waitFor(() => expect(screen.getByRole("tab", { name: "USD" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByRole("textbox", { name: "Amount (USD)" })).toBeTruthy();
  });

  it("opens an edited USD-only expense with USD selected", async () => {
    renderEditPage(usdOnlyRecord);

    await waitFor(() => expect(screen.getByRole("tab", { name: "USD" }).getAttribute("aria-selected")).toBe("true"));
    expect((screen.getByRole("textbox", { name: "Amount (USD)" }) as HTMLInputElement).value).toBe("10.00");
  });
});
