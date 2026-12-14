import { SearchFilters } from "../types/expense";

export const emptySearchFilters: SearchFilters = {
  comment: "",
  categories: [],
  dateFrom: "",
  dateTo: "",
  amountFrom: "",
  amountTo: "",
  spentBy: "",
  spentByExact: false,
  spentFor: "",
  spentForExact: false,
  customFields: {},
  customFieldsExact: {},
};

export function isAnyFilterActive(f: SearchFilters): boolean {
  return (
    f.comment !== "" ||
    f.categories.length > 0 ||
    f.dateFrom !== "" ||
    f.dateTo !== "" ||
    f.amountFrom !== "" ||
    f.amountTo !== "" ||
    f.spentBy !== "" ||
    f.spentFor !== "" ||
    Object.values(f.customFields).some((v) => v !== "")
  );
}

/** True when any single filter field went from a value to empty — such changes are applied without debounce. */
export function isClearingChange(prev: SearchFilters, next: SearchFilters): boolean {
  const scalars = ["comment", "dateFrom", "dateTo", "amountFrom", "amountTo", "spentBy", "spentFor"] as const;
  return (
    scalars.some((key) => prev[key] !== "" && next[key] === "") ||
    (prev.categories.length > 0 && next.categories.length === 0) ||
    Object.entries(prev.customFields).some(([col, value]) => value !== "" && (next.customFields[col] ?? "") === "")
  );
}

/** True once strictly more than `ttlMs` has passed since `touchedAt`. A clock moving backwards is never stale. */
export function isFilterStale(touchedAt: number, now: number, ttlMs: number): boolean {
  return now - touchedAt > ttlMs;
}
