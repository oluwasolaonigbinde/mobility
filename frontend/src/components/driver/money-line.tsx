import type { EarningsLine } from "@/lib/driver/daily-earnings";
import { cx } from "@/lib/cx";

const TONES: Record<EarningsLine["tone"], string> = {
  paid: "text-green",
  held: "text-terrax-gold-ink",
  returned: "text-coral",
  plain: "text-muted",
};

/** Where money stands, in words, with its own amount at the far end when it has one. */
export function MoneyLine({ line, className }: { line: EarningsLine; className?: string }) {
  return (
    <span className={cx("flex min-w-0 justify-between gap-3 text-sm", className)}>
      <span className={TONES[line.tone]}>{line.text}</span>
      {line.amount ? (
        <span className="shrink-0 whitespace-nowrap tabular-nums">{line.amount}</span>
      ) : null}
    </span>
  );
}
