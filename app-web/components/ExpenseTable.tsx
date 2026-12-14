import { useMemo, useRef, useEffect, useState, type JSX } from "react";
import {
  ShoppingCart,
  Bus,
  Utensils,
  Home,
  Heart,
  Briefcase,
  Zap,
  Receipt,
  Fuel,
  Shirt,
  GraduationCap,
  Plane,
  Gift,
  Dumbbell,
  Pill,
  Trash2,
  Pencil,
  Check,
  Lock,
  Repeat2,
  Plus,
} from "lucide-react";
import { ExpenseRecord } from "../types/expense";
import { COMMENT_PREVIEW_LENGTH, getCustomColumnLabel, groupByDate, hasDetails } from "../utils/expenseTable";
import { DayTotal } from "../utils/currencyTotals";
import { FormattedAmount } from "./FormattedAmount";
import { Highlight } from "./Highlight";
import { getCommentPreviewWindow } from "../utils/highlight";
import { LucideProps } from "lucide-react";

interface ExpenseTableProps {
  records: ExpenseRecord[];
  emptyMessage?: string;
  /** All currency columns in the sheet (active + archived). */
  sheetCurrencies?: string[];
  /** User's currently active currencies. */
  activeCurrencies?: string[];
  /** User's active custom column names. */
  customColumns?: string[];
  /** Row number of the record that may be deleted (last record). */
  lastRecordRowNumber?: number;
  /** Called when the user requests deletion of a record. */
  onDeleteRequest?: (record: ExpenseRecord) => void;
  /** Called when the user requests editing of a record. */
  onEditRequest?: (record: ExpenseRecord) => void;
  /** Row number of a record to auto-open and scroll to (Back or Save from Edit). */
  highlightedRowNumber?: number | null;
  /** Row number of a record that was just successfully saved (shows badge). */
  savedRowNumber?: number | null;
  /** Called when the user requests repeating a record. */
  onRepeatRequest?: (record: ExpenseRecord) => void;
  /** Called when the user wants to add a new expense for a specific date. */
  onAddForDate?: (date: string) => void;
  /** When true, Edit and Delete controls are locked for View-only guests. */
  isViewOnly?: boolean;
  /** Per-day USD/dual-currency totals, keyed by date group key. Omitted when totals should not be shown (e.g. filtered views). */
  dayTotals?: Map<string, DayTotal>;
  /** Quick-search words to highlight in the visible card text (omit when not searching). */
  highlightTokens?: string[];
}

type LucideIcon = React.ForwardRefExoticComponent<Omit<LucideProps, "ref"> & React.RefAttributes<SVGSVGElement>>;

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  groceries: ShoppingCart,
  food: Utensils,
  restaurant: Utensils,
  dining: Utensils,
  transport: Bus,
  taxi: Bus,
  uber: Bus,
  home: Home,
  rent: Home,
  utilities: Zap,
  health: Heart,
  medical: Pill,
  pharmacy: Pill,
  work: Briefcase,
  fuel: Fuel,
  gas: Fuel,
  clothing: Shirt,
  clothes: Shirt,
  education: GraduationCap,
  travel: Plane,
  gift: Gift,
  gifts: Gift,
  sport: Dumbbell,
  gym: Dumbbell,
  fitness: Dumbbell,
};

function getCategoryIcon(category: string): LucideIcon {
  const lower = category.toLowerCase();
  for (const [key, Icon] of Object.entries(CATEGORY_ICONS)) {
    if (lower.includes(key)) return Icon;
  }
  return Receipt;
}

function formatGroupDate(dateStr: string): string {
  const normalized = dateStr.trim();
  return normalized || "Unknown";
}

function getCommentPreview(record: ExpenseRecord, tokens?: string[]): string {
  return getCommentPreviewWindow(record.Comment, tokens ?? [], COMMENT_PREVIEW_LENGTH);
}

function parseAmountValue(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const num = Number.parseFloat(raw.trim().replace(/^\$/, "").replaceAll(",", ""));
  return Number.isNaN(num) ? null : num;
}

