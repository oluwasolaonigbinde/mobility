"use client";

import { useState } from "react";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { PasswordInput } from "@/components/ui/password-field";
import { DEPARTMENT_LABELS, DEPARTMENTS, type Department } from "@/lib/staff/workspaces";
import { updateStaffDepartmentsAction } from "../../../users/actions";
import { DepartmentChoice } from "../../../users/new/department-choice";

const key = (departments: readonly Department[]) => [...departments].sort().join(",");
const names = (departments: readonly Department[]) =>
  DEPARTMENTS.filter((department) => departments.includes(department))
    .map((department) => DEPARTMENT_LABELS[department])
    .join(", ");

export function DepartmentsForm({
  userId,
  name,
  current,
}: {
  userId: string;
  name: string;
  current: Department[];
}) {
  const [chosen, setChosen] = useState<Department[]>(current);
  const effective = chosen.includes("super_admin") ? ["super_admin" as const] : chosen;
  const changed = key(effective) !== key(current);

  return (
    <div className="staff-form">
      <DepartmentChoice initial={current} onChange={setChosen} hideLegend />
      <div>
        <ActionDialog
          label="Save departments"
          title={`Change ${name}'s departments?`}
          description={`Now: ${names(current)}. New: ${names(effective)}. They are signed out and get the new access when they sign in again.`}
          confirmLabel="Change departments"
          disabled={!changed || !effective.length}
          action={async (form) => {
            const { error } = await updateStaffDepartmentsAction({
              userId,
              departments: effective,
              current_password: String(form.get("current_password")),
            });
            return error ? { error } : { done: `${name}'s departments changed.` };
          }}
        >
          <DialogField label="Your password">
            <PasswordInput name="current_password" autoComplete="current-password" required />
          </DialogField>
        </ActionDialog>
      </div>
    </div>
  );
}
