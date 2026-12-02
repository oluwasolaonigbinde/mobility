import type { Metadata } from "next";
import { RecordHeader } from "@/components/staff/record-header";
import { CreateUserForm } from "../../../users/new/create-user-form";
import { administrationAccess } from "../../access";

export const metadata: Metadata = { title: "Add staff" };

export default async function AddStaffPage() {
  if (!(await administrationAccess("staff.manage"))) return null;
  return (
    <>
      <RecordHeader heading="h2" title="Add staff" />
      <section className="staff-surface max-w-2xl" aria-label="New staff login">
        <div className="staff-form">
          <CreateUserForm fixedRole="admin" />
        </div>
      </section>
    </>
  );
}
