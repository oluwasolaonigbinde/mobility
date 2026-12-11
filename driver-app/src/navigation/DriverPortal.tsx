import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import type { NavigationProp } from "@react-navigation/native";
import { useEffect } from "react";
import { purgeTempFiles } from "../jobs/temp-files";
import { NotificationCenterProvider } from "../notifications/NotificationCenter";
import { useSession } from "../runtime/hooks";
import { HomeScreen } from "../screens/HomeScreen";
import { JobsScreen } from "../screens/JobsScreen";
import { ProfileScreen } from "../screens/ProfileScreen";
import { TrackScreen } from "../screens/TrackScreen";
import { EarningsTab } from "./EarningsTab";
import { Header } from "./Header";
import { HelpTab } from "./HelpTab";
import { LapseBanner } from "./LapseBanner";
import { TabBar } from "./TabBar";
import type { TabParamList } from "./types";

const Tab = createBottomTabNavigator<TabParamList>();

/** The web driver portal layout: header, content, bottom tab bar. */
export function DriverPortal() {
  const { status, driverId } = useSession();
  // Temporary photos and artwork never outlive the driver they belong to: they are
  // cleared when the portal opens, when another driver signs in, and on sign-out.
  useEffect(() => {
    purgeTempFiles();
    return () => purgeTempFiles();
  }, [driverId]);

  return (
    // Keyed by the driver: another driver never sees the last one's notices.
    <NotificationCenterProvider key={driverId ?? "none"}>
    <Tab.Navigator
      initialRouteName="Home"
      backBehavior="history"
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={({ navigation }: { navigation: NavigationProp<TabParamList> }) => ({
        header: () => (
          <>
            <Header onHome={() => navigation.navigate("Home")} />
            {/* Signed out mid-trip: recording carries on, sending waits for sign-in. */}
            {status === "lapsed" ? <LapseBanner /> : null}
          </>
        ),
      })}
      screenListeners={({ route, navigation }) => ({
        tabPress: (event) => {
          if (route.name === "Jobs") {
            // The tab shows every job, as the website's Jobs link does.
            event.preventDefault();
            navigation.navigate("Jobs", {});
          } else if (route.name === "Earnings") {
            // The tab shows the daily list, as the website's Earnings link does.
            event.preventDefault();
            navigation.navigate("Earnings", { screen: "EarningsList" });
          } else if (route.name === "Help") {
            // The tab opens the Help page itself, not the last conversation.
            event.preventDefault();
            navigation.navigate("Help", { screen: "HelpList" });
          }
        },
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ title: "Home" }} />
      <Tab.Screen name="Jobs" component={JobsScreen} options={{ title: "Jobs" }} />
      <Tab.Screen name="Track" component={TrackScreen} options={{ title: "Track" }} />
      <Tab.Screen name="Earnings" component={EarningsTab} options={{ title: "Earnings" }} />
      <Tab.Screen name="Profile" component={ProfileScreen} options={{ title: "Profile" }} />
      <Tab.Screen name="Help" component={HelpTab} options={{ title: "Help" }} />
    </Tab.Navigator>
    </NotificationCenterProvider>
  );
}
