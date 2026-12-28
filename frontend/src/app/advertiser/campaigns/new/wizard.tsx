"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { unstable_rethrow, useSearchParams } from "next/navigation";
import { useForm, useFieldArray, type FieldPath, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  campaignWizardSchema,
  type CampaignWizard as CampaignWizardOutput,
  type CampaignWizardInput,
} from "@/lib/campaigns/schema";
import { createCampaignAction, type CreateCampaignState, type WizardFinish } from "./actions";
import { PortalIcon } from "@/components/brand/portal-icon";
import { Panel } from "@/components/ui/panel";
import { Button, buttonClass } from "@/components/ui/button";
import { Field, SelectField, TextareaField } from "@/components/ui/field";
import { FilePicker } from "@/components/ui/file-picker";
import { cx } from "@/lib/cx";
import { formatDateRange, formatMoney } from "@/lib/format";
import { moneyMinor, wholeMoney } from "@/lib/advertiser/budget-display";
import { ARTWORK_LIMITS, ARTWORK_TYPES, useCreativeUpload } from "@/lib/files/use-creative-upload";
import { GuaranteeChoice } from "@/components/campaigns/guarantee-choice";
import { ZonesEditor } from "../[campaignId]/map/zones-editor";
import type { components } from "@/lib/api/schema";

type WizardForm = UseFormReturn<CampaignWizardInput, unknown, CampaignWizardOutput>;
type Artwork = CampaignWizardInput["creatives"][number];
type Zone = components["schemas"]["CampaignZoneRead"];

/** Whole budgets read like the rest of the portal (₦1,500,000); kobo shows only when entered. */
function reviewMoney(value: string, currency: string) {
  const minor = moneyMinor(value);
  return minor !== null && minor % 100n === 0n
    ? wholeMoney(minor, currency)
    : formatMoney(value, currency);
}

const STEPS = ["Basics", "Areas", "Artwork", "Review"] as const;
const AREAS = 1;
const ARTWORK = 2;
const REVIEW = 3;

/**
 * The step stays in the address, so Refresh, Back and Forward keep the person's place.
 * Review also says when files were chosen, as a reload loses them.
 */
const stepHref = (campaignId: string, step: number, withFiles = false) =>
  `/advertiser/campaigns/new?campaignId=${campaignId}&step=${STEPS[step]!.toLowerCase()}${withFiles ? "&artwork=chosen" : ""}`;

const NOT_ADDED = "Not added yet";
const NO_ARTWORK: Artwork = {
  name: "",
  creative_type: "image",
  placement: "vehicle_exterior",
  stored_file_id: "",
  original_filename: "",
};
/** A form nobody has filled in is not artwork: the step can be passed without any. */
const isStarted = (artwork: Artwork) => Boolean(artwork.name.trim() || artwork.original_filename);

const PLACEMENTS = [
  { value: "vehicle_exterior", label: "Outside of the car" },
  { value: "vehicle_interior", label: "Inside the car" },
] as const;

const BASICS_FIELDS: FieldPath<CampaignWizardInput>[] = [
  "basics.name",
  "basics.description",
  "basics.start_at",
  "basics.end_at",
  "basics.budget_amount",
  "basics.daily_budget_amount",
  "basics.cars_wanted",
  "basics.guarantee_wanted",
];

