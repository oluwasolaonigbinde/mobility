import { StatusChip } from "@/components/ui/status-chip";
import { cx } from "@/lib/cx";
import { formatCount, formatDate } from "@/lib/format";
import type { ReactNode } from "react";
import type { PerformanceDay } from "@/lib/advertiser/performance";
export function Trend({ value }: { value: number | null }) {
  if (value === null) return null;
  const down = value < 0;
  const percent = Math.abs(value).toFixed(0);
  return (
    <span className={down ? "text-muted text-xs" : "text-green text-xs"}>
      <span aria-hidden="true">
        {down ? "↓" : "↑"} {percent}%
      </span>
      <span className="sr-only">
        {down ? "Down" : "Up"} {percent} percent on the 7 days before
      </span>
    </span>
  );
}

function Figure({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: ReactNode;
}) {
  return (
    <div>
      <dt className="text-muted text-sm">{label}</dt>
      <dd className="font-display text-2xl font-semibold">{value}</dd>
      {children}
    </div>
  );
}

export function PerformanceCard({
  estimatedViews,
  distance,
  tripsChecked,
  tripsPassed,
  cars,
  days,
  viewChange,
  distanceChange,
  windowLabel,
  dailyMessage,
  unavailable = false,
  retryHref,
  compact = false,
}: {
  estimatedViews: string | null;
  distance: string | null;
  tripsChecked: number | null;
  tripsPassed: number | null;
  /** Cars on the road now; left out for a campaign that has ended, which has none live. */
  cars?: number | null;
  days: PerformanceDay[] | null;
  viewChange: number | null;
  distanceChange: number | null;
  windowLabel: string;
  dailyMessage: string | null;
  unavailable?: boolean;
  /** The page to load again when figures are missing. */
  retryHref: string;
  compact?: boolean;
}) {
  const maximum = Math.max(1, ...(days ?? []).map((d) => Number(d.estimated_impressions)));
  const rawStep = maximum / 3;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = Math.max(1, [1, 2, 5, 10].find((n) => n * magnitude >= rawStep)! * magnitude);
  const ceiling = Math.ceil(maximum / step) * step;
  const ticks = Array.from({ length: Math.round(ceiling / step) + 1 }, (_, i) => i * step);
  const x = (i: number) => ((i + 0.5) / (days?.length ?? 1)) * 100;
  const y = (value: number) => 92 - (value / ceiling) * 84;
  const points = (days ?? [])
    .map((d, i) => `${x(i)},${y(Number(d.estimated_impressions))}`)
    .join(" ");
  const axisLabel = (value: number) =>
    value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
  const dateLabel = (date: string, index: number) => {
    const value = new Date(`${date}T12:00:00Z`);
    return index === 0 || value.getUTCDate() === 1
      ? new Intl.DateTimeFormat("en-GB", {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }).format(value)
      : String(value.getUTCDate());
  };
  return (
    <section
      aria-label="Campaign performance"
      className={compact ? "min-w-0 p-4 md:p-5" : "min-w-0 p-5 md:p-6"}
    >
      {compact ? (
        <p className="text-muted mb-4 text-sm">{windowLabel}</p>
      ) : (
        <header className="mb-4 flex items-center justify-between gap-2">
          <h2 className="font-display min-w-0 text-base font-semibold sm:text-lg">
            Campaign performance
          </h2>
          <StatusChip className="shrink-0 whitespace-nowrap">{windowLabel}</StatusChip>
        </header>
      )}
      <dl
        className={cx(
          "grid grid-cols-2 gap-4",
          cars === undefined ? "lg:grid-cols-4" : "sm:grid-cols-3",
          compact && "lg:grid-cols-5",
        )}
      >
        <Figure label="Estimated views" value={formatCount(estimatedViews)}>
          <Trend value={viewChange} />
          {estimatedViews === null ? null : (
            <p className="text-muted text-xs">An estimate, not a count of people</p>
          )}
        </Figure>
        <Figure
          label="Distance driven"
          value={distance === null ? "—" : `${formatCount(Number(distance) / 1000)} km`}
        >
          <Trend value={distanceChange} />
        </Figure>
        <Figure label="Trips checked" value={formatCount(tripsChecked)} />
        <Figure label="Trips passed" value={formatCount(tripsPassed)} />
        {cars === undefined ? null : (
          <Figure label="Cars on the road" value={formatCount(cars)}>
            {cars === null ? null : (
              <p className="text-muted text-xs">As of about 15 minutes ago</p>
            )}
          </Figure>
        )}
      </dl>
      {unavailable ? (
        <p role="status" className="mt-4 text-sm">
          Some figures couldn&apos;t be loaded.{" "}
          <a href={retryHref} className="text-green font-semibold">
            Try again
          </a>
        </p>
      ) : days ? (
        <div className="border-edge mt-4 border-t pt-3">
          <h3 className="text-sm font-semibold">Estimated views per day</h3>
          <div
            className="mt-3 grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-1"
            role="img"
            aria-label="Estimated views per day; daily figures below"
          >
            <div className="text-muted relative h-36 text-[11px]">
              {ticks.map((tick) => (
                <span
                  key={tick}
                  className="absolute right-1 -translate-y-1/2"
                  style={{ top: `${y(tick)}%` }}
                >
                  {axisLabel(tick)}
                </span>
              ))}
            </div>
            <div className="relative h-36 min-w-0">
              <svg
                className="h-full w-full"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {ticks.map((tick) => (
                  <line
                    key={tick}
                    x1="0"
                    x2="100"
                    y1={y(tick)}
                    y2={y(tick)}
                    stroke="#dce5d8"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                <polygon
                  points={`${x(0)},92 ${points} ${x((days?.length ?? 1) - 1)},92`}
                  fill="#e4f0df"
                  fillOpacity="0.7"
                />
                <polyline
                  points={points}
                  fill="none"
                  stroke="#235b3b"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              {days.map((d, i) => (
                <span
                  key={d.date}
                  aria-hidden="true"
                  className="bg-green absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white"
                  style={{ left: `${x(i)}%`, top: `${y(Number(d.estimated_impressions))}%` }}
                />
              ))}
            </div>
            <div
              className="text-muted col-start-2 grid text-center text-[11px] sm:text-xs"
              style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0,1fr))` }}
            >
              {days.map((d, i) => (
                <time key={d.date} dateTime={d.date} className="whitespace-nowrap">
                  {dateLabel(d.date, i)}
                </time>
              ))}
            </div>
          </div>
          <details className="mt-4 text-sm">
            <summary className="text-green cursor-pointer">Daily figures</summary>
            <dl className="mt-3 grid grid-cols-2 gap-2">
              {days.map((d) => (
                <div key={d.date} className="contents">
                  <dt>{formatDate(d.date)}</dt>
                  <dd>{formatCount(d.estimated_impressions)} views</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      ) : dailyMessage ? (
        <p className="text-muted mt-4 text-sm">{dailyMessage}</p>
      ) : null}
    </section>
  );
}
