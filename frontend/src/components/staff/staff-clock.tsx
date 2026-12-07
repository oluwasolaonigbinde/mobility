"use client";

import { useEffect, useState } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

const LAGOS = "Africa/Lagos";
const isoMinute = (at: Date) =>
  `${new Intl.DateTimeFormat("en-CA", { timeZone: LAGOS }).format(at)}T${new Intl.DateTimeFormat(
    "en-GB",
    { timeZone: LAGOS, hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
  ).format(at)}+01:00`;
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: LAGOS,
  weekday: "short",
  day: "numeric",
  month: "short",
});
const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: LAGOS,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

/** "Mon 7 Dec · 2:45 pm": the date and time in Nigeria, kept current while the page is open. */
export function StaffClock({ start }: { start: number }) {
  // The first render uses the server's moment, so the page hydrates without a mismatch.
  const [now, setNow] = useState(start);
  useEffect(() => {
    let timer: number;
    const tick = () => {
      setNow(Date.now());
      // Next change at the start of the coming minute.
      timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, []);
  const at = new Date(now);
  return (
    <p className="staff-today" title="Nigeria time">
      <PortalIcon name="clock" />
      <time dateTime={isoMinute(at)}>
        {dayFormat.format(at)} <span aria-hidden="true">·</span> {timeFormat.format(at)}
      </time>
      <span className="sr-only"> Nigeria time</span>
    </p>
  );
}
