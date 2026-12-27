"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FormMessage } from "@/components/ui/form-message";
import { Steps } from "@/components/ui/steps";
import { Panel } from "@/components/ui/panel";
import { APPLICATION_COPY, paidToText } from "@/lib/apply/application-rules";
import { takeApplicationLink } from "@/lib/apply/application-link";
import {
  APPLICATION_REVIEW_COPY,
  applicationSteps,
  isApplicationStep,
  validContinuation,
  type ApplicationContinuation,
} from "@/lib/apply/continuation";
import { ApplyHeading } from "./apply-heading";
import { DriverApplicationForms, NewLinkForm, type JoiningFleet } from "./application-forms";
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
  terms,
}: {
  requestedStep?: string;
  fleet?: JoiningFleet;
  /** What being accepted means and when pay starts: said on applying and while we check. */
  terms: ReactNode;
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
  if (!checking && !current && !failed && !linkNeeded)
    return <DriverApplicationForms fleet={fleet} terms={terms} />;
  // Someone past the first step who has no working link: not a step, only a way back in.
  if (failed || linkNeeded)
    return (
      <>
        <ApplyHeading>Continue your application</ApplyHeading>
        <Panel className="mt-6 p-6">
          {failed ? (
            <FormMessage className="mb-5">{APPLICATION_COPY.linkUnavailable}</FormMessage>
          ) : null}
          <NewLinkForm />
          <p className="text-muted mt-5 text-sm">{APPLICATION_COPY.approved}</p>
        </Panel>
      </>
    );
  const opening = isApplicationStep(requestedStep) ? requestedStep : "apply";
  const leave = current?.can_leave_fleet ? (
    <LeaveFleet
      key={current.generation}
      accessToken={current.token}
      fleetName={current.fleet_name!}
      onLeft={() => reload.current()}
    />
  ) : null;
  return (
    <>
      <ApplyHeading>Apply to drive</ApplyHeading>
      <div className="mt-6">
        <Steps
          label="Application steps"
          items={applicationSteps(
            current?.step ?? opening,
            current?.fleet_name ?? fleet?.name ?? null,
          )}
        />
      </div>
      {!current ? (
        <Panel className="mt-5 p-6">
          <p role="status">Opening your application…</p>
        </Panel>
      ) : current.step === "review" ? (
        <>
          <h2 className="font-display mt-8 text-xl font-semibold">
            {APPLICATION_REVIEW_COPY.title}
          </h2>
          <p role="status" className="text-ink mt-2">
            {APPLICATION_REVIEW_COPY.body}
          </p>
          {terms}
        </>
      ) : (
        <Panel className="mt-5 p-6">
          {current.changes_reason ? (
            <div className="border-terrax-gold mb-5 border-l-4 pl-4">
              <h2 className="font-display text-lg font-semibold">Changes needed</h2>
              <p className="text-ink mt-1">{current.changes_reason}</p>
            </div>
          ) : null}
          {current.step === "details" ? (
            <>
              {current.fleet_name ? (
                <div className="mb-3">
                  <p className="text-ink">{paidToText(current.fleet_name)}</p>
                  {leave}
                </div>
              ) : null}
              <PersonPayeeForm
                key={current.generation}
                accessToken={current.token}
                fleetName={current.fleet_name}
                onSent={() => reload.current()}
              />
            </>
          ) : (
            <>
              <VehicleForm
                key={current.generation}
                accessToken={current.token}
                cars={current.cars}
                onSent={() => reload.current()}
              />
              {leave ? <div className="mt-3">{leave}</div> : null}
            </>
          )}
        </Panel>
      )}
    </>
  );
}
