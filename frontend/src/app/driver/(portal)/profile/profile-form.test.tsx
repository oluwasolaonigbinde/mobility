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
        defaults={{ license_number: "ABJ-OLD-1", usual_areas: ["wuse_ii"], country_code: "NG" }}
      />,
    );

    // The chosen areas show as words until the driver wants to change them.
    expect(screen.getByText("Wuse II", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByLabelText("Jabi")).not.toBeVisible();
    await user.click(screen.getByRole("button", { name: "Change usual areas" }));
    const licence = screen.getByLabelText("Licence number");
    const wuse = screen.getByRole("checkbox", { name: "Wuse II" });
    const jabi = screen.getByRole("checkbox", { name: "Jabi" });
    expect(wuse).toBeChecked();
    await user.clear(licence);
    await user.type(licence, "ABJ-NEW-2");
    await user.click(wuse);
    await user.click(jabi);
    await user.click(screen.getByRole("button", { name: "Save details" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't save your details. Try again.",
    );
    expect(licence).toHaveValue("ABJ-NEW-2");
    expect(jabi).toBeChecked();
    expect(wuse).not.toBeChecked();
    expect(actionMock).toHaveBeenCalledTimes(1);
    // Without its script the form must still post to the action, never fall back to a GET.
    expect(jabi.closest("form")).toHaveAttribute("action");
    const sent = actionMock.mock.calls[0]![1] as FormData;
    expect(sent.get("license_number")).toBe("ABJ-NEW-2");
    expect(sent.getAll("usual_areas")).toEqual(["jabi"]);
    expect(sent.get("country_code")).toBe("NG");
  });

  it("sends the areas that weren't opened, and says when the details are saved", async () => {
    actionMock.mockResolvedValue({ saved: true });
    const user = userEvent.setup();
    render(
      <ProfileForm
        defaults={{ license_number: "ABJ-1", usual_areas: ["wuse_ii"], country_code: "NG" }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    const sent = actionMock.mock.calls[0]![1] as FormData;
    expect(sent.getAll("usual_areas")).toEqual(["wuse_ii"]);
    // A new edit isn't saved yet.
    await user.type(screen.getByLabelText("Licence number"), "2");
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("shows the boxes at once to a driver with no area", () => {
    render(<ProfileForm defaults={{ license_number: "", usual_areas: [], country_code: "NG" }} />);
    expect(screen.getByRole("checkbox", { name: "Jabi" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Change usual areas" })).not.toBeInTheDocument();
  });
});
