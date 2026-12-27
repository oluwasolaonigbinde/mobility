"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { UNREACHABLE } from "@/lib/api/form-problem";
import { noMatch } from "@/lib/staff/query";
import { findCorrectableDrivers, type DriverOption, type DriverOptions } from "./queue-options";

const PAGE = 25;

/** The driver a pay correction is for: searched by name or email, then picked from the list. */
export function SearchSelect({ name, label }: { name: string; label: string }) {
  const [selected, setSelected] = useState<DriverOption>();
  const [found, setFound] = useState<DriverOptions & { q: string; offset: number }>();
  const [pending, start] = useTransition();
  const labelId = useId();
  const search = useRef<HTMLInputElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  /** Picking or changing swaps the field for the choice: the keyboard goes with it. */
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) (selected ? change : search).current?.focus();
  }, [selected]);
  const pick = (driver?: DriverOption) => {
    moved.current = true;
    setSelected(driver);
    setFound(undefined);
  };
  const find = (q: string, offset: number) => {
    if (pending) return;
    start(async () => {
      const next = await findCorrectableDrivers({ q, offset }).catch(() => ({
        items: [],
        total: 0,
        error: UNREACHABLE,
      }));
      setFound({ ...next, q, offset });
    });
  };
  const findTyped = () => find(search.current?.value.trim() ?? "", 0);

  return (
    <div role="group" aria-labelledby={labelId} className="staff-field">
      <span id={labelId} className="staff-field-label">
        {label}
      </span>
      <input type="hidden" name={name} value={selected?.id ?? ""} />
      {selected ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <Driver driver={selected} />
          <button ref={change} type="button" className="staff-link min-h-10" onClick={() => pick()}>
            Change
          </button>
        </div>
      ) : (
        <>
          <div className="flex gap-2">
            <input
              ref={search}
              type="search"
              aria-label={`${label}'s name or email`}
              placeholder="Name or email"
              maxLength={120}
              autoComplete="off"
              className="flex-1"
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                // Enter searches; it must not send the form around it.
                event.preventDefault();
                findTyped();
              }}
            />
            <button
              type="button"
              disabled={pending}
              onClick={findTyped}
              className="staff-btn staff-btn-secondary"
            >
              {pending ? "Finding…" : "Find"}
            </button>
          </div>
          {found?.error ? (
            <p role="alert" className="staff-inline-error mt-0">
              {found.error}
            </p>
          ) : found && !found.items.length ? (
            <p role="status" className="staff-field-hint">
              {found.q ? noMatch(found.q) : "No drivers with pay to correct."}
            </p>
          ) : found ? (
            <>
              <ul className="staff-options" aria-label="Drivers found">
                {found.items.map((driver) => (
                  <li key={driver.id}>
                    <button type="button" onClick={() => pick(driver)}>
                      <Driver driver={driver} />
                    </button>
                  </li>
                ))}
              </ul>
              {/* Pages are of the words searched, not of words typed since. */}
              {found.total > PAGE ? (
                <div className="flex justify-between">
                  <button
                    type="button"
                    className="staff-btn staff-btn-secondary"
                    disabled={pending || found.offset === 0}
                    onClick={() => find(found.q, Math.max(0, found.offset - PAGE))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="staff-btn staff-btn-secondary"
                    disabled={pending || found.offset + PAGE >= found.total}
                    onClick={() => find(found.q, found.offset + PAGE)}
                  >
                    Next
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function Driver({ driver }: { driver: DriverOption }) {
  return (
    <span className="min-w-0">
      <span className="block font-medium break-words">{driver.name}</span>
      <span className="staff-sub block break-all">{driver.email}</span>
    </span>
  );
}
