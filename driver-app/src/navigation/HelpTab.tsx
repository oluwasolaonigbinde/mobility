import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { ComplaintScreen } from "../screens/ComplaintScreen";
import { HelpScreen } from "../screens/HelpScreen";
import type { HelpStackParamList } from "./types";

const Stack = createNativeStackNavigator<HelpStackParamList>();

/**
 * The website's `/driver/help` and `/driver/help/{id}`: both inside the portal (its
 * header and tab bar stay; no tab is lit, as on the website, where Help is a header
 * link), with a conversation above the list so Back returns to it.
 */
export function HelpTab() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="HelpList" component={HelpScreen} />
      <Stack.Screen name="Conversation" component={ComplaintScreen} />
    </Stack.Navigator>
  );
}
