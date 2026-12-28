import type { Metadata } from "next";
import { ComplaintHelpPage } from "@/components/complaints/complainant-pages";
import { CurrentJobProblem } from "@/components/driver/current-job-problem";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { driverHelpPayText } from "@/lib/complaints/driver-help";
import { readDriverApi } from "@/lib/driver/api-read";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "Help" };

export default async function DriverHelpPage() {
  const api = createApiClient(await getSessionToken());
  const active = await readDriverApi(() => api.GET("/api/v1/driver/campaign-assignments/active"));
  if (active.state === "auth") redirect("/login");
  const driverPayText = driverHelpPayText(active);
  return (
    <ComplaintHelpPage
      party="driver"
      driverPayText={driverPayText}
      notice={
        active.state === "unavailable" && active.message ? (
          <CurrentJobProblem message={active.message} onHelp />
        ) : null
      }
    />
  );
}
