import { useNavigation } from "@react-navigation/native";
import { useCallback } from "react";
import { Linking } from "react-native";
import { isUuidParam } from "@web/lib/api/route-params";
import { log } from "../log/logger";
import { useAppConfig } from "./AppConfigContext";
import { websitePathUrl } from "./web-links";

/**
 * Opens a web driver link (`/driver/...`) the way the app can: the pages ported so far
 * open natively, everything else opens on the website (contract §11 item 16).
 */
export function useDriverLink(): (href: string) => void {
  const navigation = useNavigation();
  const { websiteBaseUrl } = useAppConfig();
  return useCallback(
    (href: string) => {
      const [beforeHash = ""] = href.split("#");
      const [path = "", query = ""] = beforeHash.split("?");
      const tripId = /^\/driver\/earnings\/trips\/([^/]+)$/.exec(path)?.[1];
      const complaintId = /^\/driver\/help\/([^/]+)$/.exec(path)?.[1];
      if (path === "/driver") navigation.navigate("Portal", { screen: "Home" });
      else if (path === "/driver/assignments") {
        // `#photos-…` only scrolls on the website; the job with a photo task is listed first.
        const assignmentId = new URLSearchParams(query).get("assignment_id") ?? undefined;
        navigation.navigate("Portal", { screen: "Jobs", params: assignmentId ? { assignmentId } : {} });
      }
      else if (path === "/driver/earnings")
        navigation.navigate("Portal", { screen: "Earnings", params: { screen: "EarningsList" } });
      else if (tripId && isUuidParam(tripId))
        navigation.navigate("Portal", { screen: "Earnings", params: { screen: "TripEarnings", params: { tripId } } });
      else if (path === "/driver/help")
        navigation.navigate("Portal", { screen: "Help", params: { screen: "HelpList" } });
      else if (complaintId && isUuidParam(complaintId))
        navigation.navigate("Portal", {
          screen: "Help",
          params: { screen: "Conversation", params: { complaintId } },
        });
      else if (path === "/driver/track") navigation.navigate("Portal", { screen: "Track" });
      else if (path === "/driver/profile") navigation.navigate("Portal", { screen: "Profile" });
      else if (path === "/driver/capabilities") navigation.navigate("PhoneCheck");
      else {
        try {
          void Linking.openURL(websitePathUrl(websiteBaseUrl, href));
        } catch {
          log.warn("link_refused");
        }
      }
    },
    [navigation, websiteBaseUrl],
  );
}
