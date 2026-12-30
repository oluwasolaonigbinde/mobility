---
name: Cardvert
description: Every Cardvert screen, for Terrax Media staff, advertisers, fleets, drivers and the public.
colors:
  amber: "#256f1a"
  amber-soft: "#185311"
  amber-pressed: "#10400b"
  terrax-deep: "#0e3a0a"
  terrax-gold: "#f2c94c"
  terrax-gold-ink: "#7a5230"
  terrax-mint: "#c8f6d0"
  coral: "#b02030"
  coral-pressed: "#911a28"
  cyan: "#286961"
  ink: "#0a1c09"
  muted: "#46543f"
  faint: "#5d6957"
  edge: "#e0e8dd"
  edge-strong: "#9aa995"
  raised: "#f5f8f4"
  panel: "#ffffff"
  accent-ink: "#ffffff"
  road: "#d6e2d1"
  disabled-fill: "#e6ece3"
  disabled-ink: "#56644f"
  staff-wash: "rgb(37 111 26 / 0.05)"
  staff-tint: "rgb(37 111 26 / 0.1)"
  staff-sunk: "rgb(224 232 221 / 0.5)"
  advertiser-ground: "#fbf8f1"
typography:
  display:
    fontFamily: "Poppins, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Poppins, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.015em"
    fontFeature: "tnum, lnum"
  title:
    fontFamily: "Poppins, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "cv11, ss01"
  label:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.45
  column-head:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
rounded:
  text: "4px"
  control: "0.5rem"
  tile: "0.625rem"
  surface: "0.75rem"
  dialog: "0.875rem"
  advertiser-panel: "1.25rem"
  pill: "99px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  gutter-wide: "36px"
  section: "40px"
  section-wide: "48px"
components:
  button-primary:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.amber-soft}"
  button-primary-active:
    backgroundColor: "{colors.amber-pressed}"
  button-secondary:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.staff-wash}"
    textColor: "{colors.amber-soft}"
  button-danger:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.coral}"
    rounded: "{rounded.control}"
    height: "40px"
  button-danger-solid:
    backgroundColor: "{colors.coral}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.control}"
    height: "40px"
  button-danger-solid-hover:
    backgroundColor: "{colors.coral-pressed}"
  button-disabled:
    backgroundColor: "{colors.disabled-fill}"
    textColor: "{colors.disabled-ink}"
  button-small:
    padding: "0 12px"
    height: "34px"
  chip:
    backgroundColor: "{colors.staff-sunk}"
    textColor: "{colors.muted}"
    rounded: "{rounded.pill}"
    padding: "0 10px"
    height: "24px"
  chip-green:
    backgroundColor: "{colors.staff-tint}"
    textColor: "{colors.amber-soft}"
  chip-gold:
    backgroundColor: "rgb(242 201 76 / 0.22)"
    textColor: "{colors.terrax-gold-ink}"
  chip-red:
    backgroundColor: "rgb(176 32 48 / 0.1)"
    textColor: "{colors.coral}"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "40px"
  surface:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.surface}"
  dialog:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.dialog}"
    padding: "24px"
    width: "min(100% - 32px, 30rem)"
  rail:
    backgroundColor: "{colors.terrax-deep}"
    textColor: "{colors.accent-ink}"
    width: "264px"
---

# Design System: Cardvert

## Overview

**Creative North Star: "The working list and the route"**

Cardvert's signed-in screens are working tools for Terrax Media staff and for advertisers. A staff
member opens a workspace and reads, in order, what is theirs, what needs them now, and where each
record stands. A page is a title, a ruled band of figures, and real tables or lists; a record is a
header with one action, a route line of its stored stages, and tabs. The staff portal (`.admin-portal`,
six workspaces: Overview, Operations, Compliance, Finance, Customer Service, Administration) and
the advertiser portal (`.advertiser-portal`) share one palette, one pair of typefaces and one icon
set; they differ in ground colour, radius and shell.

