// Plain names for the installation photo views in the client's policy
// (front, back, both sides, close-up); other configured codes read as words.
const VIEW_LABELS: Record<string, string> = {
  front: "Front",
  back: "Back",
  left: "Left side",
  right: "Right side",
  close_up: "Close-up of the branding",
};

export function installationViewLabel(view: string): string {
  const known = VIEW_LABELS[view];
  if (known) return known;
  const label = view.replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Photos in the order a person walks round the car; other configured views come last. */
export function byInstallationView<T extends { view: string }>(photos: readonly T[]): T[] {
  const order = Object.keys(VIEW_LABELS);
  const place = (view: string) => (order.includes(view) ? order.indexOf(view) : order.length);
  return [...photos].sort((a, b) => place(a.view) - place(b.view));
}
