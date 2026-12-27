import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const ApplicationJourney = vi.hoisted(() =>
  vi.fn(
    ({
      requestedStep,
      fleet,
      terms,
    }: {
      requestedStep?: string;
      fleet?: { name: string };
      terms: ReactNode;
    }) => (
      <>
        <p>Journey step: {requestedStep ?? "none"}</p>
        <p>Joining: {fleet?.name ?? "nobody"}</p>
        {terms}
      </>
    ),
  ),
);
vi.mock("./application-journey", () => ({ ApplicationJourney }));

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));

import { ApiError } from "@/lib/api/errors";
import ApplyPage from "./page";

const NO_WAITING_LIST =
  "There is no waiting list. We accept you once your details, documents and car pass our checks. Pay starts only once a campaign is running on your car. Paid every week, usually on Monday, for the week that ended on Sunday.";

async function renderStep(step?: string) {
  render(await ApplyPage({ searchParams: Promise.resolve(step ? { step } : {}) }));
}

describe("a fleet's joining link", () => {
  const open = async (fleet: string | string[]) =>
    render(await ApplyPage({ searchParams: Promise.resolve({ fleet }) }));

  it("names the fleet", async () => {
    get.mockResolvedValueOnce({ data: { name: "Eko Cabs" } });
    await open("c0de");
    expect(get).toHaveBeenCalledWith("/api/v1/auth/fleets/{join_code}", {
      params: { path: { join_code: "c0de" } },
    });
    expect(screen.getByText("Joining: Eko Cabs")).toBeInTheDocument();
  });

  it.each([
    [
      new ApiError(404, { code: "FLEET_LINK_INVALID", message: "raw" }),
      /This joining link doesn't work\. Check it with the fleet\./,
    ],
    [new Error("down"), /Try again in a few minutes/],
  ])("shows no form for a link it can't use", async (error, words) => {
    get.mockRejectedValueOnce(error);
    await open("c0de");
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.getByRole("link", { name: "Apply without a fleet" })).toHaveAttribute(
      "href",
      "/apply",
    );
    expect(screen.queryByText(/Journey step/)).toBeNull();
  });
});

describe("public driver application page", () => {
  it("hands the journey what being accepted means, and links home", async () => {
    await renderStep();

    expect(screen.getByText("Journey step: none")).toBeInTheDocument();
    expect(screen.getByText(NO_WAITING_LIST)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Cardvert/ })).toHaveAttribute("href", "/");
    expect(screen.getByText("Joining: nobody")).toBeInTheDocument();
  });

  it("passes the requested step to the journey, which decides what it may show", async () => {
    await renderStep("car");
    expect(screen.getByText("Journey step: car")).toBeInTheDocument();
  });
});
