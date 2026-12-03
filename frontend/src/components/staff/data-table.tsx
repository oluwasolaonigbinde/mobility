import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { AutoApplyForm } from "./auto-apply-form";

export interface Column<Row> {
  key: string;
  header: string;
  align?: "start" | "end";
  /** A sort control renders only when the page can sort by this column. */
  sortHref?: string;
  sorted?: "ascending" | "descending";
  cell: (row: Row) => ReactNode;
}

/** A real table; under 640 px each row stacks as label and value pairs, or one line. */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  empty,
  stack = "labels",
}: {
  caption: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  empty: ReactNode;
  /** On a phone: label beside each value, or one compact line per row. */
  stack?: "labels" | "compact";
}) {
  if (!rows.length) return <>{empty}</>;
  return (
    <table className="staff-table" data-stack={stack}>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col" data-align={column.align} aria-sort={column.sorted}>
              {column.sortHref ? (
                <Link href={column.sortHref} className="staff-sort">
                  {column.header}
                  <PortalIcon name="chevrons" className="size-3.5" />
                </Link>
              ) : (
                column.header
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)}>
            {columns.map((column, index) => (
              <td
                key={column.key}
                data-align={column.align}
                data-label={index === 0 ? undefined : column.header}
              >
                <div>{column.cell(row)}</div>
              </td>
            ))}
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
}

/** A GET filter form over a table; paging stays with the page's pagination. */
export function TableToolbar({
  label,
  q,
  searchLabel = "Search",
  filters = [],
  dateRange,
  clearHref,
  hidden = {},
  autoApply = false,
}: {
  label: string;
  q?: string;
  searchLabel?: string;
  filters?: ToolbarFilter[];
  dateRange?: { from?: string; to?: string; fromLabel?: string; toLabel?: string };
  /** Shown only while a filter is set. */
  clearHref?: string;
  hidden?: Record<string, string>;
  /** Apply each change at once instead of waiting for Search. */
  autoApply?: boolean;
}) {
  const fields = (
    <>
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {q !== undefined ? (
        <label>
          {searchLabel}
          <input name="q" type="search" defaultValue={q} maxLength={120} autoComplete="off" />
        </label>
      ) : null}
      {filters.map((filter) => (
        <label key={filter.name}>
          {filter.label}
          <select
            name={filter.name}
            defaultValue={filter.value ?? ""}
            // Named by its label alone; wrapped in the label, it would also take every option.
            aria-label={filter.label}
          >
            {filter.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {dateRange ? (
        <>
          <label>
            {dateRange.fromLabel ?? "From"}
            <input name="from" type="date" defaultValue={dateRange.from} />
          </label>
          <label>
            {dateRange.toLabel ?? "To"}
            <input name="to" type="date" defaultValue={dateRange.to} />
          </label>
        </>
      ) : null}
      {autoApply && !clearHref ? null : (
        <div className="staff-toolbar-actions">
          {autoApply ? null : (
            <button type="submit" className="staff-btn staff-btn-secondary">
              Search
            </button>
          )}
          {clearHref ? (
            <Link href={clearHref} className="staff-link px-2">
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
