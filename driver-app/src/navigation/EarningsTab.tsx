import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { EarningsScreen } from "../screens/EarningsScreen";
import { TripEarningsScreen } from "../screens/TripEarningsScreen";
import type { EarningsStackParamList } from "./types";

const Stack = createNativeStackNavigator<EarningsStackParamList>();

/**
 * The website's `/driver/earnings` and `/driver/earnings/trips/{id}`: both inside the
 * portal (its header and tab bar stay), with the trip page above the list so Back
 * returns to it, as the browser does. Each page draws its own "← Earnings" link.
 */
export function EarningsTab() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="EarningsList" component={EarningsScreen} />
      <Stack.Screen name="TripEarnings" component={TripEarningsScreen} />
    </Stack.Navigator>
  );
}
