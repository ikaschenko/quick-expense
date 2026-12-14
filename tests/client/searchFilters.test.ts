import { emptySearchFilters, isAnyFilterActive, isClearingChange, isFilterStale } from "../../app-web/utils/searchFilters";

describe("isClearingChange", () => {
  it.each([
    ["comment", { comment: "tea" }],
    ["dateFrom", { dateFrom: "2026-01-01" }],
    ["amountTo", { amountTo: "5" }],
    ["spentFor", { spentFor: "Ann" }],
    ["categories", { categories: ["Misc"] }],
    ["custom field", { customFields: { Notes: "x" } }],
  ])("should be true when %s goes from a value to empty", (_label, patch) => {
    expect(isClearingChange({ ...emptySearchFilters, ...patch }, emptySearchFilters)).toBe(true);
  });

  it.each([
    ["typing into an empty field", emptySearchFilters, { ...emptySearchFilters, comment: "t" }],
    ["editing a non-empty field", { ...emptySearchFilters, comment: "te" }, { ...emptySearchFilters, comment: "t" }],
    ["removing one of several categories", { ...emptySearchFilters, categories: ["A", "B"] }, { ...emptySearchFilters, categories: ["A"] }],
    ["nothing changing", emptySearchFilters, emptySearchFilters],
  ])("should be false when %s", (_label, prev, next) => {
    expect(isClearingChange(prev, next)).toBe(false);
  });
});

describe("isFilterStale", () => {
  const ttl = 1000;

  it.each([
    ["just under the TTL", 999, false],
    ["exactly at the TTL", 1000, false],
    ["just over the TTL", 1001, true],
    ["clock moved backwards", -5000, false],
  ])("should return the right result when %s", (_label, elapsed, expected) => {
    expect(isFilterStale(10_000, 10_000 + elapsed, ttl)).toBe(expected);
  });
});

describe("isAnyFilterActive", () => {
  it("should be false for empty filters", () => {
    expect(isAnyFilterActive(emptySearchFilters)).toBe(false);
  });

  it.each([
    ["comment", { comment: "tea" }],
    ["categories", { categories: ["Misc"] }],
    ["dateFrom", { dateFrom: "2026-01-01" }],
    ["amountTo", { amountTo: "5" }],
    ["spentBy", { spentBy: "Ann" }],
    ["custom field", { customFields: { Notes: "x" } }],
  ])("should be true when %s is set", (_label, patch) => {
    expect(isAnyFilterActive({ ...emptySearchFilters, ...patch })).toBe(true);
  });

  it("should ignore empty custom field values", () => {
    expect(isAnyFilterActive({ ...emptySearchFilters, customFields: { Notes: "" } })).toBe(false);
  });
});