The fleet page, the driver site, the Android driver app, the public website and the sign-up, sign-in
and password pages use the same colours, typefaces and `src/components/ui` parts, and every rule
below about words, order, states and dialogs covers them too. The Android app says the same words as
the driver site; words both show live in `src/lib/driver`.

**The What Goes Wrong Rule.** Before adding a sentence, heading, badge, box, icon or number to any
screen, ask what a first-time user would get wrong without it. If the answer is nothing, leave it
out: don't shorten it or move it to a tooltip. What earns a place is a step they would miss, a
warning about money, something that can't be undone or who will see it, or why something is blocked
or late. One heading per block, no badge for the normal state, and one main button per screen.

Everything here is recorded from the shipped code: `src/app/globals.css` (tokens in `@theme`, staff
rules prefixed `staff-`), `src/components/staff/**`, `src/components/ui/**`. Where the direction
notes differ from the code, this file follows the code.

**Key Characteristics:**
- One deep green rail, a pale green-tinted ground, white surfaces with hairline edges.
- Green is the only action colour; gold marks "where it is now"; red and teal carry state only.
- Poppins for headings and figures, Inter for interface and data, tabular numerals on every figure.
- Tables are real tables on wide screens and one- or two-line rows on a phone; nothing scrolls sideways at 360–390 px.
- One primary action per record page; everything else sits under "More actions".
- The least possible wording, said once, in consistent terms.

## Colors

One Terrax palette, defined once in `@theme` and used by both portals. Token names are historical:
`--color-amber` and `--color-green` both hold the leaf green, `--color-cyan` holds teal and
`--color-coral` holds red. Use the names as they are (`bg-amber`, `var(--color-amber)`).

### Primary
- **Leaf green** (`amber`, `--color-amber`): every action. Primary buttons, links, focus rings, the active tab underline, done stops on the route line, checkbox and caret colour.
- **Deep leaf** (`amber-soft`): hover for green buttons and links; text on a green-tinted chip.
- **Rail green** (`terrax-deep`, `--color-terrax-deep`): the staff rail and its phone drawer, under the `/portal/stripes-rail.svg` stripe pattern at 180 px.

