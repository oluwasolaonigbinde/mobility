"use client";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { searchAdmin, type SearchGroup } from "./global-search-actions";

const PHONE = "(max-width: 639px)";
const watchPhone = (change: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
};

/** The full hint is cut mid-word on a phone, so a phone shows a shorter one. */
function usePlaceholder() {
  const phone = useSyncExternalStore(
    watchPhone,
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
  return phone ? "Search drivers, cars, campaigns…" : "Search drivers, cars, campaigns, companies";
}

export function GlobalSearch() {
  const placeholder = usePlaceholder();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<SearchGroup[]>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  /** Try again: the same words, searched once more. */
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    if (q.trim().length < 2) return;
    const timer = window.setTimeout(() => {
      setLoading(true);
      searchAdmin(q)
        .then((groups) => {
          if (current) {
            setResult(groups);
            setError(false);
          }
        })
        .catch(() => {
          if (current) setError(true);
        })
        .finally(() => {
          if (current) setLoading(false);
        });
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [q, attempt]);
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  // Nothing at all could be read: one line, not the same line under every heading.
  const failed = error || Boolean(result?.length && result.every((group) => group.unavailable));
  const shown = (result ?? []).filter((group) => group.items.length || group.unavailable);
  return (
    <div
      ref={root}
      className="relative w-full max-w-xl"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <label className="sr-only" htmlFor="admin-search">
        Search drivers, cars, campaigns, companies
      </label>
      <input
        id="admin-search"
        type="search"
        autoComplete="off"
        value={q}
        maxLength={120}
        placeholder={placeholder}
        aria-controls="admin-search-results"
        className="border-edge bg-raised h-10 w-full min-w-0 rounded-lg border px-3 text-sm"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setResult(undefined);
          setError(false);
          setLoading(false);
          setOpen(true);
        }}
      />
      {open && q.trim().length >= 2 ? (
        <div
          id="admin-search-results"
          className="staff-surface staff-search-results"
          aria-live="polite"
        >
          {loading || (!result && !failed) ? (
            <p className="staff-search-line">Searching…</p>
          ) : failed ? (
            <p role="alert" className="staff-search-line">
              Search couldn&apos;t load.{" "}
              <button
                type="button"
                className="staff-link"
                onClick={() => {
                  setResult(undefined);
                  setError(false);
                  setAttempt((now) => now + 1);
                  root.current?.querySelector("input")?.focus();
                }}
              >
                Try again
              </button>
            </p>
          ) : shown.length ? (
            shown.map((group) => (
              <section key={group.name} className="staff-day">
                <h3>{group.name}</h3>
                {group.unavailable ? (
                  <p role="alert" className="staff-search-line">
                    These results couldn&apos;t be loaded.
                  </p>
                ) : null}
                <ul className="staff-list">
                  {group.items.map((hit) => (
                    <li key={hit.href}>
                      <Link href={hit.href} onClick={() => setOpen(false)} className="staff-row">
                        <span className="staff-row-title">{hit.name}</span>
                        {hit.detail ? (
                          <span className="staff-row-detail break-words">{hit.detail}</span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <p className="staff-search-line">Nothing found for “{q.trim()}”.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