export function CampaignWizard({
  currency,
  existingCampaign,
  campaignRequestId: initialCampaignRequestId,
  initialZones = [],
  areasEditable = true,
}: {
  currency: string;
  existingCampaign?: { id: string; name: string; basics?: CampaignWizardInput["basics"] };
  campaignRequestId?: string;
  initialZones?: Zone[];
  areasEditable?: boolean;
}) {
  const [campaignId, setCampaignId] = useState(existingCampaign?.id);
  const [zones, setZones] = useState(initialZones);
  const [artworkPassed, setArtworkPassed] = useState(false);
  const address = useSearchParams();
  const requested = STEPS.findIndex((label) => label.toLowerCase() === address.get("step"));
  // A reloaded Review has lost the chosen files: they are chosen again first.
  const filesLost = requested === REVIEW && address.get("artwork") === "chosen" && !artworkPassed;
  const step = !campaignId
    ? 0
    : filesLost
      ? ARTWORK
      : requested >= AREAS
        ? requested
        : areasEditable
          ? AREAS
          : ARTWORK;
  const [result, setResult] = useState<CreateCampaignState>({});
  const draftBasics = useRef<CampaignWizardInput["basics"] | null>(null);
  const sending = useRef(false);
  /** A request id whose earlier attempt may have saved a draft; only its outcome may unlock it. */
  const uncertainRequestId = useRef(initialCampaignRequestId);
  const [basicsLocked, setBasicsLocked] = useState(Boolean(existingCampaign));
  const [campaignRequestId] = useState(() => initialCampaignRequestId ?? crypto.randomUUID());
  const [submitting, startTransition] = useTransition();

  const form = useForm<CampaignWizardInput, unknown, CampaignWizardOutput>({
    resolver: zodResolver(campaignWizardSchema),
    mode: "onTouched",
    defaultValues: {
      basics: {
        name: existingCampaign?.name ?? "",
        description: "",
        start_at: "",
        end_at: "",
        budget_amount: "",
        daily_budget_amount: "",
        cars_wanted: "",
        guarantee_wanted: false,
        ...existingCampaign?.basics,
      },
      creatives: [NO_ARTWORK],
    },
  });

  const creatives = useFieldArray({ control: form.control, name: "creatives" });
  const { errors } = form.formState;

  function goTo(target: number) {
    setResult({});
    const withFiles = target === REVIEW && form.getValues().creatives.some(isStarted);
    window.history.pushState(null, "", stepHref(campaignId!, target, withFiles));
  }

  /** Every started artwork has its name and its uploaded file; what is missing shows under it. */
  async function artworkReady() {
    form.clearErrors("creatives");
    const fields = form
      .getValues()
      .creatives.flatMap((artwork, i) =>
        isStarted(artwork)
          ? ([`creatives.${i}.name`, `creatives.${i}.stored_file_id`] as const)
          : [],
      );
    const ready = !fields.length || (await form.trigger(fields, { shouldFocus: true }));
    setArtworkPassed(ready);
    return ready;
  }

  async function next() {
    if (step === 0) {
      if (await form.trigger(BASICS_FIELDS, { shouldFocus: true })) saveDraft();
      return;
    }
    if (step === ARTWORK && !(await artworkReady())) return;
    goTo(step + 1);
  }

  function saveDraft() {
    if (sending.current) return;
    draftBasics.current ??= { ...form.getValues().basics };
    setBasicsLocked(true);
    window.history.replaceState(
      null,
      "",
      `/advertiser/campaigns/new?requestId=${campaignRequestId}`,
    );
    sending.current = true;
    setResult({});
    startTransition(async () => {
      try {
        const state = await createCampaignAction(
          { basics: draftBasics.current!, creatives: [] },
          undefined,
          campaignRequestId,
          "details",
        );
        setResult(state);
        if (state.campaignRequestId) uncertainRequestId.current = campaignRequestId;
        // A definite refusal created nothing: let the advertiser fix the details and save again.
        // After an unknown result the draft may exist, so the details and the link stay.
        if (
          state.error &&
          !state.campaignRequestId &&
          uncertainRequestId.current !== campaignRequestId
        ) {
          draftBasics.current = null;
          setBasicsLocked(false);
          window.history.replaceState(null, "", "/advertiser/campaigns/new");
        }
        if (state.createdCampaignId && !state.error) {
          window.history.replaceState(null, "", stepHref(state.createdCampaignId, AREAS));
          setCampaignId(state.createdCampaignId);
        }
      } catch {
        uncertainRequestId.current = campaignRequestId;
        setResult({
          error: "Your draft couldn't be confirmed. Try again to check the same saved details.",
        });
      } finally {
        sending.current = false;
      }
    });
  }

  async function finish(how: Exclude<WizardFinish, "details">) {
    if (sending.current) return;
    sending.current = true;
    // Back, another file, then the browser's Forward reaches Review before the file is ready.
    if (!(await artworkReady())) {
      sending.current = false;
      goTo(ARTWORK);
      return;
    }
    // The RAW input values: the server action parses them itself (the schema's transforms
    // are not idempotent).
    const { basics, creatives } = form.getValues();
    setResult({});
    startTransition(async () => {
      let state: CreateCampaignState;
      try {
        state = await createCampaignAction(
          { basics, creatives: creatives.filter(isStarted) },
          campaignId,
          campaignRequestId,
          how,
        );
      } catch (error) {
        // On success the action moves on to the campaign's page.
        unstable_rethrow(error);
        state = {
          error: `We couldn't confirm that your ${how === "submit" ? "campaign was submitted" : "artwork was added"}. Check the campaign before trying again.`,
          createdCampaignId: campaignId,
        };
      }
      sending.current = false;
      setResult(state);
    });
  }

  const values = form.watch();
  const started = values.creatives.filter(isStarted);
  const { basics } = values;
  /** What Terrax Media needs before it can review the campaign; artwork can follow. */
  const missing = [
    !(basics.start_at && basics.end_at) && "start and end dates",
    !moneyMinor(basics.budget_amount?.trim()) && "a total budget",
    !basics.cars_wanted && "the number of cars",
    !zones.some((zone) => zone.zone_type === "target") && "an area for your advert",
  ].filter((item) => item !== false);
  const saveOnly = missing.length > 0;

  return (
    <div className="pb-12">
      <p className="mb-4 text-sm font-medium sm:hidden">
        Step {step + 1} of {STEPS.length}: {STEPS[step]}
      </p>
      <ol className="mb-6 hidden gap-2 sm:flex" aria-label="Progress">
        {STEPS.map((label, i) => {
          const look = cx(
            "micro flex items-center gap-2 rounded-full border px-3 py-1.5",
            i === step
              ? "border-amber/50 bg-amber/10 text-amber"
              : i < step
                ? "border-green/40 bg-green/10 text-green"
                : "border-edge text-faint",
          );
          const words = (
            <>
              {i < step ? <PortalIcon name="check" className="size-4" /> : i + 1} {label}
            </>
          );
          return (
            <li key={label}>
              {/* A saved draft's basics are changed on its own page; chosen files would be lost. */}
              {i === 0 && campaignId && areasEditable && !started.length ? (
                <Link href={`/advertiser/campaigns/${campaignId}/edit`} className={look}>
                  {words}
                </Link>
              ) : (
                <span aria-current={i === step ? "step" : undefined} className={look}>
                  {words}
                </span>
              )}
            </li>
          );
        })}
      </ol>

      <Panel className="p-5 md:p-8">
        {step === 0 ? (
          <fieldset disabled={basicsLocked} className="flex max-w-xl flex-col gap-5">
            <Field
              label="Campaign name *"
              placeholder="e.g. Abuja launch"
              error={errors.basics?.name?.message}
              {...form.register("basics.name")}
            />
            <TextareaField
              label="Description"
              rows={3}
              placeholder="What is this campaign about?"
              error={errors.basics?.description?.message}
              {...form.register("basics.description")}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Starts, Nigeria time (WAT)"
                type="datetime-local"
                error={errors.basics?.start_at?.message}
                {...form.register("basics.start_at")}
              />
              <Field
                label="Ends, Nigeria time (WAT)"
                type="datetime-local"
                error={errors.basics?.end_at?.message}
                {...form.register("basics.end_at")}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={`Total budget (${currency})`}
                inputMode="decimal"
                placeholder="e.g. 5000000"
                error={errors.basics?.budget_amount?.message}
                {...form.register("basics.budget_amount")}
              />
              <Field
                label={`Daily budget (${currency}), optional`}
                inputMode="decimal"
                error={errors.basics?.daily_budget_amount?.message}
                {...form.register("basics.daily_budget_amount")}
              />
            </div>
            <Field
              label="Number of cars"
              inputMode="numeric"
              placeholder="e.g. 10"
              error={errors.basics?.cars_wanted?.message}
              {...form.register("basics.cars_wanted")}
            />
            <GuaranteeChoice {...form.register("basics.guarantee_wanted")} />
          </fieldset>
        ) : null}

        {step === AREAS && campaignId ? (
          <div>
            <p className="mb-4">
              {areasEditable
                ? "Draw the areas where you want your advert seen. Mark any places cars should avoid."
                : "These are your campaign’s saved areas. Contact Terrax Media if you need to change them."}
            </p>
            <ZonesEditor
              editable={areasEditable}
              key={campaignId}
              campaignId={campaignId}
              zones={zones}
              onZonesChange={setZones}
            />
          </div>
        ) : null}

        {/* Kept on the page while another step shows, so the chosen files stay. */}
        {campaignId ? (
          <div hidden={step !== ARTWORK}>
            {filesLost ? (
              <p role="status" className="mb-5 text-sm">
                Choose your artwork again. The page lost it when it reloaded.
              </p>
            ) : null}
            <ol className="divide-edge divide-y">
              {creatives.fields.map((field, i) => (
                <li key={field.id} className="py-6 first:pt-0 last:pb-0">
                  <ArtworkFields
                    form={form}
                    index={i}
                    errors={errors.creatives?.[i]}
                    onRemove={creatives.fields.length > 1 ? () => creatives.remove(i) : undefined}
                  />
                </li>
              ))}
            </ol>
            {values.creatives.length < 10 &&
            values.creatives.every((artwork) => artwork.stored_file_id) ? (
              <Button
                type="button"
                variant="ghost"
                className="mt-6"
                onClick={() => creatives.append(NO_ARTWORK)}
              >
                Add another artwork
              </Button>
            ) : null}
            {values.creatives.some((artwork) => artwork.original_filename) ? null : (
              <p className="text-muted mt-5 text-sm">
                You can also add your artwork later from the campaign page.
              </p>
            )}
          </div>
        ) : null}

        {step === REVIEW ? (
          <dl className="divide-edge/60 max-w-xl divide-y text-sm">
            {(
              [
                ["Name", basics.name],
                ["Description", basics.description],
                [
                  "Dates",
                  basics.start_at || basics.end_at
                    ? formatDateRange(basics.start_at?.slice(0, 10), basics.end_at?.slice(0, 10))
                    : NOT_ADDED,
                ],
                [
                  "Budget",
                  basics.budget_amount ? reviewMoney(basics.budget_amount, currency) : NOT_ADDED,
                ],
                [
                  "Daily budget",
                  basics.daily_budget_amount
                    ? reviewMoney(basics.daily_budget_amount, currency)
                    : null,
                ],
                ["Cars", basics.cars_wanted || NOT_ADDED],
                ["Guarantee", basics.guarantee_wanted ? "Number of cars and days" : null],
                [
                  "Areas",
                  zones
                    .map((zone) =>
                      zone.zone_type === "exclusion" ? `${zone.name} (avoid)` : zone.name,
                    )
                    .join(", ") || NOT_ADDED,
                ],
                ["Artwork", started.map((artwork) => artwork.name).join(", ") || NOT_ADDED],
              ] as const
            )
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label} className="flex justify-between gap-6 py-2.5 first:pt-0 last:pb-0">
                  <dt className="text-muted">{label}</dt>
                  <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
          </dl>
        ) : null}
        {step === REVIEW && areasEditable ? (
          <p className="mt-5 max-w-xl text-sm">
            {saveOnly
              ? `Before you can submit it for review, add ${listWords(missing)}. Go back to finish it now, or save the draft for later.`
              : "Terrax Media checks your campaign, then sends you a quotation. You pay nothing until you accept it."}
          </p>
        ) : null}
      </Panel>

      {result.error ? (
        <p role="alert" className="text-coral mt-5 text-sm">
          {areasEditable && result.createdCampaignId ? "Your draft is saved. " : null}
          {result.error}
          {result.createdCampaignId && !result.saved ? (
            <>
              {" "}
              <Link
                href={`/advertiser/campaigns/${result.createdCampaignId}`}
                className="font-medium underline"
              >
                Open the campaign
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        {result.saved ? null : step > AREAS ? (
          <Button type="button" variant="ghost" onClick={() => goTo(step - 1)}>
            Back
          </Button>
        ) : (
          <Link href="/advertiser/campaigns" className={buttonClass("ghost")}>
            {campaignId ? "All campaigns" : "Cancel"}
          </Link>
        )}
        {result.saved || (step === REVIEW && !areasEditable && !started.length) ? (
          <Link href={`/advertiser/campaigns/${campaignId}`} className={buttonClass()}>
            {result.saved ? "Open the campaign" : "Back to campaign"}
          </Link>
        ) : step !== REVIEW ? (
          <Button type="button" disabled={submitting} onClick={() => void next()}>
            {step > 0 ? "Continue" : submitting ? "Saving…" : "Save and continue"}
          </Button>
        ) : !areasEditable ? (
          <Button type="button" disabled={submitting} onClick={() => void finish("artwork")}>
            {submitting ? "Adding…" : "Add artwork"}
          </Button>
        ) : (
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant={saveOnly ? "primary" : "ghost"}
              disabled={submitting}
              onClick={() => void finish("artwork")}
            >
              {submitting && saveOnly ? "Saving…" : "Save draft"}
            </Button>
            {saveOnly ? null : (
              <Button type="button" disabled={submitting} onClick={() => void finish("submit")}>
                {submitting ? "Sending…" : "Submit for review"}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** "a, b and c" */
const listWords = (items: string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0];

/** One artwork: its name, where it goes and its file, uploaded as soon as it is chosen. */
function ArtworkFields({
  form,
  index,
  errors,
  onRemove,
}: {
  form: WizardForm;
  index: number;
  errors?: { name?: { message?: string }; stored_file_id?: { message?: string } };
  onRemove?: () => void;
}) {
  const [upload, choose] = useCreativeUpload();
  // Artwork above can be removed while this file uploads, which moves this one up.
  const place = useRef<number | undefined>(index);
  useEffect(() => {
    place.current = index;
    return () => {
      place.current = undefined;
    };
  }, [index]);
  const missing = errors?.stored_file_id?.message;

  async function pick(file: File | undefined) {
    form.setValue(`creatives.${index}.original_filename`, file?.name ?? "");
    form.setValue(`creatives.${index}.stored_file_id`, "");
    form.clearErrors(`creatives.${index}.stored_file_id`);
    const stored = await choose(file);
    if (!stored || place.current === undefined) return;
    form.setValue(`creatives.${place.current}.creative_type`, stored.creativeType);
    form.setValue(`creatives.${place.current}.stored_file_id`, stored.storedFileId, {
      shouldValidate: true,
    });
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        label="Artwork name *"
        placeholder="e.g. Full wrap"
        error={errors?.name?.message}
        {...form.register(`creatives.${index}.name`)}
      />
      <SelectField label="Placement" {...form.register(`creatives.${index}.placement`)}>
        {PLACEMENTS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </SelectField>
      <div className="sm:col-span-2">
        <FilePicker
          label={`Artwork file (${ARTWORK_LIMITS})`}
          accept={ARTWORK_TYPES}
          state={upload.state}
          error={
            upload.error ??
            (missing && upload.state !== "idle"
              ? "Your file isn't ready yet. Wait a moment, then continue."
              : missing)
          }
          hint={
            upload.stored?.creativeType === "pdf"
              ? "PDFs can't be shown on the car preview."
              : undefined
          }
          onFile={(file) => void pick(file)}
        />
      </div>
      {onRemove ? (
        <Button type="button" variant="ghost" className="justify-self-start" onClick={onRemove}>
          Remove artwork {index + 1}
        </Button>
      ) : null}
    </div>
  );
}
