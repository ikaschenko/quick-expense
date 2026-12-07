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

/** True once strictly more than `ttlMs` has passed since `touchedAt`. A clock moving backwards is never stale. */
export function isFilterStale(touchedAt: number, now: number, ttlMs: number): boolean {
  return now - touchedAt > ttlMs;
}
