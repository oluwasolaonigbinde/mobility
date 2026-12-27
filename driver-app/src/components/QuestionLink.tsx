import { StyleSheet, View } from "react-native";
import { AppText } from "./Text";
import { TextLink } from "./TextLink";

/** The website's `AuthLink`: one line with a question and the screen that answers it. */
export function QuestionLink({ question, title, onPress }: { question: string; title: string; onPress: () => void }) {
  return (
    <View style={styles.line}>
      <AppText variant="muted">{question}</AppText>
      <TextLink title={title} onPress={onPress} />
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 4 },
});
