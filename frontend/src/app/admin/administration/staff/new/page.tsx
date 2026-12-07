import type { Metadata } from "next";
import { RecordHeader } from "@/components/staff/record-header";
import { backFallback } from "@/lib/staff/back-trail";
import { CreateUserForm } from "../../../users/new/create-user-form";
import { administrationAccess } from "../../access";

export const metadata: Metadata = { title: "Add staff" };

export default async function AddStaffPage() {
  const access = await administrationAccess("staff.manage");
  if (!access) return null;
  return (
    <>
      <RecordHeader
        heading="h2"
        back={backFallback("staff", access.departments)}
        title="Add staff"
      />
      <section className="staff-surface max-w-2xl" aria-label="New staff login">
        <div className="staff-form">
          <CreateUserForm />
        </div>
      </section>
    </>
  );
}
