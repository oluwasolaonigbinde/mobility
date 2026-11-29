import { Text, type TextProps, type TextStyle } from "react-native";
import { colors, fonts, text } from "../theme/tokens";

type Variant = "body" | "small" | "muted" | "label" | "title" | "h1" | "h2" | "h3" | "micro";

/** Typography matching the driver portal: Poppins headings, Inter body, no tracking or uppercase. */
const variants: Record<Variant, TextStyle> = {
  body: { ...text.base, fontFamily: fonts.sans, color: colors.ink },
  small: { ...text.sm, fontFamily: fonts.sans, color: colors.ink },
  muted: { ...text.sm, fontFamily: fonts.sans, color: colors.muted },
  label: { ...text.sm, fontFamily: fonts.sansMedium, color: colors.ink },
  // The sign-in and account pages' `text-4xl` heading.
  title: { ...text["4xl"], fontFamily: fonts.display, color: colors.ink },
  h1: { ...text["2xl"], fontFamily: fonts.display, color: colors.ink },
  h2: { ...text.xl, fontFamily: fonts.display, color: colors.ink },
  h3: { ...text.lg, fontFamily: fonts.sansSemibold, color: colors.ink },
  micro: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.amber },
};

export function AppText({ variant = "body", style, ...props }: TextProps & { variant?: Variant }) {
  const heading = variant === "title" || variant === "h1" || variant === "h2" || variant === "h3";
  return (
    <Text
      accessibilityRole={heading ? "header" : undefined}
      style={[variants[variant], style]}
      {...props}
    />
  );
}
