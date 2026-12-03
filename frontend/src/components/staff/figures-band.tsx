import type { ReactNode } from "react";

export interface Figure {
  label: string;
  /** undefined means the figure could not be read: shown as "Unavailable", never 0. */
  value: ReactNode | undefined;
  note?: ReactNode;
}

/** One ruled strip of figures separated by hairlines. */
export function FiguresBand({ label, figures }: { label: string; figures: Figure[] }) {
  return (
    <section aria-label={label} className="staff-surface">
      <dl className="staff-figures" data-count={figures.length}>
        {figures.map((figure) => (
          <div key={figure.label} className="staff-figure">
            <dt>{figure.label}</dt>
            {figure.value === undefined || figure.value === null ? (
              <dd className="staff-figure-value" data-unavailable>
                Unavailable
              </dd>
            ) : (
              <dd className="staff-figure-value" data-figure>
                {figure.value}
              </dd>
            )}
            {figure.note && figure.value !== undefined && figure.value !== null ? (
              <dd className="staff-figure-note">{figure.note}</dd>
            ) : null}
          </div>
        ))}
      </dl>
    </section>
  );
}
