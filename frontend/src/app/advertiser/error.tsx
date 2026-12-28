"use client";

import Link from "next/link";
import { useEffect } from "react";
import { captureClientError } from "@/lib/client-monitoring";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";

/** An unexpected error on one page, shown inside the portal so the menu stays within reach. */
export default function AdvertiserError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    void captureClientError(error);
  }, [error]);

  return (
    <Panel role="alert" className="mx-auto w-full max-w-sm p-8 text-center">
      <h1 className="font-display text-2xl font-semibold">Something went wrong</h1>
      <p className="text-muted mt-3 text-sm">
        If it happens again,{" "}
        <Link href="/advertiser/help" className="text-amber hover:underline">
          contact Terrax Media
        </Link>
        .
      </p>
      <Button type="button" onClick={retry} className="mt-6 w-full">
        Reload page
      </Button>
    </Panel>
  );
}
