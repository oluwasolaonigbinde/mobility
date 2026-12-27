import { describe, expect, it } from "vitest";
import {
  nextStep,
  projectDriverCampaignJourney,
  type DriverJourneyFacts,
  type OfferAuthority,
} from "./campaign-journey";
import { workBlockLine } from "./profile-views";

const assignment = {
  id: "22222222-2222-4222-8222-222222222222",
  campaignName: "Abuja Pilot",
  plateNumber: "ABC-123",
  vehicleId: "33333333-3333-4333-8333-333333333333",
};

const emptyOffers: OfferAuthority = {
  offered: 0,
  accepted: 0,
  active: 0,
  declined: 0,
  expired: 0,
  cancelled: 0,
  finished: 0,
};

function readyFacts(): DriverJourneyFacts {
  return {
    profile: { state: "available", value: "active" },
    personPayee: { state: "available", value: null },
    vehicle: { state: "available", value: { plateNumber: "ABC-123", block: null } },
    offers: { state: "available", value: { ...emptyOffers, active: 1 } },
    activation: { state: "available", value: assignment },
    tripsPaused: false,
    trip: { state: "available", value: null },
  };
}

describe("driver campaign journey authority projection", () => {
  it("never claims readiness while no new trip can start, and gives no reason", () => {
    const journey = projectDriverCampaignJourney({ ...readyFacts(), tripsPaused: true });

    expect(journey.canStart).toBe(false);
    const step = journey.steps.find(({ id }) => id === "activation");
    expect(step).toMatchObject({
      state: "pending",
      title: "New trips are paused for now. This page will show when you can drive again.",
    });
    expect(JSON.stringify(nextStep(journey))).not.toMatch(/pay |paid|owed|approv|advertiser/i);
  });

  it("claims readiness only when every current authority agrees", () => {
    const journey = projectDriverCampaignJourney(readyFacts());

    expect(journey.canStart).toBe(true);
    expect(nextStep(journey)).toBeUndefined();
    expect(journey.steps.map((step) => step.state)).toEqual([
      "complete",
      "complete",
      "complete",
      "complete",
      "complete",
      "complete",
    ]);
  });

  it.each([
    ["licence_expired", "Your licence has expired", "Send new licence"],
    ["documents_expired", "A document has expired", "Send new documents"],
    ["documents_rejected", "Your new documents were not accepted", "Send new documents"],
  ] as const)(
    "blocks Start, with the reason and the way out, when the ID and bank code is %s",
    (code, title, label) => {
      const facts = readyFacts();
      facts.personPayee = { state: "available", value: code };

      const journey = projectDriverCampaignJourney(facts);

      expect(journey.canStart).toBe(false);
      expect(nextStep(journey)).toMatchObject({
        id: "person_payee",
        state: "blocked",
        title,
        action: { label, href: "/driver/profile#documents" },
      });
    },
  );

  it("asks a driver who left their fleet for bank details, not for a renewal", () => {
    const facts = readyFacts();
    facts.personPayee = { state: "available", value: "bank_details_missing" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.canStart).toBe(false);
    expect(journey.steps.find((step) => step.id === "person_payee")).toMatchObject({
      state: "blocked",
      title: "We need your bank details",
      detail: "You can't take jobs until we've checked them.",
      action: { label: "Send bank details", href: "/driver/profile#documents" },
    });
    expect(workBlockLine(["bank_details_missing", "no_approved_car"])).toBe(
      "You can't take jobs right now: we need your bank details and you have no approved car. Send them in Profile.",
    );
  });

  it("waits, without asking the driver to act, while new documents are checked", () => {
    const facts = readyFacts();
    facts.personPayee = { state: "available", value: "documents_in_review" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.canStart).toBe(false);
    expect(nextStep(journey)).toMatchObject({
      state: "current",
      title: "Your new documents are being checked",
    });
    expect(nextStep(journey)?.action).toBeUndefined();
  });

  it("blocks Start for a job whose car approval expired, naming the car", () => {
    const facts = readyFacts();
    facts.vehicle = {
      state: "available",
      value: { plateNumber: "ABC-123", block: "car_approval_expired" },
    };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.canStart).toBe(false);
    expect(nextStep(journey)).toMatchObject({
      state: "blocked",
      title: "The approval for ABC-123 has expired",
    });
  });

  it.each([
    ["car_in_review", "ABC-123 is being checked", "current"],
    ["no_approved_car", "ABC-123 is not approved", "blocked"],
    ["car_rejected", "The documents for ABC-123 were not accepted", "blocked"],
  ] as const)("names the car when it is held by %s", (block, title, state) => {
    const facts = readyFacts();
    facts.vehicle = { state: "available", value: { plateNumber: "ABC-123", block } };

    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({ state, title });
  });

  it.each([
    ["rejected", "Your application wasn't accepted"],
    ["suspended", "Account suspended"],
  ] as const)("blocks a driver whose account is %s and leads to support", (value, title) => {
    const facts = readyFacts();
    facts.profile = { state: "available", value };

    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      state: "blocked",
      title,
      action: { label: "Contact Terrax Media" },
    });
  });

  it("asks for details that were never sent, and never guesses at ones it can't read", () => {
    const facts = readyFacts();
    facts.personPayee = { state: "absent" };
    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      state: "pending",
      title: "We need your details",
    });

    facts.personPayee = { state: "unavailable" };
    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      state: "degraded",
      title: "We couldn't check your documents",
    });
  });

  it("waits for documents that aren't approved yet", () => {
    const facts = readyFacts();
    facts.personPayee = { state: "available", value: "documents_not_approved" };

    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      state: "pending",
      detail: "You can't take jobs until they are.",
    });
  });

  it("treats a driver with no job history as waiting, and two running jobs as a problem", () => {
    const facts = readyFacts();
    facts.activation = { state: "available", value: null };
    facts.offers = { state: "absent" };
    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      id: "offer",
      state: "pending",
    });

    facts.offers = { state: "available", value: { ...emptyOffers, active: 2 } };
    const journey = projectDriverCampaignJourney(facts);
    expect(journey.canStart).toBe(false);
    expect(nextStep(journey)).toMatchObject({
      id: "offer",
      action: { label: "Contact Terrax Media" },
    });
  });

  it("counts the offers a driver has to answer", () => {
    const facts = readyFacts();
    facts.activation = { state: "available", value: null };
    facts.offers = { state: "available", value: { ...emptyOffers, offered: 2 } };

    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      title: "You have 2 job offers",
      action: { label: "See offers" },
    });
  });

  it("names the driver's car reason when no job is running", () => {
    const facts = readyFacts();
    facts.offers = { state: "available", value: emptyOffers };
    facts.activation = { state: "available", value: null };
    facts.vehicle = { state: "available", value: { block: "no_approved_car" } };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.steps.find((step) => step.id === "vehicle")).toMatchObject({
      state: "blocked",
      title: "You have no approved car",
    });
  });

  it("keeps an open trip finishable after the licence lapses", () => {
    const facts = readyFacts();
    facts.personPayee = { state: "available", value: "licence_expired" };
    facts.trip = { state: "available", value: { id: "11111111-1111-4111-8111-111111111111" } };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.hasCurrentTrip).toBe(true);
    expect(journey.canStart).toBe(false);
  });

  it("degrades when the car cannot be read, even if other rows look active", () => {
    const facts = readyFacts();
    facts.vehicle = { state: "unavailable" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.canStart).toBe(false);
    expect(nextStep(journey)).toMatchObject({ id: "vehicle", state: "degraded" });
  });

  it("degrades when assignment history looks active but canonical activation is absent", () => {
    const facts = readyFacts();
    facts.activation = { state: "available", value: null };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.canStart).toBe(false);
    expect(nextStep(journey)).toMatchObject({
      id: "activation",
      state: "degraded",
      title: "There's a problem with your job",
      action: { label: "Contact Terrax Media" },
    });
  });

  it("keeps a current trip manageable through degraded activation reads", () => {
    const facts = readyFacts();
    facts.activation = { state: "unavailable" };
    facts.trip = { state: "available", value: { id: "11111111-1111-4111-8111-111111111111" } };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.hasCurrentTrip).toBe(true);
    expect(journey.canStart).toBe(false);
  });

  it.each([
    [1, "You have a job offer", "See offer"],
    [2, "You have 2 job offers", "See offers"],
  ])("leads with %s waiting offers when there is no job yet", (offered, title, label) => {
    const facts = readyFacts();
    facts.offers = { state: "available", value: { ...emptyOffers, offered } };
    facts.activation = { state: "available", value: null };

    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      id: "offer",
      state: "current",
      title,
      action: { label, href: "/driver/assignments" },
    });
  });

  it("waits for an accepted job to start, even with another offer open", () => {
    const facts = readyFacts();
    facts.offers = { state: "available", value: { ...emptyOffers, offered: 2, accepted: 1 } };
    facts.activation = { state: "available", value: null };

    expect(nextStep(projectDriverCampaignJourney(facts))).toMatchObject({
      id: "activation",
      state: "current",
      title: "Your job hasn't started yet",
    });
  });

  it("withholds Start when current-trip authority is unavailable", () => {
    const facts = readyFacts();
    facts.trip = { state: "unavailable" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.canStart).toBe(false);
    expect(nextStep(journey)).toMatchObject({ id: "tracking", state: "degraded" });
  });
});
