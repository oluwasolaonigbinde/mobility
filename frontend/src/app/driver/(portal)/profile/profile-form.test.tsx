import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileForm } from "./profile-form";

const actionMock = vi.hoisted(() => vi.fn());

vi.mock("@/app/driver/actions", () => ({ updateProfileAction: actionMock }));

describe("ProfileForm", () => {
  beforeEach(() => {
    actionMock.mockReset();
  });

  it("keeps the typed details when the save is refused", async () => {
    actionMock.mockResolvedValue({ error: "We couldn't save your details. Try again." });
    const user = userEvent.setup();
    render(
      <ProfileForm
        defaults={{ license_number: "ABJ-OLD-1", service_city: "Abuja", country_code: "NG" }}
      />,
    );

    const licence = screen.getByLabelText("Licence number");
    const city = screen.getByLabelText("City you drive in");
    await user.clear(licence);
    await user.type(licence, "ABJ-NEW-2");
    await user.clear(city);
    await user.type(city, "Lagos");
    await user.click(screen.getByRole("button", { name: "Save details" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't save your details. Try again.",
    );
    expect(licence).toHaveValue("ABJ-NEW-2");
    expect(city).toHaveValue("Lagos");
    expect(actionMock).toHaveBeenCalledTimes(1);
    // Without its script the form must still post to the action, never fall back to a GET.
    expect(city.closest("form")).toHaveAttribute("action");
    const sent = actionMock.mock.calls[0]![1] as FormData;
    expect(sent.get("license_number")).toBe("ABJ-NEW-2");
    expect(sent.get("service_city")).toBe("Lagos");
    expect(sent.get("country_code")).toBe("NG");
  });
});
