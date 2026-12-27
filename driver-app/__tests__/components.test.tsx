import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Button } from "../src/components/Button";
import { Field } from "../src/components/Field";
import { Notice } from "../src/components/Notice";
import { PasswordField } from "../src/components/PasswordField";

describe("basic components", () => {
  it("Button presses and honours disabled", async () => {
    const onPress = jest.fn();
    await render(
      <>
        <Button title="Start trip" size="large" onPress={onPress} />
        <Button title="Decline" variant="danger" disabled onPress={onPress} />
        <Button title="Back" variant="ghost" onPress={onPress} />
      </>,
    );
    await fireEvent.press(screen.getByRole("button", { name: "Start trip" }));
    await fireEvent.press(screen.getByRole("button", { name: "Decline" }));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Decline" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("Field shows its label and error", async () => {
    const onChangeText = jest.fn();
    await render(<Field label="Email" error="Enter your email." onChangeText={onChangeText} />);
    await fireEvent.changeText(screen.getByLabelText("Email"), "a@example.com");
    await fireEvent(screen.getByLabelText("Email"), "focus");
    await fireEvent(screen.getByLabelText("Email"), "blur");
    expect(onChangeText).toHaveBeenCalledWith("a@example.com");
    expect(screen.getByRole("alert")).toHaveProperty("props.children", "Enter your email.");
  });

  it("PasswordField shows and hides what was typed with its eye button", async () => {
    await render(<PasswordField label="Password" value="a-long-password" onChangeText={jest.fn()} />);
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(true);
    await fireEvent.press(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(false);
    await fireEvent.press(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(true);
  });

  it("PasswordField keeps what was typed through show, edit and hide, with no autocorrect", async () => {
    function Typed() {
      const [value, setValue] = useState("");
      return <PasswordField label="Password" value={value} onChangeText={setValue} />;
    }
    await render(<Typed />);
    await fireEvent.changeText(screen.getByLabelText("Password"), "first-part");
    await fireEvent.press(screen.getByRole("button", { name: "Show password" }));
    await fireEvent.changeText(screen.getByLabelText("Password"), "first-part-and-more");
    await fireEvent.press(screen.getByRole("button", { name: "Hide password" }));
    const field = screen.getByLabelText("Password");
    expect(field.props.value).toBe("first-part-and-more");
    expect(field.props).toMatchObject({ secureTextEntry: true, autoCorrect: false, spellCheck: false });
  });

  it("PasswordField's eye button is off while the field can't be edited", async () => {
    await render(<PasswordField label="Password" editable={false} />);
    await fireEvent.press(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(true);
  });

  it("Notice says what couldn't be loaded and retries", async () => {
    const onRetry = jest.fn();
    await render(
      <Notice
        title="Earnings unavailable"
        detail="We couldn't load what you've earned."
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Earnings unavailableWe couldn't load what you've earned.",
    );
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalled();
  });
});
