import { describe, expect, it } from "vitest";
import {
  projectDriverCampaignJourney,
  TRIPS_PAUSED,
  type DriverJourneyFacts,
  type OfferAuthority,
} from "./campaign-journey";
import type { LoadedDriverCampaignJourney } from "./campaign-journey-loader";
import { presentHomeWork } from "./home";

const job = {
  id: "22222222-2222-4222-8222-222222222222",
  campaignName: "Abuja Pilot",
  plateNumber: "ABC-123",
  vehicleId: "33333333-3333-4333-8333-333333333333",
};
const noOffers: OfferAuthority = {
  offered: 0,
  accepted: 0,
  active: 0,
  declined: 0,
  expired: 0,
  cancelled: 0,
  finished: 0,
};
const noJob = {
  offers: { state: "available", value: noOffers },
  activation: { state: "available", value: null },
} as const;

/** What Home reads: a driver whose job is running, unless a fact says otherwise. */
function work(
  facts: Partial<DriverJourneyFacts> = {},
  rest: Partial<LoadedDriverCampaignJourney> = {},
): LoadedDriverCampaignJourney {
  const all: DriverJourneyFacts = {
    profile: { state: "available", value: "active" },
    personPayee: { state: "available", value: null },
    vehicle: { state: "available", value: { plateNumber: "ABC-123", block: null } },
    offers: { state: "available", value: { ...noOffers, active: 1 } },
    activation: { state: "available", value: job },
    tripsPaused: false,
    trip: { state: "available", value: null },
    ...facts,
  };
  const held = <T>(read: { state: string; value?: T }) => read.value ?? null;
  return {
    journey: projectDriverCampaignJourney(all),
    photoStatus: "ready",
    tripsPaused: all.tripsPaused,
    activationAssignment: held(all.activation),
    currentTrip: held(all.trip),
    trackerAssignment: held(all.activation),
    visualAssignment: null,
    extension: null,
    needsUsualAreas: false,
    otherOffers: 0,
    ...rest,
  };
}
const onTrip = {
  trip: { state: "available", value: { id: "t1", startedAt: "2026-12-01T08:00:00Z" } },
} as const;

describe("Home's first card", () => {
  it("offers Start under the job's own name once everything is ready", () => {
    expect(presentHomeWork(work())).toEqual({
      job,
      heading: "Abuja Pilot",
      text: [],
      start: true,
      phoneSetup: true,
    });
  });

  it("says an offer waits beside the job, and still offers Start", () => {
    expect(presentHomeWork(work({}, { otherOffers: 1 }))).toMatchObject({
      start: true,
      offer: {
        title: "You have a job offer",
        action: { label: "See offer", href: "/driver/assignments" },
      },
    });
    expect(presentHomeWork(work(onTrip, { otherOffers: 2 })).offer?.title).toBe(
      "You have 2 job offers",
    );
  });

  it("asks for installation photos before a trip, on the job they belong to", () => {
    expect(presentHomeWork(work({}, { photoStatus: "installation_required" }))).toMatchObject({
      start: false,
      action: { label: "Send installation photos", href: `/driver/assignments#photos-${job.id}` },
    });
  });

  it("withholds Start, and says why, when the photos couldn't be checked", () => {
    expect(presentHomeWork(work({}, { photoStatus: "unavailable" }))).toMatchObject({
      start: false,
      text: ["We couldn't check your installation photos.", "You can't start a trip yet."],
      action: { label: "Check photos" },
    });
  });

  it("leads to the live trip, and says now what stops the next one", () => {
    expect(presentHomeWork(work(onTrip))).toMatchObject({
      text: ["You're on a trip now."],
      action: { label: "View live trip", href: "/driver/track" },
    });
    expect(
      presentHomeWork(
        work({ ...onTrip, personPayee: { state: "available", value: "licence_expired" } }),
      ).text,
    ).toEqual([
      "You're on a trip now.",
      "Your licence has expired.",
      "You can't take jobs or start trips until you renew it.",
    ]);
  });

  it("shows the server's own refusal, with support, whether or not the job could be read", () => {
    const currentJobError = "You have two running jobs. Contact support.";
    expect(presentHomeWork(work({}, { currentJobError }))).toMatchObject({
      heading: "Abuja Pilot",
      text: [],
      alert: currentJobError,
      action: { label: "Contact Terrax Media" },
    });
    expect(
      presentHomeWork(work({ activation: { state: "unavailable" } }, { currentJobError })).heading,
    ).toBe("Your job");
  });

  it("leads to the job that hasn't started, or to the photos it is waiting for", () => {
    const accepted = {
      offers: { state: "available", value: { ...noOffers, accepted: 1 } },
      activation: { state: "available", value: null },
    } as const;
    expect(presentHomeWork(work(accepted))).toMatchObject({
      heading: "Your job hasn't started yet",
      action: { label: "See job", href: "/driver/assignments" },
    });
    expect(
      presentHomeWork(work(accepted, { photoStatus: "installation_required" })).action,
    ).toEqual({ label: "Send installation photos", href: "/driver/assignments" });
  });

  it("says trips are paused, and still asks for photos that are owed", () => {
    expect(presentHomeWork(work({ tripsPaused: true }))).toMatchObject({
      text: [TRIPS_PAUSED],
      start: false,
      action: undefined,
    });
    expect(
      presentHomeWork(work({ tripsPaused: true }, { photoStatus: "installation_required" })).action,
    ).toMatchObject({ label: "Send installation photos" });
  });

  it("says trips are paused beside another problem, which won't restart them", () => {
    const card = presentHomeWork(
      work({
        tripsPaused: true,
        personPayee: { state: "available", value: "documents_expired" },
      }),
    );
    expect(card.text).toEqual([
      "A document has expired",
      "You can't take jobs or start trips until you renew it.",
      TRIPS_PAUSED,
    ]);
    expect(card.action).toMatchObject({ label: "Send new documents" });
  });

  it("tells a driver without a job when pay starts, and asks where they drive if unknown", () => {
    const waiting = presentHomeWork(work(noJob));
    expect(waiting.job).toBeNull();
    expect(waiting.text).toEqual([
      "You're all set. We'll message you when a job is ready.",
      "Pay starts only once a campaign is running on your car.",
    ]);
    expect(waiting.action).toBeUndefined();

    expect(presentHomeWork(work(noJob, { needsUsualAreas: true }))).toMatchObject({
      heading: waiting.heading,
      text: [
        "Add where you usually drive so we can find a job for you.",
        "Pay starts only once a campaign is running on your car.",
      ],
      action: { label: "Add where you drive", href: "/driver/profile#details" },
    });
  });

  it("offers no phone set-up to a suspended driver, who can't make trips", () => {
    expect(
      presentHomeWork(work({ profile: { state: "available", value: "suspended" } })),
    ).toMatchObject({ heading: "Abuja Pilot", phoneSetup: false });
  });

  it("leads to an open offer", () => {
    expect(
      presentHomeWork(
        work({ ...noJob, offers: { state: "available", value: { ...noOffers, offered: 1 } } }),
      ),
    ).toMatchObject({
      heading: "You have a job offer",
      action: { label: "See offer", href: "/driver/assignments" },
    });
  });
});
