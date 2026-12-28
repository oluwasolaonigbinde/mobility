import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { AutoApplyForm } from "./auto-apply-form";
import { MarkedRow } from "./marked-row";
import { ToolbarMore } from "./toolbar-more";

export interface Column<Row> {
  key: string;
  header: string;
  /** Shown in the header cell instead of the text (a select-all box); the text still names it. */
  headerContent?: ReactNode;
  align?: "start" | "end";
  /** A sort control renders only when the page can sort by this column. */
  sortHref?: string;
  sorted?: "ascending" | "descending";
  cell: (row: Row) => ReactNode;
  /**
   * Grey lines under the cell, one fact each; empty ones are left out. On a phone the lines
   * of the "amount" cell take a full line of their own under the name.
   */
  notes?: (row: Row) => ReactNode[];
  /**
   * Its place in a two-line phone row (`stack="rows"`): the name leads the first line (the
   * first column unless another says "lead"), a tick box sits before it, the amount right
   * of it, and the action ends the second line after the other facts. Columns keyed
   * "amount" and "action" or "actions" take their places without saying so.
   */
  phone?: "lead" | "pick" | "amount" | "action";
}

const isAction = <Row,>(column: Column<Row>) =>
  column.phone === "action" || column.key === "action" || column.key === "actions";
const part = <Row,>(column: Column<Row>, index: number, columns: Column<Row>[]) =>
  column.phone ??
  (isAction(column)
    ? "action"
    : column.key === "amount"
      ? "amount"
      : index === 0 && !columns.some((other) => other.phone === "lead")
        ? "lead"
        : "fact");
const nothing = (value: ReactNode) => value === null || value === undefined || value === false;

/**
 * A real table. Under 640 px each row stacks as label and value pairs, as one line, or as
 * two lines (name and amount, then the other facts and the action). Action columns come
 * last; one no row uses is left out.
 */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  empty,
  stack = "labels",
  marked,
}: {
  caption: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  empty: ReactNode;
  /** On a phone: label beside each value, one compact line, or a two-line row. */
  stack?: "labels" | "compact" | "rows";
  /** The row the person came to see (a link that named it): marked, and scrolled to on arrival. */
  marked?: (row: Row) => boolean;
}) {
  if (!rows.length) return <>{empty}</>;
  const shown = columns.filter(
    (column) => !isAction(column) || rows.some((row) => !nothing(column.cell(row))),
  );
  // The action always comes last, whatever order the page lists its columns in.
  const used = [
    ...shown.filter((column) => !isAction(column)),
    ...shown.filter((column) => isAction(column)),
  ];
  const found = marked && rows.find(marked);
  return (
    <table className="staff-table" data-stack={stack}>
      <caption className="sr-only">
        {caption}
        {found ? <MarkedRow key={rowKey(found)} /> : null}
      </caption>
      <thead>
        <tr>
          {used.map((column) => (
            <th key={column.key} scope="col" data-align={column.align} aria-sort={column.sorted}>
              {column.sortHref ? (
                <Link href={column.sortHref} className="staff-sort">
                  {column.header}
                  <PortalIcon name="chevrons" className="size-3.5" />
                </Link>
              ) : (
                (column.headerContent ?? column.header)
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} data-marked={marked?.(row) ? "" : undefined}>
            {used.map((column, index) => {
              const notes = column.notes?.(row).filter(Boolean) ?? [];
              return (
                <td
                  key={column.key}
                  data-align={column.align}
                  data-label={index === 0 ? undefined : column.header}
                  data-part={stack === "rows" ? part(column, index, used) : undefined}
                  data-notes={notes.length ? "" : undefined}
                >
                  <div>{column.cell(row)}</div>
                  {notes.length ? (
                    <div className="staff-cell-notes">
                      {notes.map((note, at) => (
                        <span key={at} className="staff-sub">
                          {note}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface ToolbarFilter {
  name: string;
  label: string;
  value?: string;
  options: { value: string; label: string }[];
  /** On a phone, kept behind the "Filters" toggle. */
  phone?: "more";
  /**
   * Its longest choice would push the other filters onto a second line: on a wide screen the
   * box stays 9rem wide, and the open list shows each choice whole.
   */
  narrow?: boolean;
}

/** A GET filter form over a table; paging stays with the page's pagination. */
export function TableToolbar({
  label,
  q,
  searchLabel = "Search",
  placeholder,
  filters = [],
  dateRange,
  clearHref,
  hidden = {},
  autoApply = false,
}: {
  label: string;
  q?: string;
  searchLabel?: string;
  /** What the search field looks through, when its label alone doesn't say. */
  placeholder?: string;
  filters?: ToolbarFilter[];
  /** On a phone the dates stay behind the "Filters" toggle. */
  dateRange?: { from?: string; to?: string };
  /** Shown only while a filter is set. */
  clearHref?: string;
  hidden?: Record<string, string>;
  /** Apply each change at once instead of waiting for Search. */
  autoApply?: boolean;
}) {
  const select = (filter: ToolbarFilter) => (
    <label key={filter.name}>
      {filter.label}
      <select
        name={filter.name}
        defaultValue={filter.value ?? ""}
        // Named by its label alone; wrapped in the label, it would also take every option.
        aria-label={filter.label}
        className={filter.narrow ? "staff-toolbar-narrow" : undefined}
      >
        {filter.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
  const fields = (
    <>
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {q !== undefined ? (
        <label>
          <span className="sr-only">{searchLabel}</span>
          <input
            name="q"
            type="search"
            defaultValue={q}
            maxLength={120}
            autoComplete="off"
            placeholder={placeholder ?? searchLabel}
          />
        </label>
      ) : null}
      {filters.filter((filter) => !filter.phone).map(select)}
      {dateRange || filters.some((filter) => filter.phone) ? (
        <ToolbarMore
          set={Boolean(
            dateRange?.from ||
            dateRange?.to ||
            filters.some((filter) => filter.phone && filter.value),
          )}
        >
          {filters.filter((filter) => filter.phone).map(select)}
          {dateRange ? (
            <div className="staff-toolbar-dates">
              <label>
                From
                <input name="from" type="date" defaultValue={dateRange.from} />
              </label>
              <label>
                To
                <input name="to" type="date" defaultValue={dateRange.to} />
              </label>
            </div>
          ) : null}
        </ToolbarMore>
      ) : null}
      {autoApply && q === undefined && !clearHref ? null : (
        <div className="staff-toolbar-actions">
          {/* Dropdowns apply at once; a typed search still needs its button (or Enter). */}
          {autoApply && q === undefined ? null : (
            <button type="submit" className="staff-btn staff-btn-secondary">
              Search
            </button>
          )}
          {clearHref ? (
            <Link href={clearHref} className="staff-link staff-toolbar-clear">
              Clear
            </Link>
          ) : null}
        </div>
      )}
    </>
  );
  return autoApply ? (
    <AutoApplyForm label={label}>{fields}</AutoApplyForm>
  ) : (
    <form role="search" aria-label={label} className="staff-toolbar">
      {fields}
    </form>
  );
}
