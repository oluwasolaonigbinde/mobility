"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useToast } from "@/components/staff/toast";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { Field } from "@/components/ui/field";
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
  const router = useRouter();
  const toast = useToast();
  const [chosen, setChosen] = useState<Department[]>(current);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [password, setPassword] = useState("");
  const [pending, startTransition] = useTransition();
  const trigger = useRef<HTMLButtonElement>(null);
  const effective = chosen.includes("super_admin") ? ["super_admin" as const] : chosen;
  const changed = key(effective) !== key(current);

  return (
    <>
      <form
        className="staff-form"
        onSubmit={(event) => {
          event.preventDefault();
          setError(undefined);
          setConfirming(true);
        }}
      >
        <DepartmentChoice initial={current} onChange={setChosen} disabled={pending} hideLegend />
        <div>
          <button
            ref={trigger}
            type="submit"
            className="staff-btn staff-btn-primary"
            disabled={!changed || !effective.length || pending}
          >
            Save departments
          </button>
        </div>
      </form>
      <ConfirmationDialog
        open={confirming}
        onOpenChange={setConfirming}
        tone="primary"
        title={`Change ${name}'s departments?`}
        description={`${names(current)} → ${names(effective)}. They are signed out everywhere and sign in again with the new access.`}
        cancelLabel="Keep as it is"
        confirmLabel="Change departments"
        returnFocusRef={trigger}
        pending={pending}
        error={error}
        onConfirm={() => {
          if (!password) {
            setError("Enter your password.");
            return;
          }
          startTransition(async () => {
            const result = await updateStaffDepartmentsAction({
              userId,
              departments: effective,
              current_password: password,
            });
            if (result.error) {
              setError(result.error);
              return;
            }
            setPassword("");
            setConfirming(false);
            toast(`${name}'s departments changed.`);
            router.refresh();
          });
        }}
      >
        <Field
          label="Your password"
          name="current_password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </ConfirmationDialog>
    </>
  );
}
