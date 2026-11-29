import { View } from "react-native";

/**
 * Jobs and Earnings never render natively in PR1: pressing their tab opens
 * the website page instead (DriverPortal `tabPress`). This empty view only satisfies
 * the navigator until each stage brings its own screen.
 */
export function WebsitePageScreen() {
  return <View />;
}
