"use client";
import { useEffect, useRef, useState } from "react";
import { Steps } from "@/components/ui/steps";
import { Panel } from "@/components/ui/panel";
import { CAR_STEP_DETAIL, paidToText } from "@/lib/apply/application-rules";
import { takeApplicationLink } from "@/lib/apply/application-link";
import {
  APPLICATION_REVIEW_COPY,
  detailsCopy,
  isApplicationStep,
  validContinuation,
  type ApplicationContinuation,
} from "@/lib/apply/continuation";
import { DriverApplicationForms, NewCodePanel, type JoiningFleet } from "./application-forms";
import { LeaveFleet } from "./leave-fleet";
import { PersonPayeeForm } from "./person-payee-form";
import { VehicleForm } from "./vehicle-form";

export type ApplicationCar = { vehicle_id: string; plate_number: string; status: string };
type Continuation = Omit<ApplicationContinuation, "expires_at"> & {
  token: string;
  cars: ApplicationCar[];
  generation: number;
};
export function ApplicationJourney({
  requestedStep,
  fleet,
}: {
  requestedStep?: string;
  fleet?: JoiningFleet;
}) {
  const [current, setCurrent] = useState<Continuation>();
  const [checking, setChecking] = useState(isApplicationStep(requestedStep));
  const [failed, setFailed] = useState(false);
  const [linkNeeded, setLinkNeeded] = useState(false);
  const link = useRef<ReturnType<typeof takeApplicationLink>>(null);
  /** Asks the server for the next step with the link already in use. */
  const reload = useRef(() => {});
  const generation = useRef(0);
  useEffect(() => {
    const activeGeneration = generation;
    let controller: AbortController | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    async function continueLink(fromHash = false) {
      const next = takeApplicationLink();
      if (next || fromHash) link.current = next;
      const selected = ++generation.current;
      controller?.abort();
      clearTimeout(expiry);
      setCurrent(undefined);
      const token = link.current?.token;
      if (!token || link.current?.invalid) {
        const invalid = Boolean(link.current?.invalid);
        setChecking(false);
        setFailed(invalid);
        // A missing link can be replaced through the same mailbox recovery flow.
        setLinkNeeded(!invalid && isApplicationStep(requestedStep));
        return;
      }
      controller = new AbortController();
      const signal = controller.signal;
      setChecking(true);
      setFailed(false);
      setLinkNeeded(false);
      try {
        const response = await fetch("/api/apply/onboarding/continue", {
          method: "POST",
          headers: { "content-type": "application/json" },
          cache: "no-store",
          signal,
          body: JSON.stringify({ application_access_token: token }),
        });
        if (!response.ok) throw new Error("unavailable");
        const data = validContinuation(await response.json());
        if (!data) throw new Error("unavailable");
        const { expires_at: expiresAt, ...next } = data;
        let cars: ApplicationCar[] = [];
        if (data.step === "car") {
          const carResponse = await fetch("/api/apply/onboarding/vehicles", {
            method: "POST",
            headers: { "content-type": "application/json" },
            cache: "no-store",
            signal,
            body: JSON.stringify({ application_access_token: token }),
          });
          if (!carResponse.ok) throw new Error("unavailable");
          const carData = (await carResponse.json()) as { items?: ApplicationCar[] };
          if (!Array.isArray(carData.items)) throw new Error("unavailable");
          cars = carData.items;
        }
        if (generation.current !== selected || signal.aborted) return;
        if (Date.parse(expiresAt) <= Date.now()) throw new Error("unavailable");
        setCurrent({ ...next, token, cars, generation: selected });
        setChecking(false);
        expiry = setTimeout(
          () => {
            link.current = null;
            setCurrent(undefined);
            setFailed(true);
          },
          Math.max(0, Date.parse(expiresAt) - Date.now()),
        );
      } catch {
        if (generation.current !== selected || signal.aborted) return;
        setChecking(false);
        setFailed(true);
      }
    }
    reload.current = () => void continueLink();
    void continueLink();
    const hashChanged = () => {
      void continueLink(true);
    };
    window.addEventListener("hashchange", hashChanged);
    return () => {
      activeGeneration.current++;
      controller?.abort();
      clearTimeout(expiry);
      window.removeEventListener("hashchange", hashChanged);
    };
  }, [requestedStep]);
  const step = current?.step ?? "apply";
  return (
    <>
      <Steps
        label="Application steps"
        columns
        items={[
          {
            key: "apply",
            title: "Apply",
            detail: "Your contact details",
            current: step === "apply",
          },
          {
            key: "details",
            title: "Your details",
            detail: detailsCopy(current?.fleet_name ?? fleet?.name ?? null).title,
            current: step === "details",
          },
          {
            key: "car",
            title: "Your car",
            detail: CAR_STEP_DETAIL,
            current: step === "car",
          },
        ]}
      />
      {checking ? (
        <Panel className="mt-5 p-6">
          <p role="status">Opening your application…</p>
        </Panel>
      ) : current ? (
        current.step === "review" ? (
          <Panel className="mt-5 p-6">
            <h2 className="font-display text-xl font-semibold">{APPLICATION_REVIEW_COPY.title}</h2>
            <p role="status" className="text-ink mt-2 text-base">
              {APPLICATION_REVIEW_COPY.body}
            </p>
          </Panel>
        ) : (
          <>
            {current.fleet_name || current.step === "details" ? (
              <Panel className="mt-5 p-6">
                <p className="text-ink">{paidToText(current.fleet_name)}</p>
                {current.can_leave_fleet ? (
                  <LeaveFleet
                    key={current.generation}
                    accessToken={current.token}
                    fleetName={current.fleet_name!}
                    onLeft={() => reload.current()}
                  />
                ) : null}
              </Panel>
            ) : null}
            {current.changes_reason ? (
              <Panel className="mt-5 p-6">
                <h2 className="font-display text-xl font-semibold">Please make a change</h2>
                <p className="text-ink mt-2 text-base">{current.changes_reason}</p>
              </Panel>
            ) : null}
            {current.step === "details" ? (
              <PersonPayeeForm
                key={current.generation}
                accessToken={current.token}
                fleetName={current.fleet_name}
                onSent={() => reload.current()}
              />
            ) : (
              <VehicleForm
                key={current.generation}
                accessToken={current.token}
                cars={current.cars}
                onSent={() => reload.current()}
              />
            )}
          </>
        )
      ) : failed ? (
        <Panel className="mt-5 p-6">
          <p role="alert">
            This application link isn’t available. Open the link in your latest email, or ask for a
            new one below.
          </p>
          <p className="text-muted mt-2 text-sm">
            If you’ve been approved, check your email for your account set-up link.
          </p>
          <NewCodePanel />
        </Panel>
      ) : linkNeeded ? (
        <Panel className="mt-5 p-6">
          <NewCodePanel />
          <p className="text-muted mt-2 text-sm">
            If you’ve been approved, check your email for your account set-up link.
          </p>
        </Panel>
      ) : (
        <DriverApplicationForms fleet={fleet} />
      )}
    </>
  );
}
