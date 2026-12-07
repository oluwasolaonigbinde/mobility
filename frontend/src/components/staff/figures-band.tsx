import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

export interface Figure {
  label: string;
  /** undefined means the figure could not be read: shown as "Unavailable", never 0. */
  value: ReactNode | undefined;
  note?: ReactNode;
  /** The list whose rows are exactly what the figure counts; the whole tile then opens it. */
  href?: string;
}

/**
 * One ruled strip of figures separated by hairlines. With `phone="list"` a phone shows
 * them as a compact list, each label beside its amount, instead of stacked blocks.
 */
export function FiguresBand({
  label,
  figures,
  phone,
}: {
  label: string;
  figures: Figure[];
  phone?: "list";
}) {
  return (
    <section aria-label={label} className="staff-surface">
      <dl className="staff-figures" data-count={figures.length} data-phone={phone}>
        {figures.map((figure) => {
          const read = figure.value !== undefined && figure.value !== null;
          // An unreadable figure opens nothing: there is no number to check against the list.
          const link = read && figure.href ? figure.href : undefined;
          return (
            <div key={figure.label} className="staff-figure" data-link={link ? "" : undefined}>
              <dt>{figure.label}</dt>
              {!read ? (
                <dd className="staff-figure-value" data-unavailable>
                  Unavailable
                </dd>
              ) : (
                <dd className="staff-figure-value" data-figure>
                  {link ? (
                    <Link href={link}>
                      {figure.value}
                      <PortalIcon name="arrow" />
                    </Link>
                  ) : (
                    figure.value
                  )}
                </dd>
              )}
              {figure.note && read ? <dd className="staff-figure-note">{figure.note}</dd> : null}
            </div>
          );
        })}
      </dl>
    </section>
  );
}
