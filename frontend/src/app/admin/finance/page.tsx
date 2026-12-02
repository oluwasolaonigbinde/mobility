import type { Metadata } from "next";
import { WorkspaceHome } from "@/components/staff/workspace-home";

export const metadata: Metadata = { title: "Finance" };

export default function FinanceHome({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  return <WorkspaceHome id="finance" searchParams={searchParams} />;
}
