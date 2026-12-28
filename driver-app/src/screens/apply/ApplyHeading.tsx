import type { ReactNode } from "react";
import { StyleSheet } from "react-native";
import { AppText } from "../../components/Text";

/** The website's `app/apply/apply-heading.tsx`: the screen's heading, which follows where the applicant is. */
export function ApplyHeading({ children }: { children: ReactNode }) {
  return (
    <AppText variant="title" style={styles.heading}>
      {children}
    </AppText>
  );
}

const styles = StyleSheet.create({ heading: { marginTop: 24 } });
