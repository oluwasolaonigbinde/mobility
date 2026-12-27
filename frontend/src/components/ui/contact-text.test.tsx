import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ContactText } from "./contact-text";

it("makes Terrax Media a mail link and keeps the words", () => {
  const { container } = render(
    <ContactText>Emails are off. Contact Terrax Media for help.</ContactText>,
  );
  expect(container).toHaveTextContent("Emails are off. Contact Terrax Media for help.");
  expect(screen.getByRole("link", { name: "Terrax Media" })).toHaveAttribute(
    "href",
    "mailto:terraxmediacompany@gmail.com",
  );
});

it("leaves a message that names nobody alone, and shows nothing for no message", () => {
  const { container, rerender } = render(<ContactText>Try again.</ContactText>);
  expect(container).toHaveTextContent("Try again.");
  expect(screen.queryByRole("link")).toBeNull();
  rerender(<ContactText />);
  expect(container).toBeEmptyDOMElement();
});
