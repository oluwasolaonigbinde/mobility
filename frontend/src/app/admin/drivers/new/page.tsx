import type { Metadata } from "next";
import { RecordHeader } from "@/components/staff/record-header";
import { BelongsTo } from "@/components/staff/states";
import { requireStaff } from "@/lib/staff/access";
import { workspaceById } from "@/lib/staff/workspaces";
import { AddDriverForm } from "./add-driver-form";

export const metadata: Metadata = { title: "Add driver" };

/** Starts a driver's application for them, as if they had applied. */
export default async function AddDriverPage() {
  const access = await requireStaff();
  if (!access.can("drivers.manage")) {
    const home = access.workspaces[0];
    return (
      <BelongsTo
        departments={[workspaceById("operations").owner]}
        home={home ? { href: home.home, label: home.label } : undefined}
      />
    );
  }
  return (
    <>
      <RecordHeader back={{ label: "Drivers", href: "/admin/drivers" }} title="Add driver" />
      <section className="staff-surface max-w-2xl" aria-label="Add driver">
        <div className="staff-form">
          <AddDriverForm />
        </div>
      </section>
    </>
  );
}