function renderCardAmount(record: ExpenseRecord, sheetCurrencies: string[]): React.ReactNode {
  for (const code of sheetCurrencies) {
    const val = record.currencyAmounts?.[code];
    if (val?.trim()) {
      const localNum = parseAmountValue(val);
      const usdNum = parseAmountValue(record.USD);
      const localPart = localNum !== null
        ? <FormattedAmount prefix={`${code} `} value={localNum} />
        : `${code} ${val.trim()}`;
      if (usdNum !== null) {
        return <>{localPart}{" / "}<FormattedAmount prefix="$" value={usdNum} /></>;
      }
      return localPart;
    }
  }
  const usdNum = parseAmountValue(record.USD);
  if (usdNum !== null) return <FormattedAmount prefix="$" value={usdNum} />;
  return "\u2014";
}

export interface ExpenseCardProps {
  record: ExpenseRecord;
  sheetCurrencies: string[];
  customColumns: string[];
  isLastRecord?: boolean;
  onDeleteRequest?: (record: ExpenseRecord) => void;
  onEditRequest?: (record: ExpenseRecord) => void;
  onRepeatRequest?: (record: ExpenseRecord) => void;
  isHighlighted?: boolean;
  isSaved?: boolean;
  isViewOnly?: boolean;
  highlightTokens?: string[];
}

