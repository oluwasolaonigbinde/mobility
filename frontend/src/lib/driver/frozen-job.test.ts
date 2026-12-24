import { expect, it } from "vitest";
import { frozenJob } from "./frozen-job";
const terms = {
  campaign_window_start_at: "2026-10-01T00:00:00Z",
  campaign_window_end_at: "2026-11-01T00:00:00Z",
  currency: "NGN",
  payout: { formula_version: "payout_v5", weekly_amount_naira: "61500.00", currency: "NGN" },
  zones: {
    target: [{ name: "Wuse II" }, { name: "Maitama" }, { name: "Wuse II" }],
    exclusion: [{ name: "Airport restricted area" }],
  },
};
it("reads the agreed dates, weekly amount, currency and area names without mutable campaign data", () => {
  expect(frozenJob(terms)).toEqual({
    startAt: terms.campaign_window_start_at,
    endAt: terms.campaign_window_end_at,
    weeklyAmount: "61500.00",
    currency: "NGN",
    areas: ["Wuse II", "Maitama"],
    excluded: ["Airport restricted area"],
    artworkKind: null,
    mapAreas: null,
  });
});
it("passes only the complete frozen target and Avoid geometry to the job map", () => {
  const target = { name: "Wuse", wkt: "POLYGON((7 9,7.5 9,7.5 9.5,7 9))" };
  const exclusion = { name: "Avoid", wkt: "POLYGON((7.1 9.1,7.2 9.1,7.2 9.2,7.1 9.1))" };
  expect(
    frozenJob({ zones: { target: [target], exclusion: [exclusion] } }).mapAreas?.map(
      (a) => a.zone_type,
    ),
  ).toEqual(["target", "exclusion"]);
  expect(frozenJob({ zones: { target: [target], exclusion: [{}] } }).mapAreas).toBeNull();
});
it.each([
  ["image/png", "image"],
  ["image/jpeg", "image"],
  ["image/webp", "image"],
  ["application/pdf", "document"],
  ["video/mp4", null],
  ["image/svg+xml", null],
  [undefined, null],
])("uses only the frozen safe artwork MIME %s", (mime, kind) => {
  expect(
    frozenJob({ ...terms, creative: { content_identity: { mime_type: mime } } }).artworkKind,
  ).toBe(kind);
});
it.each([undefined, null, {}, { zones: { target: [{ name: "Wuse II" }, {}] } }])(
  "does not invent paying areas when terms are absent or incomplete",
  (value) => expect(frozenJob(value).areas).toBeNull(),
);
it("rejects malformed dates, amount and currency", () => {
  expect(
    frozenJob({
      ...terms,
      campaign_window_start_at: "soon",
      payout: { weekly_amount_naira: "about 60000" },
      currency: "garbage",
    }),
  ).toMatchObject({ startAt: null, weeklyAmount: null, currency: null });
});
it.each([undefined, null, [{ name: "Airport restricted area" }, {}], "unreadable"])(
  "preserves unavailable exclusions instead of claiming none",
  (exclusion) => {
    expect(frozenJob({ ...terms, zones: { ...terms.zones, exclusion } }).excluded).toBeNull();
  },
);
it("distinguishes an explicitly empty exclusion list", () => {
  expect(frozenJob({ ...terms, zones: { ...terms.zones, exclusion: [] } }).excluded).toEqual([]);
});