### Secondary
- **Marker gold** (`terrax-gold`): the current item only. The current stop and its pin on the route line, the icon of the current menu item, the count pill of the current menu item, the workspace switcher icon. `terrax-gold-ink` is its readable text colour (gold chips, the current stop's ring).

### Tertiary
- **State red** (`coral`): refusals, errors, late dates, destructive actions.
- **State teal** (`cyan`): an advertiser-side status tone; not used by the staff kit.

### Neutral
- **Ink** (`ink`): body text and headings; also the toast background.
- **Muted** (`muted`) and **Faint** (`faint`): labels, table headers and secondary lines; notes and hints.
- **Edge** (`edge`) and **Strong edge** (`edge-strong`): hairlines and surface borders; borders of inputs and secondary buttons.
- **Ground** (`raised`): the staff page background and the search field. White (`panel`) is every work surface.
- **Washes** (`--staff-wash`, `--staff-tint`, `--staff-sunk`): row hover; selected or checked state and icon tiles; neutral chips and skeletons. These exist only inside `.admin-portal`.
- **Rail text** (`--staff-rail-ink` 94%, `--staff-rail-soft` 80%, `--staff-rail-quiet` 68% white; `--staff-rail-edge`, `--staff-rail-raise`, `--staff-rail-active`): text, rules and hover inside the rail.
- **Advertiser ground** (`advertiser-ground`): the advertiser page background, with a 4 px green top border and the stripe and skyline artwork in the sidebar and top band.

### Named Rules
**The One Action Colour Rule.** Green means "you can act here". Nothing that cannot be clicked is green except a done stop and a green state chip.

**The Gold Is Position Rule.** Gold says where a record or the reader is now, and a gold chip says the record is waiting. It is never a warning and never a button on staff screens.

**The Tone Is State Rule.** Chip and icon tones (green, gold, red, neutral) report a stored state. The normal state is quiet: plain words, and on a phone row nothing at all. A department or a category is plain text.

## Typography

**Display Font:** Poppins (falls back to Inter, then system sans). `--font-display` is set once in `@theme`, for every page.
**Body Font:** Inter (with ui-sans-serif, system-ui).
**Label/Mono Font:** none in the portals. `--font-mono` is re-pointed to Inter, and the `micro` utility becomes plain 0.8125rem Inter with no uppercase and no tracking.

**Character:** Rounded, even-weight headings over a neutral interface face. Weight 600 carries hierarchy; nothing is uppercase or letter-spaced.

### Hierarchy
- **Display** (600, 1.625rem rising to 2rem at 1024 px, line-height 1.15, -0.02em): the page `h1` in `.staff-head`. A record title stays at 1.625rem.
- **Headline** (600, 1.375rem rising to 1.625rem at 640 px, 1.15, tabular lining numerals, never wraps): a figure in the figures band; the count under a pipeline stop.
- **Title** (600, 1.125rem, 1.3): section and panel headings (`h2`). Dialog titles are 1.1875rem; pipeline `h3` is 0.9375rem.
- **Body** (400, 0.875rem): tables, lists, form controls, buttons (600). Staff inputs are 0.875rem; dialog body text is 0.9375rem.
- **Label** (500–600, 0.8125rem, muted): field labels, figure labels, secondary row lines, hints (faint).
- **Column head** (600, 0.75rem, muted): table headers, chips, menu counts.

### Named Rules
**The Tabular Figures Rule.** Every number in a table cell, a figure, a count pill or an amount uses tabular numerals (`th, td`, `[data-figure]`, `.staff-num`). Amounts never wrap (`white-space: nowrap`).

**The Sentence Case Rule.** All text is sentence case. No uppercase labels and no label above a heading.

## Layout

**Staff shell.** A grid: a 264 px rail and a fluid column from 1024 px; below that the rail is a
modal drawer (`min(20rem, 86vw)`) opened by the menu button. The top bar is sticky (64 px tall on
wide screens) and holds search, notices and the Nigeria date; on a phone the search drops to its own
full-width row. Content is centred at a maximum of 1120 px with 16 px side gutters (36 px from
1024 px). Page padding is 24 px top and 48 px bottom (40 px and 64 px from 1024 px).

**Vertical rhythm.** Page head to content 24 px (32 px wide). Sections are 40 px apart (48 px wide).
Section head to its surface 12 px. Inside a surface, padding is 16 px on a phone and 24 px from
640 px. Gaps are 4, 8, 12, 16 and 24 px.

**Page forms.**
- Workspace home: `h1` → figures band → work tables or lists.
- List page: `h1` → tabs → toolbar → table → pagination.
- Record page: back link → title, status chip, one primary action and "More actions" → route line → tabs → the tab's sections.
- Review page: title with one line under it ("Car renewal, received Sat 28 Nov"), evidence left, decision right (3fr / 2fr from 1280 px, the decision column sticky at 88 px); below that one stack, where a panel takes its place with `max-xl:order-*`; the action bar stays at the bottom, and the Feedback button moves above it. When the evidence is private the bar starts with "Show documents" and the decisions take its place.
- Inbox: one table; the item a row opens stands alone with a back link, its few facts beside the messages from 1024 px.

**Breakpoints in the staff CSS:** 480 px (figures go two-up, dialog buttons go side by side), 640 px
(tables stop stacking, filters come out from behind "Filters", wider padding), 1024 px (rail, wide
gutters), 1200 px (figures three, four across), 1280 px (five figures across, two-column review and
detail grids). The advertiser portal uses Tailwind's defaults, mainly 768 px.

**Advertiser shell.** A light striped sidebar, a 96 px top band with the Abuja skyline, and the main
column below it; side padding 20 px, 40 px from 768 px. Under 768 px the band is 84 px, holds the menu
button, the brand mark and the notices, and stays at the top while the page scrolls.

### Named Rules
**The No Sideways Scroll Rule.** At 360–390 px no page scrolls horizontally. Tables stack, figures go one per line under 480 px, long names wrap (`overflow-wrap: anywhere`), and grid children use `minmax(0, 1fr)`. Tabs and filter pills wrap onto another line.

**The Consolidation Rule.** A new view of the same records is a tab, a filter or a contextual action on the existing page, not a new page or menu item.

## Elevation & Depth

Depth is mostly tonal: white surfaces on the tinted ground, separated by 1 px hairlines. Shadows are
faint and only mark things that float.

### Shadow Vocabulary
- **Surface** (`--shadow-panel`, staff: `0 1px 2px rgb(10 28 9 / 0.04), 0 4px 14px -6px rgb(10 28 9 / 0.08)`): every `.staff-surface` and the record route strip.
- **Lift** (`--staff-shadow-lift`: `0 2px 4px rgb(10 28 9 / 0.05), 0 10px 24px -10px rgb(10 28 9 / 0.16)`): menus, the toast, the floating action bar from 640 px.
- **Dialog** (`0 24px 48px -16px rgb(10 28 9 / 0.35)` over a `rgb(10 28 9 / 0.4)` backdrop): modal dialogs.
- **Primary button** (`0 1px 2px rgb(14 58 10 / 0.18)` plus a 12% white inner top line).
- **Focus glow** (`0 0 0 3px rgb(37 111 26 / 0.16)`; red variant `rgb(176 32 48 / 0.14)`): focused inputs.
- **Advertiser card** (`0 8px 24px rgb(14 58 10 / 0.05)`).

### Named Rules
**The Flat Row Rule.** Rows, cells and sections inside a surface are divided by hairlines, never by a second card or shadow. A surface does not sit inside a surface.

## Shapes

Gently rounded and consistent by role: controls, menu items and inputs 8 px (`0.5rem`); surfaces,
menus and toasts 12 px (`0.75rem`); dialogs 14 px; evidence tiles 10 px; chips, count pills and road
segments fully round. The advertiser portal uses a larger panel radius (`1.25rem`); its one pill-shaped
button is the gold `brand-action` in the green hero. Borders are 1 px hairlines in `edge`; inputs and
secondary buttons use `edge-strong`. Icons come from one drawn stroke set (`PortalIcon`, 24 px box,
stroke 1.8, round caps), sized 16–18 px in controls and always `aria-hidden`.

Motion is short and functional: 0.18 s colour and border transitions on `--staff-ease`
(`cubic-bezier(0.16, 1, 0.3, 1)`), a 0.22–0.25 s rise for dialogs and toasts, a pulsing skeleton.
`prefers-reduced-motion` removes every transition and animation inside `.admin-portal`.

## Components

Staff screens use the `staff-` classes and `src/components/staff/**`, plus `ViewTabs`, `FilterChips`
and `Pagination` from `src/components/ui`. Advertiser screens use `src/components/ui/**` (`Panel`,
`Button`, `PageHeader`, `BackLink`, `StatusChip`, `Field`, `FilePicker`, `Done`, `DataUnavailable`,
`EmptyState`). Do not mix the two kits on one screen.

### Buttons
- **Shape:** 40 px tall, 8 px radius, 16 px side padding, 0.875rem weight 600, never wraps. `staff-btn-small` is 34 px for a row action.
- **Primary** (`staff-btn staff-btn-primary`): green fill, white text. One per record page or dialog.
- **Secondary** (`staff-btn-secondary`): white, strong-edge border; hover turns the border green and adds the wash.
- **Danger** (`staff-btn-danger`): white with red text, for opening a destructive action. **Danger solid** (`staff-btn-danger-solid`): the confirm button of a destructive dialog.
- **Link** (`staff-link`): green 600 text, underline on hover; for "open" and "try again".
- **States:** hover darkens; active primary goes to `amber-pressed`; disabled (`:disabled` or `aria-disabled="true"`) is a grey-green fill with no shadow and `not-allowed`; a pending confirm reads "Working…".
- **Advertiser:** `Button`, or `buttonClass` on a link (44 px; primary, ghost, danger). `brand-action` is the gold pill for the one main action in the green hero, nowhere else.

### Navigation: rail and workspace switcher
- **Rail** (`StaffRail` inside `StaffShell`): brand mark, workspace switcher, the workspace's menu, the signed-in person. Menu items are 38 px, 0.875rem; hover raises the background; the current item (`aria-current="page"`) gets the active wash, white 600 text and a gold icon. A waiting count sits in a pill at the end and turns gold on the current item. Labels wrap rather than truncate.
- **Workspace switcher:** a button showing the current workspace; it opens a white menu of the workspaces the person holds, each with its waiting count. A person with one workspace sees the name alone with nothing to open (`staff-switcher-static`). The choice is remembered in the `staff_workspace` cookie and the server decides which workspace renders.
- **Phone:** the same rail inside a `<dialog>` drawer with a close button.
- **Top bar:** search ("Search drivers, cars, campaigns, companies"), notices, and the date with "Nigeria time".

### Tabs and filter chips
- **`ViewTabs`:** the primary switch between views of a page or record. URL-driven links; the active tab has `aria-current="page"`, ink text and a 2 px green underline. A count chip shows only above zero. Tabs size to their labels, and a row too long for the screen wraps, so every tab shows whole.
- **`FilterChips`:** secondary filters inside a view ("Needs a reply / Resolved / All"). 36 px pills that wrap; the active one is solid green.

### Tables and phone rows (`DataTable`)
- A real `<table class="staff-table">` with a screen-reader `caption`, `scope="col"` headers, and `aria-sort` on a sortable column. Header 0.75rem 600 muted; cells 14 px by 16 px (24 px at the outer edges from 640 px); hairline between rows; wash on hover. Amounts are `align: "end"`. The row's name is a `staff-row-link` (ink, 600, underline on hover). A secondary line under a value uses `staff-sub`. Facts about a state (why it waits, by when) go in the column's `notes`, one fact a line, never joined with dots. The row a link opened (`marked`) is tinted and scrolled to the middle of the screen on arrival.
- An action column that no row uses is left out. A sort control renders only when the page can sort by that column.
- **Under 640 px**, choose with `stack`:
  - `"labels"` (default): each row becomes label and value pairs; the header is visually hidden and each cell shows its `data-label`.
  - `"compact"`: one line of values with the first cell leading; for short reference tables.
  - `"rows"`: a two-line row. Line one is the name (`lead`), with an optional tick box (`pick`) before it and the amount at the right; line two is the other facts in muted 0.8125rem, then the action at the end. Columns keyed `amount`, `action` or `actions` take their places automatically. A status column marked `phone: "amount"` keeps its chip at the right and puts its `notes` on lines of their own under the name. Use this for money and work lists.
- An empty table renders the `empty` node in place of the table. Paging is `ListFoot` beneath it, inside the same surface ("Previous", "Page 1 of 3", "Next"), which renders nothing for a single page and leaves out a direction that doesn't exist.
- **A row that opens something opens from anywhere on it** (`components/ui/open-row.ts`, attached once by `StaffRail`): a click outside its own buttons, links and boxes follows its `staff-row-link`: a link, or a button when the row opens a pop-up. That name stays the one thing keyboards and screen readers use.

### Toolbar (`TableToolbar`, `ToolbarMore`)
A GET form (`role="search"`, named by `label`) above a table: optional search box, selects, a date range, a "Search" button, and "Clear" only while a filter is set (on a phone it stands after the filters, so the search box keeps its width). `autoApply` applies each change at once and drops the button. The dates and any filter marked `phone: "more"` sit behind a "Filters" toggle (`aria-expanded`) under 640 px, which opens already expanded when one of them is in use. From 640 px each filter is as wide as its longest choice; `narrow` holds one at 9rem where a bar of four or more would not fit one line, the search box gives up width before a filter wraps, and From and To always move together.

### Figures band (`FiguresBand`)
One surface holding a `<dl>` of figures divided by hairlines: label, value, and an optional one-line definition (`note`). One per line under 480 px, two up to 1200 px, then three; exactly four or five figures sit in one row (five from 1280 px). `phone="list"` shows label left and amount right on a phone. A figure whose list exists is a link with the arrow icon. An unread figure shows "Unavailable" in body type and drops its note; it is never shown as 0.

### Page, section and record heads
- **Page head** (`staff-head`): the `h1` and the page's action at the right, above the tabs, never among the filters. A line under the title appears only when it changes what the person does.
- **Section head** (`staff-section-head`, `staff-panel-head`; `Panel plain` keeps the name for screen readers only, when the content says it): an `h2`, optionally a state chip beside it (`staff-section-name`), a count (`staff-title-count`), and that section's actions (`staff-section-actions`) at the right.
- **`RecordHeader`:** back link to the parent list, title, status chip, an optional plain sub-line (a campaign's company), `note` (what someone waits for here, with its chip), `primary` (the one main action plus `MoreMenu`), the route line as children, and `tabs`. `brief`, for the tabs after the first, leaves the route line out on a phone; give the state as a chip beside the title there.

### Route line (`RouteLine`)
The signature component. An ordered list drawn as a road: done stops are solid green with a tick, the current stop is gold with a pin and `aria-current="step"`, later stops are outlined. Each stop names the stage and may carry a date, a count or an owner. A stop is a link only when it opens a list. On a record under 640 px only the current stop is named; `wrap` lays pipeline stops two per row. Show only stages the record actually stores. On a driver the pin is the stage to come, noted "Not yet", so the stage reached is the chip beside the name; a stopped driver has the chip and no line. `staff-progress` is the short one-bar form for a table cell.

### Facts, lists and notes
- **Facts** (`staff-dl`): label and value pairs, "Not given" for a missing one; label above value on a phone, a 12rem label column from 640 px (`staff-dl-narrow` for short labels: 7rem beside the value at every width; `staff-dl-stack` always stacked).
- **Work list** (`staff-list` of `staff-row`): title and detail line, without an icon; `data-tone="red"` on the title puts a small red dot before what is urgent. A row that opens something carries `data-go` and shows its title in green.
- **Note** (`staff-note`), **history** (`staff-history`) and **activity** (`ActivityList`): plain rows divided by hairlines.
- **An opened conversation or enquiry** (`staff-inbox-pane`): a page of its own under a `RecordHeader` whose Back is `fixed` to the Inbox; the words first, its few facts at the right from 1024 px (above a conversation, under an enquiry on a narrower screen).
- **An email or phone number on a record** (`MailLink`, `PhoneLink`): a link that writes or calls. Each part of a contact has its own line.
- **Chips** (`Chip`, `StatusChip`; `DepartmentNames` prints departments as plain words): 24 px pills, 0.75rem 600; neutral, green, gold or red. `tone="quiet"` prints a normal state ("Running") as plain text in the same place, so the rows that wait, are late or stopped stand out. Chips side by side sit in `staff-chips`. A job reads the same on every page (`jobLook` in `lib/staff/job-states.ts`).

### Dialogs (`ActionDialog`, `MoreMenu`, `InfoDialog`)
- **`ActionDialog`:** a button that opens one native modal `<dialog>` (`showModal`, labelled by its title, Tab kept inside, Escape blocked while working). It holds a title, an optional description, fields (`DialogField`, `staff-two` for a pair), an error line and two buttons: dismiss left, confirm right; stacked with confirm on top under 480 px. `long` is for a form of many fields: two to a line from 640 px, the error line and buttons always in view. `InfoDialog` holds something to read and Close; with `print` it is a document, such as an invoice, at 56rem (`staff-dialog-wide`).
- **Outcome:** a refusal stays in the dialog as one plain sentence (`role="alert"`); if trying again cannot help, only "Close" remains. Success closes the dialog, shows a toast (`role="status"`, 6 s, optional link), then opens the next item or refreshes.
- **Validation:** the app's own sentence, not the browser bubble. The first bad field gets `aria-invalid="true"`, a red border and focus, and the message is built from its label: "Enter a reason.", "Choose a …", "Check the …". A form on its own page (Add driver) shows it under that field (`DialogField error`). Fields that must be seen or loaded first keep the confirm button off with `useConfirmWaits`.
- **Wording:** the title names the effect and the subject. A yes/no confirmation is a question ("Approve Marula Kitchens?", "Suspend Ada Obi?", "Send ₦20,336.51 to Tunde Adebayo again?"); a form is the action's name ("Record refund", "Record payment", "Ask for changes"). The confirm button repeats the verb ("Approve", "Record refund", "Issue", "Start job"). Dismiss is "Cancel", or "Back" where "Cancel" would read as the action. Hints are one short sentence about a consequence or a limit ("The advertiser sees this.", "Up to ₦1,000,000.00.").
- **`MoreMenu`:** a secondary button named "More actions" (shown as the three-dot icon, plus "More" from 640 px) opening a `role="menuitem"` list; arrow keys move, Escape closes and returns focus, a click outside closes. Destructive items are red. In a table its name includes the row ("More actions for …").
- **`NamedActions`:** up to two other actions as named buttons, three or more under `MoreMenu`. `links` shows them as plain links, for a table row or beside a section's heading.
- **`InfoDialog`:** the same dialog for read-only detail. It opens at its title; with `print`, "Print or save as PDF" is the main button at the right of "Close".

### Inputs / Fields
- **Style:** 40 px, 8 px radius, white, strong-edge border, 0.875rem; textarea at least 96 px. Label above (0.8125rem 600 muted), hint below (faint).
- **Focus:** green border and the 3 px green glow. **Invalid:** red border, red glow when focused.
- **Checks** (`staff-check`): a 44 px row per option without a box around it; options under each other share a hairline.

- **Advertiser:** `Field`, `TextareaField` and `SelectField` hold the label, the hint and the error, and `FilePicker` holds every file. A required label ends in " *"; an optional field that looks required ends in ", optional".

### Rows and figures in the advertiser portal
- **Rows:** a row that opens something carries `data-row-link` on its one link; `OpenRowsMain` makes the whole row open it.
- **Figures:** they share one panel, label above number, without icons. Home has four, two-up on a phone, once a campaign is running.
- **Long lists:** `FirstRows` shows the first rows (5 in Billing, 10 in Help) and the rest behind one button; an address that names a hidden row opens the list at it.
- **Campaign page:** the hero holds the name, dates, what the campaign waits for and one next step, without a picture (the van stands only on Home). Then what needs an answer now (submit, or the quotation until it is accepted and paid), the live map and results once it has started, artwork, budget, and two closed sections: "Quotation and details" and "Change or cancel".
- **A rare form stays behind its button** ("Create a report", "Send a message", "Change the design", "Change password") and opens in place, already open when there is nothing else to show.
- **Conversations:** two sides without boxes, theirs left on white and yours right on the green wash, with the name and time above.
- **`Done`:** the one line that says an action worked, with a check mark and `role="status"`.

### States
- **Empty** (`Empty`): one plain sentence in the place of the list. No icon, no illustration.
- **Unavailable** (`Unavailable`, `role="alert"`): one line naming what is missing (`what="campaigns"`: "Couldn't load campaigns.") and a "Try again" link, in a surface. A whole record keeps its back link and heading above it. A single figure or fact reads "Unavailable". A failed read is never shown as zero or as empty. The rail's count says "Waiting count unavailable" to a screen reader.
- **Refused** (`BelongsTo`): a centred surface, "This belongs to {department}", and a link to the person's own workspace. `NoWorkspace` ("You aren't in a department yet") and `PageNotFound` are the same form, without an icon.
- **Loading** (`ListSkeleton`, `TableSkeleton`, `FiguresSkeleton`, `ReviewSkeleton`): pulsing blocks in the final layout, `role="status"`, `aria-label="Loading"`.
- **Everywhere else:** `DataUnavailable` is one line, "Your invoices couldn't be loaded. Try again", with "Try again" only when that can help; when nothing on the page could be read, its `page` prop puts the page's own heading above the line. `EmptyState` is one line and, only where the person can put it right, one button. A page's loading shape is `PageSkeleton`.
- **Signed-out pages** (`AuthPage`): sign-in, registration, passwords and account set-up share one card, one logo that leads home and one heading. They and `/apply` sit in `SignedOutPage`, over the same moving street map (`StreetBackdrop`), which stays still for people who ask for less motion.
- **Form results** (`FormMessage`): plain words by the button, or in a long form beside the part they are about (the page goes there and the cursor lands on the field to change), green when it worked and red when it didn't. No box, no icon. A page whose form is done shows the message in its place.
- **Steps** (`Steps`): one row at every width, with a tick on each finished step.
- **Page not found** (`NotFoundCard`): one heading, one sentence, a button to the account and a link to the website.

### Evidence (`EvidenceViewer`)
Tiles show each image whole (`object-fit: contain`), with its name and state beneath; a tile opens a full-screen viewer with labelled zoom, rotate, previous, next and close buttons.

## Do's and Don'ts

### Do:
- **Do** build staff screens from the staff kit and existing `staff-` classes, and reference tokens by their real names (`var(--color-amber)`, `--staff-wash`).
- **Do** keep one primary action per record page and per dialog, and put every other record action under "More actions".
- **Do** give every figure an exact definition in its note when the label alone is ambiguous, and link a count to the list that equals it.
- **Do** show "Unavailable" for a figure that could not be read, and "Couldn't load {what}." with "Try again" for a list, panel or page.
- **Do** say "We couldn't confirm this was saved. Refresh the page to check before trying again." when an action's answer was lost (`sendRefusal`); "Couldn't reach the server. Try again." is for reads only.
- **Do** use the house terms on staff screens: "Companies", "To pay", "Record refund", "Needs you", "Waiting".
- **Do** format money as ₦ with thousands separators and two decimals, dates as "Thu 3 Dec" and "Sun 3 Jan – Wed 10 Feb 2027" (the year only when it isn't this one), and times as Nigeria time.
- **Do** add a new view as a tab, a filter or a contextual action on the page that already holds those records.
- **Do** choose a `stack` mode for every table and check it at 360 px; use `"rows"` for money lists.
- **Do** name every landmark, table, dialog, menu and icon-only button (`aria-label`, `caption`, `aria-labelledby`), mark the current item with `aria-current`, and wrap each control in its label.
- **Do** keep the visible focus ring (2 px green, 2 px offset; pale green inside the rail; gold in the viewer) and the "Skip to content" link.

### Don't:
- **Don't** say anything twice: no subtitle that restates the title, no helper text that repeats a label, no status sentence beside a chip that says the same.
- **Don't** show an element that looks interactive and does nothing. A row, stop or figure is styled as a link only when it opens something.
- **Don't** draw a stage, step or progress value the record does not store.
- **Don't** add targets, trends, percentages or comparisons that no recorded rule defines.
- **Don't** put implementation or provider detail on screen: no internal ids, codes, hashes, gate names or payment-provider names.
- **Don't** let any page scroll sideways at 360–390 px.
- **Don't** use green on something that cannot be clicked, gold for anything but the current position, or red for anything but a refusal, an error, a late date or a destructive action.
- **Don't** nest a surface inside a surface, or build a dashboard from same-size metric cards; figures go in one ruled band.
- **Don't** add uppercase or letter-spaced labels, a small label above a heading, gradient text, or a blurred glass surface.
- **Don't** rely on the browser's validation bubble or `window.confirm`; use `ActionDialog`.
- **Don't** add a menu item or a page for something a tab or filter on an existing page can hold.