export function ExpenseCard({ record, sheetCurrencies, customColumns, isLastRecord, onDeleteRequest, onEditRequest, onRepeatRequest, isHighlighted, isSaved, isViewOnly, highlightTokens }: ExpenseCardProps): JSX.Element {
  const [isOpen, setIsOpen] = useState(isHighlighted ?? false);
  const cardRef = useRef<HTMLDivElement>(null);
  const Icon = getCategoryIcon(record.Category);
  const cardHasDetails = hasDetails(record, customColumns) || (isLastRecord && !!onDeleteRequest) || !!onEditRequest || (!!onRepeatRequest && !isViewOnly);
  const preview = getCommentPreview(record, highlightTokens);

  useEffect(() => {
    if (isHighlighted) {
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [isHighlighted]);

  return (
    <div
      ref={cardRef}
      className={`expense-card${cardHasDetails ? " expense-card--interactive" : ""}`}
      onClick={() => { if (cardHasDetails && !window.getSelection()?.toString()) setIsOpen((prev) => !prev); }}
    >
      <div className="expense-card-icon">
        <Icon size={18} />
      </div>
      <div className="expense-card-body">
        <div className="expense-card-top">
          <span className="expense-card-category">
            <Highlight text={record.Category} tokens={highlightTokens} />
            {record.spentBy ? (
              <span className="expense-card-who"><Highlight text={record.spentBy} tokens={highlightTokens} /></span>
            ) : null}
          </span>
          <span className="expense-card-amount">{renderCardAmount(record, sheetCurrencies)}</span>
        </div>
        {!isOpen && preview ? (
          <div className="expense-card-bottom">
            <span className="expense-card-comment"><Highlight text={preview} tokens={highlightTokens} /></span>
          </div>
        ) : null}
        {isOpen ? (
          <div className="expense-card-expanded">
            {record.spentFor.trim() ? (
              <div className="expense-card-expanded-row">
                <span className="expense-card-expanded-label">Spent For:</span>
                <span><Highlight text={record.spentFor} tokens={highlightTokens} /></span>
              </div>
            ) : null}
            {record.Comment.trim() ? (
              <div className="expense-card-expanded-row">
                <span className="expense-card-expanded-label">Comment:</span>
                <span className="expense-comment-text"><Highlight text={record.Comment} tokens={highlightTokens} /></span>
              </div>
            ) : null}
            {customColumns.map((col) => {
              const val = record.customFields?.[col]?.trim();
              if (!val) return null;
              return (
                <div key={col} className="expense-card-expanded-row">
                  <span className="expense-card-expanded-label">{getCustomColumnLabel(col)}:</span>
                  <span><Highlight text={val} tokens={highlightTokens} /></span>
                </div>
              );
            })}
            {(onEditRequest || (isLastRecord && onDeleteRequest) || (!!onRepeatRequest && !isViewOnly)) ? (
              <div className="expense-card-actions">
                {isSaved ? (
                  <span className="expense-saved-badge">
                    <Check size={11} aria-hidden />
                    Saved
                  </span>
                ) : null}
                {onRepeatRequest && !isViewOnly ? (
                  <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    aria-label="Repeat this expense"
                    onClick={(e) => { e.stopPropagation(); onRepeatRequest(record); }}
                  >
                    <Repeat2 size={14} aria-hidden />
                    Repeat
                  </button>
                ) : null}
                {onEditRequest ? (
                  isViewOnly ? (
                    <button
                      className="btn btn-secondary btn-sm btn--locked"
                      type="button"
                      aria-label="Edit this expense"
                      aria-disabled="true"
                      onClick={(e) => { e.stopPropagation(); alert("You don't have permission for this action. Contact the setup owner to request access."); }}
                    >
                      <Lock size={14} aria-hidden />
                      Edit
                    </button>
                  ) : (
                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      aria-label="Edit this expense"
                      onClick={(e) => { e.stopPropagation(); onEditRequest(record); }}
                    >
                      <Pencil size={14} aria-hidden />
                      Edit
                    </button>
                  )
                ) : null}
                {isLastRecord && onDeleteRequest ? (
                  isViewOnly ? (
                    <button
                      className="btn btn-danger btn-sm btn--locked"
                      type="button"
                      aria-label="Delete this expense"
                      aria-disabled="true"
                      onClick={(e) => { e.stopPropagation(); alert("You don't have permission for this action. Contact the setup owner to request access."); }}
                    >
                      <Lock size={14} aria-hidden />
                      Delete
                    </button>
                  ) : (
                    <button
                      className="btn btn-danger btn-sm"
                      type="button"
                      aria-label="Delete this expense"
                      onClick={(e) => { e.stopPropagation(); onDeleteRequest(record); }}
                    >
                      <Trash2 size={14} aria-hidden />
                      Delete
                    </button>
                  )
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ExpenseTable({
  records,
  emptyMessage = "No records found.",
  sheetCurrencies = [],
  activeCurrencies = [],
  customColumns = [],
  lastRecordRowNumber,
  onDeleteRequest,
  onEditRequest,
  onRepeatRequest,
  onAddForDate,
  highlightedRowNumber,
  savedRowNumber,
  isViewOnly,
  dayTotals,
  highlightTokens,
}: ExpenseTableProps): JSX.Element {
  const groups = useMemo(() => groupByDate(records), [records]);

  if (records.length === 0) {
    return (
      <div className="expense-empty">
        <Receipt size={40} className="expense-empty-icon" />
        <p>{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div>
      {groups.map((group) => {
        const dayTotal = dayTotals?.get(group.date);
        return (
        <div key={group.date} className="expense-date-group">
          <div className="expense-date-header">
            <span className="expense-date-left">
              <span>{formatGroupDate(group.date)}</span>
              {onAddForDate ? (
                <button
                  className="btn btn-secondary btn-inline expense-date-add-button"
                  type="button"
                  aria-label="Add the expense for this date"
                  title="Add the expense for this date"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddForDate(group.date);
                  }}
                >
                  + Add
                </button>
              ) : null}
            </span>
            {dayTotal ? (
              <span className="expense-date-totals">
                {dayTotal.dualCurrency ? (
                  <span className="expense-date-badge expense-date-badge--secondary">
                    <FormattedAmount prefix={`${dayTotal.dualCurrency.code} `} value={dayTotal.dualCurrency.amount} />
                  </span>
                ) : null}
                <span className="expense-date-badge">
                  <FormattedAmount prefix="$" value={dayTotal.usdTotal} />
                </span>
              </span>
            ) : null}
          </div>
          {group.records.map((record) => (
            <ExpenseCard
              key={record.rowNumber}
              record={record}
              sheetCurrencies={sheetCurrencies}
              customColumns={customColumns}
              isLastRecord={record.rowNumber === lastRecordRowNumber}
              onDeleteRequest={onDeleteRequest}
              onEditRequest={onEditRequest}
              onRepeatRequest={onRepeatRequest}
              isHighlighted={record.rowNumber === highlightedRowNumber}
              isSaved={record.rowNumber === savedRowNumber}
              isViewOnly={isViewOnly}
              highlightTokens={highlightTokens}
            />
          ))}
        </div>
        );
      })}
    </div>
  );
}
