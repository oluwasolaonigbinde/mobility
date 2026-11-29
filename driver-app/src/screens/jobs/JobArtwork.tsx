import { useEffect, useRef, useState } from "react";
import { AppState, Image, StyleSheet, View, type NativeEventSubscription } from "react-native";
import type { frozenJob } from "@web/lib/driver/frozen-job";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { downloadJobArtwork } from "../../jobs/artwork";
import { discardTempFiles } from "../../jobs/temp-files";
import { artworkFetch, openInPhoneViewer, writeArtworkFile } from "../../platform/files";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";
import { APP_COPY } from "../app-copy";
import { JobAreas } from "../JobAreas";

type Shown = { state: "loading" } | { state: "ready"; uri: string } | { state: "failed" };

/**
 * The website's `components/driver/job-visual.tsx` and `job-artwork.tsx`: "The advert
 * on your car" with the job's real artwork (images in the app; a PDF opens in the
 * phone's viewer), then the job areas. Artwork is fetched only for offered, accepted
 * and running jobs, as on the website.
 */
export function JobVisual({
  job,
  assignmentId,
}: {
  job: ReturnType<typeof frozenJob>;
  assignmentId?: string;
}) {
  return (
    <View style={styles.visual}>
      <AppText variant="label" style={styles.heading}>
        The advert on your car
      </AppText>
      <JobArtwork key={assignmentId ?? "unavailable"} assignmentId={assignmentId} kind={job.artworkKind} />
      <JobAreas job={job} flush />
    </View>
  );
}

function JobArtwork({ assignmentId, kind }: { assignmentId?: string; kind: "image" | "document" | null }) {
  const { api } = useApiClients();
  const [shown, setShown] = useState<Shown>({ state: "loading" });
  const [opening, setOpening] = useState(false);
  const [documentProblem, setDocumentProblem] = useState(false);
  const showImage = Boolean(assignmentId) && kind === "image";

  // The PDF handed to the phone's viewer is deleted when the driver comes back to the
  // app from it, or when this job card goes away.
  const pdf = useRef<{ uri: string; returned?: NativeEventSubscription }>(undefined);
  function discardPdf() {
    pdf.current?.returned?.remove();
    discardTempFiles([pdf.current?.uri]);
    pdf.current = undefined;
  }
  useEffect(() => discardPdf, []);

  useEffect(() => {
    if (!showImage || !assignmentId) return;
    let current = true;
    let uri: string | undefined;
    void downloadJobArtwork(api, assignmentId, artworkFetch).then((artwork) => {
      if (artwork && artwork.mime.startsWith("image/")) uri = writeArtworkFile(assignmentId, artwork);
      if (!current) return discardTempFiles([uri]);
      setShown(uri ? { state: "ready", uri } : { state: "failed" });
    });
    return () => {
      current = false;
      discardTempFiles([uri]);
    };
  }, [api, assignmentId, showImage]);

  async function openDocument() {
    if (!assignmentId) return;
    setOpening(true);
    setDocumentProblem(false);
    discardPdf();
    try {
      const artwork = await downloadJobArtwork(api, assignmentId, artworkFetch);
      if (!artwork || artwork.mime !== "application/pdf") throw new Error("unavailable");
      const opened: { uri: string; returned?: NativeEventSubscription } = {
        uri: writeArtworkFile(assignmentId, artwork),
      };
      pdf.current = opened;
      await openInPhoneViewer(opened.uri, artwork.mime);
      // The viewer is open; the app is active again once the driver leaves it.
      if (pdf.current === opened)
        opened.returned = AppState.addEventListener("change", (state) => {
          if (state === "active" && pdf.current === opened) discardPdf();
        });
    } catch {
      setDocumentProblem(true);
      discardPdf();
    } finally {
      setOpening(false);
    }
  }

  const failed = showImage && shown.state === "failed";
  return (
    <View>
      <View
        accessible
        role="img"
        accessibilityLabel={
          failed
            ? "Artwork preview unavailable"
            : showImage
              ? "Advert for this job on a car"
              : "Illustration of a car carrying an advert"
        }
        style={styles.frame}
      >
        {showImage && shown.state === "ready" ? (
          <Image
            testID="job-artwork-image"
            source={{ uri: shown.uri }}
            resizeMode="contain"
            style={styles.image}
            accessibilityIgnoresInvertColors
          />
        ) : null}
        {failed ? <AppText style={styles.unavailable}>Artwork preview unavailable</AppText> : null}
      </View>
      {assignmentId && kind !== "image" ? <AppText style={styles.note}>Preview shows image files</AppText> : null}
      {assignmentId && kind === "document" ? (
        <View style={styles.document}>
          <TextLink
            title="Open this job’s advert"
            onPress={() => void (opening ? undefined : openDocument())}
            textStyle={styles.documentLink}
          />
          {documentProblem ? (
            <AppText role="alert" style={styles.problem}>
              {APP_COPY.documentOpenFailed}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  visual: {
    marginTop: 16,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.edge,
    borderRadius: 16,
  },
  heading: { backgroundColor: "#f8f3e7", paddingHorizontal: 16, paddingTop: 16, paddingBottom: 12, ...text.base },
  // The website's 640×300 van scene, in its evening colours, holding the artwork.
  frame: {
    aspectRatio: 640 / 300,
    backgroundColor: "#7a5230",
    alignItems: "center",
    justifyContent: "center",
  },
  image: { width: "72%", height: "72%", backgroundColor: "#ffffff" },
  unavailable: { position: "absolute", bottom: 8, color: "#ffffff", ...text.sm },
  note: { ...text.sm, color: colors.muted, paddingHorizontal: 16, paddingTop: 12 },
  document: { paddingHorizontal: 12 },
  documentLink: { color: colors.green, textDecorationLine: "underline" },
  problem: { ...text.xs, color: colors.coral, paddingBottom: 8 },
});
