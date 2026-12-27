"use client";

import { useActionState, useState } from "react";
import Image from "next/image";
import { saveArtworkWebsite, type WebsiteState } from "./website-actions";
import { Button, buttonClass } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field } from "@/components/ui/field";

export function ArtworkWebsite({
  campaignId,
  creativeId,
  destination,
  linked,
  canWrite,
}: {
  campaignId: string;
  creativeId: string;
  destination: string | null;
  linked: boolean;
  canWrite: boolean;
}) {
  const saved = destination ?? "";
  /** What has been typed since the link was last saved. */
  const [typed, setTyped] = useState<string>();
  const [state, action, pending] = useActionState(
    async (previous: WebsiteState, form: FormData) => {
      const result = await saveArtworkWebsite(previous, form);
      if (result.done) setTyped(undefined);
      return result;
    },
    {} as WebsiteState,
  );
  const [imageFailed, setImageFailed] = useState(false);
  const qr = `/api/advertiser/campaigns/${campaignId}/creatives/${creativeId}/qr`;
  if (!canWrite && !destination && !linked) return null;
  return (
    <section className="mt-5" aria-label="Website and QR code">
      <h4 className="font-semibold">Website and QR code</h4>
      {canWrite ? (
        <form action={action} className="mt-3 grid max-w-xl justify-items-start gap-3">
          <input type="hidden" name="campaign_id" value={campaignId} />
          <input type="hidden" name="creative_id" value={creativeId} />
          <div className="w-full">
            <Field
              label="Website link"
              hint="You can change the link later. The printed QR code stays the same."
              name="destination"
              type="url"
              maxLength={2048}
              required
              placeholder="https://your-website.com"
              value={typed ?? saved}
              onChange={(event) => setTyped(event.target.value)}
              error={state.error}
            />
          </div>
          <Button
            type="submit"
            variant="ghost"
            disabled={pending || (typed ?? saved).trim() === saved}
          >
            {pending ? "Saving…" : "Save link"}
          </Button>
          {state.done && typed === undefined ? <Done>{state.done}</Done> : null}
        </form>
      ) : destination ? (
        <p className="mt-3 text-sm break-all">{destination}</p>
      ) : null}
      {linked ? (
        <div className="mt-4 flex flex-wrap items-center gap-5">
          {!imageFailed ? (
            <Image
              src={qr}
              width={120}
              height={120}
              unoptimized
              alt="QR code for this advert's website"
              className="border-edge rounded-lg border bg-white"
              onError={() => setImageFailed(true)}
            />
          ) : (
            <p className="text-muted text-sm">
              The QR code couldn&apos;t be shown. Download it instead.
            </p>
          )}
          <a href={`${qr}?download=1`} download className={buttonClass("ghost")}>
            Download QR code
          </a>
        </div>
      ) : null}
    </section>
  );
}
