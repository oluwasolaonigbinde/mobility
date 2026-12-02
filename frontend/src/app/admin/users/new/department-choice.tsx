"use client";

import { useState } from "react";
import { DEPARTMENT_LABELS, DEPARTMENTS, type Department } from "@/lib/staff/workspaces";

/**
 * Department checkboxes for a staff login. Super Admin covers every department, so
 * choosing it sets the others aside.
 */
export function DepartmentChoice({
  initial = [],
  disabled = false,
  hideLegend = false,
  onChange,
}: {
  initial?: readonly Department[];
  disabled?: boolean;
  /** For a section already headed "Departments". */
  hideLegend?: boolean;
  onChange?: (departments: Department[]) => void;
}) {
  const [chosen, setChosen] = useState<Department[]>([...initial]);
  const superAdmin = chosen.includes("super_admin");
  const toggle = (department: Department, on: boolean) => {
    const next = on ? [...chosen, department] : chosen.filter((value) => value !== department);
    setChosen(next);
    onChange?.(next);
  };
  return (
    <fieldset className="staff-checks" disabled={disabled}>
      <legend className={hideLegend ? "sr-only" : "text-ink mb-2 text-sm font-medium"}>
        Departments
      </legend>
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
          {DEPARTMENT_LABELS[department]}
          {department === "super_admin" ? (
            <span className="text-muted ml-auto text-[0.8125rem] font-normal">
              Every workspace and Administration
            </span>
          ) : null}
        </label>
      ))}
    </fieldset>
  );
}
