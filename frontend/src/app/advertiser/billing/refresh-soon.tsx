"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Seconds after which the page is read again. The worker adds a payment within a moment. */
const AGAIN = [1, 4, 10];

/** Shows a payment just confirmed on its invoice without the person reloading the page. */
export function RefreshSoon() {
  const router = useRouter();
  useEffect(() => {
    const timers = AGAIN.map((seconds) => setTimeout(() => router.refresh(), seconds * 1000));
    return () => timers.forEach(clearTimeout);
  }, [router]);
  return null;
}
