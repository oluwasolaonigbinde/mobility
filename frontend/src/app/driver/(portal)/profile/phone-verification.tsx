"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { Panel } from "@/components/ui/panel";
import { onboardingResponseJson } from "@/lib/files/onboarding-upload";
import {
  canCheckPhone,
  challengeExpiryTime,
  previousCodeClosed,
  shownCodeIsStale,
  withIssuedChallenge,
  type DriverContact as Contact,
  type PhoneChallenge as Challenge,
} from "@/lib/driver/profile-views";

export function PhoneVerification({ savedPhone }: { savedPhone: string }) {
  return <PhoneVerificationForPhone key={savedPhone} savedPhone={savedPhone} />;
}

function PhoneVerificationForPhone({ savedPhone }: { savedPhone: string }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [contact, setContact] = useState<Contact>();
  const [challenge, setChallenge] = useState<Challenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [changing, setChanging] = useState(!savedPhone);
  const requestEpoch = useRef(0);
  const contactRead = useRef(0);
  useEffect(() => {
    let active = true;
    const read = ++contactRead.current;
    fetch("/api/driver/contact", { cache: "no-store" })
      .then(onboardingResponseJson<Contact>)
      .then((data) => {
        if (active && read === contactRead.current) setContact(data);
      })
      .catch(() => {
        if (active) setError("Couldn't load your phone status. Refresh to try again.");
      });
    return () => {
      active = false;
    };
  }, [savedPhone]);
  useEffect(
    () => () => {
      requestEpoch.current += 1;
    },
    [],
  );
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") {
        requestEpoch.current += 1;
        setChallenge(undefined);
      }
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  useEffect(() => {
    if (!challenge) return;
    const deadline = new Date(challenge.expires_at).getTime();
    const timer = window.setTimeout(
      () => {
        setChallenge(undefined);
        setExpired(true);
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [challenge]);

  async function checkStatus() {
    const read = ++contactRead.current;
    setError("");
    try {
      const next = await onboardingResponseJson<Contact>(
        await fetch("/api/driver/contact", { cache: "no-store" }),
      );
      if (read !== contactRead.current) return;
      setContact(next);
      if (shownCodeIsStale(next, challenge?.id)) {
        requestEpoch.current += 1;
        setChallenge(undefined);
      }
      router.refresh();
    } catch {
      setError("Couldn't check your phone status. Try again.");
    }
  }
  async function save(formData: FormData) {
    requestEpoch.current += 1;
    contactRead.current += 1;
    setBusy(true);
    setError("");
    setChallenge(undefined);
    setExpired(false);
    try {
      await onboardingResponseJson(
        await fetch("/api/driver/contact/phone", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ phone: String(formData.get("phone") ?? "") }),
        }),
      );
      setContact(
        await onboardingResponseJson<Contact>(
          await fetch("/api/driver/contact", { cache: "no-store" }),
        ),
      );
      setChanging(false);
      startRefresh(() => router.refresh());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save your number. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function requestCode() {
    const epoch = requestEpoch.current;
    setBusy(true);
    setError("");
    setExpired(false);
    try {
      const issued = await onboardingResponseJson<Challenge>(
        await fetch("/api/driver/contact/phone-verification", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      );
      if (epoch === requestEpoch.current) {
        setChallenge(issued);
        setContact((current) => withIssuedChallenge(current, issued));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't get a code. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const verified = contact?.phone?.verified;
  return (
    <Panel className="p-5">
      <h2 className="font-display text-lg font-semibold">Phone number</h2>
      {changing ? (
        <form action={save} className="mt-4 flex flex-col gap-3">
          <Field
            name="phone"
            label="Your phone number, including country code"
            type="tel"
            defaultValue={savedPhone}
            hint={
              !savedPhone && contact?.verification_available
                ? "Save your number before verifying it."
                : undefined
            }
            required
          />
          <Button type="submit" disabled={busy || refreshing}>
            {busy ? "Saving…" : "Save phone number"}
          </Button>
          {savedPhone ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy || refreshing}
              onClick={() => setChanging(false)}
            >
              Cancel
            </Button>
          ) : null}
        </form>
      ) : (
        <div className="mt-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="tabular-nums">{savedPhone}</p>
            {contact ? (
              <p className={`text-sm ${verified ? "text-green" : "text-muted"}`}>
                {verified ? "Verified" : "Not verified"}
              </p>
            ) : error ? null : (
              <p className="text-muted text-sm">Checking phone status…</p>
            )}
          </div>
          <button
            type="button"
            aria-label="Change phone number"
            disabled={busy || refreshing}
            onClick={() => setChanging(true)}
            className="text-green min-h-11 shrink-0 text-sm font-medium"
          >
            Change
          </button>
        </div>
      )}
      {expired || previousCodeClosed(contact) ? (
        <p className="text-muted mt-3 text-sm">
          Your previous code can no longer be used. Request another code.
        </p>
      ) : null}
      {!changing && contact?.verification_available && !verified ? (
        <Button className="mt-3 w-full" disabled={busy || refreshing} onClick={requestCode}>
          Verify my phone
        </Button>
      ) : null}
      {challenge ? (
        <div className="border-edge/60 mt-4 border-t pt-4" role="status">
          <p className="font-mono text-3xl tracking-widest">{challenge.code}</p>
          <p className="mt-3 text-sm">
            Send this code by WhatsApp or SMS to Terrax Media&apos;s number:{" "}
            <strong>{challenge.terrax_number}</strong>
          </p>
          <p className="text-muted mt-2 text-sm">
            Send it from your saved number. This code expires at{" "}
            {challengeExpiryTime(challenge.expires_at)} Nigeria time (WAT). Terrax Media will record
            your message to verify your phone.
          </p>
          <Button
            variant="ghost"
            className="mt-3 w-full"
            onClick={() => {
              requestEpoch.current += 1;
              setChallenge(undefined);
              router.refresh();
            }}
          >
            Hide code
          </Button>
        </div>
      ) : null}
      {contact && canCheckPhone(contact) ? (
        <button
          type="button"
          onClick={checkStatus}
          className="text-green mt-1 block min-h-11 text-sm font-medium"
        >
          Check verification status
        </button>
      ) : null}
      <FormMessage className="mt-3">{error}</FormMessage>
    </Panel>
  );
}
