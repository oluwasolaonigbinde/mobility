"use client";

import { useId, useState } from "react";
import { DEPARTMENT_LABELS, DEPARTMENTS, type Department } from "@/lib/staff/workspaces";

/**
 * Department checkboxes for a staff login. Super Admin covers every department, so
 * choosing it sets the others aside.
 */
export function DepartmentChoice({
  initial = [],
  disabled = false,
  hideLegend = false,
  error,
  onChange,
}: {
  initial?: readonly Department[];
  disabled?: boolean;
  /** For a section already headed "Departments". */
  hideLegend?: boolean;
  error?: string;
  onChange?: (departments: Department[]) => void;
}) {
  const [chosen, setChosen] = useState<Department[]>([...initial]);
  const errorId = useId();
  const superAdmin = chosen.includes("super_admin");
  const toggle = (department: Department, on: boolean) => {
    const next = on ? [...chosen, department] : chosen.filter((value) => value !== department);
    setChosen(next);
    onChange?.(next);
  };
  return (
    <fieldset
      className="staff-checks"
      disabled={disabled}
      aria-describedby={error ? errorId : undefined}
    >
      <legend className={hideLegend ? "sr-only" : "staff-field-label mb-1.5"}>Departments</legend>
      {/* Above the boxes, as under Usual areas. */}
      {error ? (
        <p id={errorId} role="alert" className="staff-inline-error mt-0">
          {error}
        </p>
      ) : null}
      {DEPARTMENTS.map((department) => (
        <label key={department} className="staff-check">
          <input
            type="checkbox"
            name="staff_departments"
            value={department}
            checked={chosen.includes(department)}
            disabled={superAdmin && department !== "super_admin"}
            onChange={(event) => toggle(department, event.target.checked)}
          />
          <span className="py-2">
            {DEPARTMENT_LABELS[department]}
            {department === "super_admin" ? (
              <span className="staff-sub">Everything, including Administration</span>
            ) : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
