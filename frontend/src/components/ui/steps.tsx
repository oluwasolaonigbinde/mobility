import { PortalIcon } from "@/components/brand/portal-icon";
import { cx } from "@/lib/cx";

export interface StepItem {
  key: string;
  title: string;
  done?: boolean;
  current?: boolean;
}

/** Numbered steps in one row, ticked once done. A phone shows only the current step's name. */
export function Steps({ label, items }: { label: string; items: StepItem[] }) {
  const current = items.findIndex((item) => item.current);
  return (
    <nav aria-label={current < 0 ? label : `${label}: step ${current + 1} of ${items.length}`}>
      <ol className="flex items-center gap-2 sm:gap-3">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <li
              key={item.key}
              aria-current={item.current ? "step" : undefined}
              className={cx("flex items-center gap-2 sm:gap-3", !last && "flex-1")}
            >
              <span
                aria-hidden
                className={cx(
                  "flex size-8 shrink-0 items-center justify-center rounded-full border text-sm font-semibold",
                  item.current
                    ? "border-amber bg-amber text-accent-ink"
                    : item.done
                      ? "border-amber text-amber"
                      : "border-edge-strong text-muted",
                )}
              >
                {item.done ? <PortalIcon name="check" className="size-4" /> : index + 1}
              </span>
              <span
                className={cx(
                  "text-sm",
                  item.current
                    ? "text-ink font-semibold whitespace-nowrap"
                    : "text-muted sr-only sm:not-sr-only",
                )}
              >
                {item.title}
                {item.done ? <span className="sr-only">, done</span> : null}
              </span>
              {last ? null : <span aria-hidden className="bg-edge h-px min-w-4 flex-1" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
