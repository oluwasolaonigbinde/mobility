import { describe, expect, it } from "vitest";
import {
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
    expect(journey.standing).not.toBe("READY");
    const step = journey.steps.find(({ id }) => id === "activation");
    expect(step).toMatchObject({
      state: "pending",
      title: "New trips are paused for now. This page will show when you can drive again.",
    });
    expect(JSON.stringify([journey.summary, step, journey.steps.at(-1)])).not.toMatch(
      /pay |paid|owed|approv|advertiser/i,
    );
  });

  it("claims readiness only when every current authority agrees", () => {
    const journey = projectDriverCampaignJourney(readyFacts());

    expect(journey.standing).toBe("READY");
    expect(journey.canStart).toBe(true);
    expect(journey.steps.map((step) => step.state)).toEqual([
      "complete",
      "complete",
      "complete",
      "complete",
      "complete",
      "current",
    ]);
  });

  it.each([
    ["licence_expired", "Your licence has expired"],
    ["documents_expired", "A document has expired"],
    ["documents_rejected", "Your new documents were not accepted"],
  ] as const)("blocks Start with the reason when the ID and bank code is %s", (code, title) => {
    const facts = readyFacts();
    facts.personPayee = { state: "available", value: code };

    const journey = projectDriverCampaignJourney(facts);
    const step = journey.steps.find((step) => step.id === "person_payee");

    expect(journey.standing).toBe("BLOCKED");
    expect(journey.canStart).toBe(false);
    expect(step).toMatchObject({ state: "blocked", title, detail: "Renew in Profile." });
  });

  it("asks a driver who left their fleet for bank details, not for a renewal", () => {
    const facts = readyFacts();
    facts.personPayee = { state: "available", value: "bank_details_missing" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.canStart).toBe(false);
    expect(journey.steps.find((step) => step.id === "person_payee")).toMatchObject({
      state: "blocked",
      title: "We need your bank details",
      detail: "You can't take jobs until we've checked them. Send them in Profile.",
    });
    expect(workBlockLine(["bank_details_missing", "no_approved_car"])).toBe(
      "You can't take jobs right now: we need your bank details and you have no approved car. Send them in Profile.",
    );
  });

  it("waits, without asking the driver to act, while new documents are checked", () => {
    const facts = readyFacts();
    facts.personPayee = { state: "available", value: "documents_in_review" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.standing).toBe("PENDING");
    expect(journey.canStart).toBe(false);
    expect(journey.steps.find((step) => step.id === "person_payee")?.title).toBe(
      "Your new documents are being checked",
    );
  });

  it("blocks Start for a job whose car approval expired, naming the car", () => {
    const facts = readyFacts();
    facts.vehicle = {
      state: "available",
      value: { plateNumber: "ABC-123", block: "car_approval_expired" },
    };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.standing).toBe("BLOCKED");
    expect(journey.canStart).toBe(false);
    expect(journey.steps.find((step) => step.id === "vehicle")?.title).toBe(
      "ABC-123 approval expired",
    );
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

    expect(journey.standing).toBe("TRACKING");
    expect(journey.hasCurrentTrip).toBe(true);
    expect(journey.steps.find((step) => step.id === "tracking")?.title).toBe("Trip in progress");
  });

  it("degrades when the car cannot be read, even if other rows look active", () => {
    const facts = readyFacts();
    facts.vehicle = { state: "unavailable" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.standing).toBe("DEGRADED");
    expect(journey.canStart).toBe(false);
    expect(journey.summary).not.toMatch(/ready/i);
  });

  it("degrades when assignment history looks active but canonical activation is absent", () => {
    const facts = readyFacts();
    facts.activation = { state: "available", value: null };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.standing).toBe("DEGRADED");
    expect(journey.canStart).toBe(false);
    expect(journey.steps.find((step) => step.id === "activation")?.title).toMatch(
      /needs attention/i,
    );
  });

  it("keeps a current trip manageable through degraded activation reads", () => {
    const facts = readyFacts();
    facts.activation = { state: "unavailable" };
    facts.trip = { state: "available", value: { id: "11111111-1111-4111-8111-111111111111" } };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.standing).toBe("TRACKING");
    expect(journey.hasCurrentTrip).toBe(true);
    expect(journey.canStart).toBe(false);
    expect(journey.steps.find((step) => step.id === "tracking")?.title).toBe("Trip in progress");
  });

  it("shows aggregate offer decisions without inventing a current item", () => {
    const facts = readyFacts();
    facts.offers = {
      state: "available",
      value: { ...emptyOffers, offered: 2, accepted: 1 },
    };
    facts.activation = { state: "available", value: null };

    const journey = projectDriverCampaignJourney(facts);
    const offer = journey.steps.find((step) => step.id === "offer");

    expect(journey.standing).toBe("PENDING");
    expect(offer?.detail).toContain("2 new offers to review");
    expect(offer?.detail).toContain("1 accepted, waiting to start");
  });

  it("withholds Start when current-trip authority is unavailable", () => {
    const facts = readyFacts();
    facts.trip = { state: "unavailable" };

    const journey = projectDriverCampaignJourney(facts);

    expect(journey.standing).toBe("DEGRADED");
    expect(journey.canStart).toBe(false);
    expect(journey.steps.find((step) => step.id === "tracking")?.title).toMatch(/unavailable/i);
  });
});
