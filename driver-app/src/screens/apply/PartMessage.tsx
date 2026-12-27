import { useEffect, useRef } from "react";
import { View, type ViewInstance } from "react-native";
import { FormMessage } from "../../components/FormMessage";
import { useShowPart } from "../Screen";

/** What is wrong with the part of the form above it. Each time it is said, the page goes to it. */
export function PartMessage({ problem }: { problem: { message: string } }) {
  const showPart = useShowPart();
  const place = useRef<ViewInstance>(null);
  useEffect(() => showPart(place.current), [problem, showPart]);
  return (
    <View ref={place} collapsable={false}>
      <FormMessage text={problem.message} />
    </View>
  );
}
