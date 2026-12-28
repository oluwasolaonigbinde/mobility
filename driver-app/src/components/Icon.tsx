import { StyleSheet, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { colors } from "../theme/tokens";

/**
 * Line icons from the website's `components/brand/portal-icon.tsx` and the
 * notification bell in `components/notifications/notification-center.tsx`
 * (same 24×24 paths, stroke 1.8 / 1.75).
 */
const icons = {
  home: { paths: ["m3 10 9-7 9 7v11h-6v-7H9v7H3Z"] },
  megaphone: { paths: ["M3 10h4l11-5v14L7 14H3ZM7 14l2 7h4l-3-6M21 8v8"] },
  wallet: { paths: ["M4 7h16v14H4V5l13-2v4M16 12h5v5h-5Z", "M18 14.5h.01"] },
  pin: {
    paths: ["M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z"],
    circle: { cx: 12, cy: 10, r: 2.5 },
  },
  user: {
    paths: ["M4 22v-3a8 8 0 0 1 16 0v3"],
    circle: { cx: 12, cy: 7, r: 4 },
  },
  car: {
    paths: ["m5 10 2-6h10l2 6M3 10h18v8H3ZM5 18v3M19 18v3M6 14h2M16 14h2"],
  },
  check: { paths: ["m5 12 4 4L19 6"] },
  help: {
    paths: ["M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17v.1"],
    circle: { cx: 12, cy: 12, r: 9 },
  },
  close: { paths: ["m6 6 12 12M18 6 6 18"] },
  right: { paths: ["m9 5 7 7-7 7"] },
  down: { paths: ["m6 9 6 6 6-6"] },
  bell: {
    paths: ["M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9", "M10 21h4"],
    strokeWidth: 1.75,
  },
  // The website's password eye button (components/ui/password-field.tsx).
  eye: { paths: ["M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"], circle: { cx: 12, cy: 12, r: 3 } },
  eyeOff: { paths: ["M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z", "M4 4l16 16"], circle: { cx: 12, cy: 12, r: 3 } },
} as const satisfies Record<
  string,
  {
    paths: readonly string[];
    circle?: { cx: number; cy: number; r: number };
    strokeWidth?: number;
  }
>;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 20, color = colors.ink }: { name: IconName; size?: number; color?: string }) {
  const icon: (typeof icons)[IconName] = icons[name];
  const strokeWidth = "strokeWidth" in icon ? icon.strokeWidth : 1.8;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {icon.paths.map((d) => (
        <Path key={d} d={d} />
      ))}
      {"circle" in icon ? <Circle cx={icon.circle.cx} cy={icon.circle.cy} r={icon.circle.r} /> : null}
    </Svg>
  );
}

const TILE_TONES = {
  green: { backgroundColor: "#e3f4dd", color: "#256f1a" },
  gold: { backgroundColor: "#fdf3d3", color: "#7a5230" },
  coral: { backgroundColor: "#fde4e6", color: "#c4202f" },
} as const;

/** The website's `IconTile` (`.portal-icon-tile`): a 46px rounded square behind an icon. */
export function IconTile({ name, tone = "green" }: { name: IconName; tone?: keyof typeof TILE_TONES }) {
  const { backgroundColor, color } = TILE_TONES[tone];
  return (
    <View style={[tileStyle.tile, { backgroundColor }]}>
      <Icon name={name} size={24} color={color} />
    </View>
  );
}

const tileStyle = StyleSheet.create({
  tile: {
    width: 46,
    height: 46,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
});
