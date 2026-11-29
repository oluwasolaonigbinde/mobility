import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import type { NavigationProp } from "@react-navigation/native";
import { useCallback, useEffect } from "react";
import { purgeTempFiles } from "../jobs/temp-files";
import { useSession } from "../runtime/hooks";
import { HomeScreen } from "../screens/HomeScreen";
import { JobsScreen } from "../screens/JobsScreen";
import { ProfileScreen } from "../screens/ProfileScreen";
import { TrackScreen } from "../screens/TrackScreen";
import { WebsitePageScreen } from "../screens/WebsitePageScreen";
import { useAppConfig } from "./AppConfigContext";
import { Header } from "./Header";
import { LapseBanner } from "./LapseBanner";
import { TabBar } from "./TabBar";
import type { TabParamList } from "./types";
import { openWebsitePage, type WebsitePage } from "./web-links";

const Tab = createBottomTabNavigator<TabParamList>();

/** Tabs whose native screens arrive in later stages open the website page instead. */
const WEBSITE_TABS: Partial<Record<keyof TabParamList, WebsitePage>> = {
  Earnings: "earnings",
};

/** The web driver portal layout: header, content, bottom tab bar. */
export function DriverPortal() {
  const { websiteBaseUrl } = useAppConfig();
  const { status, driverId } = useSession();
  const open = useCallback((page: WebsitePage) => void openWebsitePage(websiteBaseUrl, page), [websiteBaseUrl]);
  // Temporary photos and artwork never outlive the driver they belong to: they are
  // cleared when the portal opens, when another driver signs in, and on sign-out.
  useEffect(() => {
    purgeTempFiles();
    return () => purgeTempFiles();
  }, [driverId]);

  return (
    <Tab.Navigator
      initialRouteName="Home"
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={({ navigation }: { navigation: NavigationProp<TabParamList> }) => ({
        header: () => (
          <>
            <Header
              onHome={() => navigation.navigate("Home")}
              onHelp={() => open("help")}
              onNotifications={() => open("notifications")}
            />
            {/* Signed out mid-trip: recording carries on, sending waits for sign-in. */}
            {status === "lapsed" ? <LapseBanner /> : null}
          </>
        ),
      })}
      screenListeners={({ route, navigation }) => ({
        tabPress: (event) => {
          const page = WEBSITE_TABS[route.name];
          if (route.name === "Jobs") {
            // The tab shows every job, as the website's Jobs link does.
            event.preventDefault();
            navigation.navigate("Jobs", {});
            return;
          }
          if (!page) return;
          event.preventDefault();
          open(page);
        },
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ title: "Home" }} />
      <Tab.Screen name="Jobs" component={JobsScreen} options={{ title: "Jobs" }} />
      <Tab.Screen name="Track" component={TrackScreen} options={{ title: "Track" }} />
      <Tab.Screen name="Earnings" component={WebsitePageScreen} options={{ title: "Earnings" }} />
      <Tab.Screen name="Profile" component={ProfileScreen} options={{ title: "Profile" }} />
    </Tab.Navigator>
  );
}
