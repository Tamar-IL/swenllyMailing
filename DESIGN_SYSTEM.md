# Laiby Design System

The permanent reference for every Laiby screen. The approved source is `design/reference/laiby-workspace-v12.html`; the values here were measured from it. See every component and state running at `#/showcase`.

If documents disagree: the approved prototype wins for the workspace, then this file, then `AI_DESIGN_RULES.md`. Product and consent rules come from `docs/01-prd-email-marketing.md` and are never relaxed for the sake of a design.

## 1. Character

Laiby is a quiet Hebrew writing desk. The person's mail is the loudest thing on the screen; the interface recedes.

- White page, faintly green sidebar, dark pine text. Hierarchy comes from space, weight and hairlines, not boxes.
- One dark action per view. Everything else is quiet until it is needed.
- Lime is a signal, not decoration: the send arrow, the knob of an active control, the "current" tag. Never a background, a heading or a chart colour.
- Red is only for errors and removal.
- Copy is short, addresses the person directly and says what happens next.

## 2. Tokens

All tokens live in `app/src/design/tokens.css`, the only file allowed to hold raw colours. `npm run lint:design` enforces that.

| Group | Use |
|---|---|
| `--text`, `-muted`, `-subtle`, `-label`, `-placeholder` | Main text, secondary text, headings of groups and meta, field labels, placeholders |
| `--surface`, `-side`, `-raised`, `-sunken` | Page, sidebar and detail panel, objects in a conversation, wells |
| `--fill-hover`, `-row`, `-soft`, `-lit`, `-selected`, `-active` | Hover, row hover, quiet active, pressed, selected row, selected and hovered |
| `--line`, `-soft`, `-control`, `-input`, `-focus` | Region edge, row divider, buttons, inputs, focused input |
| `--select`, `--focus-ring`, `--status-live`, `--danger` | Selection on the mail canvas, keyboard focus, live status, errors |

**Type.** DM Sans for Latin and digits, Noto Sans Hebrew for Hebrew, both embedded. Only weights **400 and 700** exist; 500 and 600 render as one of them, so never write them.

| Token | Size | Use |
|---|---|---|
| `--text-12` | 12 | Group headings, table heads, hints |
| `--text-13` | 13 | Meta, chips, secondary buttons |
| `--text-14` | 14 | Controls, navigation, rows |
| `--text-15` | 15 | Body and the screen title in the header |
| `--text-16` / `17` | 16 / 17 | Conversation / composer |
| `--text-21` | 21 | Dialog title, step title |
| `--text-28` | 28 | The one figure a view is about: replies, active people, recipients. One per view, never a row of them |
| `--text-hero` | 35–53 | The workspace greeting, and the title of the homepage |

**Space** `--s-1…10`: 2, 4, 7, 9, 12, 15, 18, 24, 30, 42. **Radius** grows with the object: 5 tag, 7–9 control, 12 popover, 14 card, 18 dialog, 21 composer. **Elevation** is only for things that float (`--e-menu`, `--e-dialog`, `--e-tool`). A page region never has a shadow.

**Motion.** `--t-fast` .14s for hover, `--t` .2s for controls, `--t-panel` .32s for panels, all on `--ease`. Motion explains where something came from. With reduced motion everything is immediate.

**Layers.** Use the `--z-*` tokens. Dialogs use the browser's top layer.

**Icons.** 24-unit line icons, stroke 1.7, from `ui/icons.ts`, at 19 / 16 / 14px. Add missing ones there in the same style; do not add an icon package.

## 3. Layout

```
sidebar 226 (215–390, or 60 slim) | list or conversation | detail or mail canvas
```

**Two ways to work, two side menus.** The first row of both is fold, logo, and at the far end a switch of two icons (two bubbles: with Laiby, angle brackets: alone). The chosen half is lighter and fills the full height of the switch. An open mail stays open on the other side. Its names are in the tooltips.

| | With Laiby (`#/`) | Alone (every other address) |
|---|---|---|
| Side menu | Light: new conversation, favourites, conversation history | Pine (`.desk`): overview, campaigns, subscribers, groups; then templates, files, import and domain; the joining address at the end. The person's row at the end of both opens account, team, another business and sign-out |
| A mail | Conversation beside the mail | The same editor across the screen (`#/write/<id>`), with planning and sending in its header |
| Laiby | The whole workspace | A bubble, closed until asked |

The pine menu lists only screens that exist. History never appears in it, and product screens never appear in the light menu.

**The bubble** (`shell/Bubble.tsx`) sits at the end of the screen, above any bottom bar, and never over an action. Beside an open mail it is that mail's conversation. Elsewhere it answers a few questions from the owner's own data (`data/ask.ts`); each figure is counted, and anything else gets an honest "no answer yet". `openBubble(words)` opens it with a request ready.

The sidebar starts at the right in Hebrew. Dividers can be dragged, moved with the arrow keys and reset with a double click. Each kind of screen remembers its own split.

| Width | What happens |
|---|---|
| over 1130 | Three regions |
| 850–1130 | Slim sidebar opens as an overlay; two regions |
| under 850 | One region at a time; a detail opens over the list, and Back returns |
| under 680 / 450 / 390 | Tighter padding, larger targets, dialogs fit the width |

New list pages respond to the width of **their own region** (`@container page`, 860 / 760 / 560), because an open detail panel narrows the list on any window.

**Patterns to reuse**

- **List screen:** `ListFrame` from `screens/frame.tsx`: header (title, quiet actions, one dark action), underlined tabs with counts, a row of icon tools, collapsible groups of flat rows, and a detail panel. This is the founder's stated preference for all lists and data. `Subscribers.tsx` is the model.
- **Step flow:** a centred `--measure` column, one decision per step, the steps in the header and actions in a bottom bar. `Import.tsx` is the model.
- **Live header:** one pine panel per screen at most, with the one thing worth copying and a brand line that runs when something really happens. `Groups.tsx` is the model.
- **Edit in the result:** the reply is edited inside the mail itself, never in a form beside a preview. What cannot change is shown in place with a lock.
- **Show the mail, not an icon:** wherever a campaign appears, `MailArt` draws the real mail, small. A dialog that sends it shows it whole beside the choices.
- **What happens next leads:** `NextUp` opens the campaign list with the coming send, and becomes the live progress while it goes out. It steps aside for a search, a filter or another tab.
- **Workspace:** conversation beside a mail canvas. It is approved; do not redesign it.

### Brand materials

From `design/brand`, made smaller in `app/src/assets`. One material and one element for each surface, never behind small text on white.

| Asset | Where |
|---|---|
| `pine-cotton` | The pine menu (the texture alone, with no line drawing on it), pine panels, the bubble |
| `return` | The bubble's header |
| `orbit` (pine line, 10%) | Behind Laiby's greeting in the bubble |
| `mint-layers` | The panel above the templates |
| `pine-layers` | The first band of the homepage, mail covers, the panel when nothing is scheduled, sign-in |

## 4. Components

Import only from `app/src/ui`.

| Component | Rule |
|---|---|
| `Button` | `cls="dark"` primary (one per view), `line` alternative, none for quiet, `link` inside text, `danger` removal, `red` final confirmation |
| `IconButton` | `label` is required; it is both the accessible name and the tooltip |
| `Field` | Label above, one message below: the error replaces the hint |
| `Select` | Replaces native selects. Pass `search` for more than about eight options |
| `Range` | A size from a few steps. `text` says the chosen step in words |
| `Packages` (`screens/Packages.tsx`) | The packages and prices, on the homepage and in `#/plan`. The numbers live only in `data/plans.ts` |
| `Checkbox`, `Radio`, `Switch` | A checkbox selects or agrees; a switch applies at once |
| `Tabs` | `views` is the underlined row that filters a list and shows counts; `sTabs` switches the content of a panel |
| `Fold`, `useFolds`, `FoldAll` | Collapsible groups for any list that can grow: by month, stage or letter. The first groups start open, choices are remembered, and search or filter opens everything. A single group has no heading. `plain` is for sections of a detail panel |
| `ToolButton`, `SearchTool` | Filter, sort and search are icons only, each with a tooltip. A dot marks an active filter, and a removable chip names it. Search opens from its icon and folds back when empty |
| `SearchField` | Filters as you type. Escape clears |
| `<When at>` | Every date on a screen. Gregorian, Hebrew or both, as the person chose. Never format a date in a screen |
| `Tray` (`screens/PeopleTable.tsx`) | Conditions and sort levels, inline under the tools, never in a popover. The quick filter stays one click away |
| `InlineEdit` | Click, type, Enter to save, Escape to cancel. The error appears in place |
| `Count` | A number that ticks when it changes while the owner is looking, never on first sight |
| `arrived(id)`, `onArrival` | A person who joined just now: the row flashes mint once, and one toast says who. Never for the owner's own actions |
| `Status` | Dot plus word. The shape differs too, so colour is never the only signal |
| `Chip` | A group or an active filter, removable in place |
| `LaibyNote` | One finding by Laiby with one action. At most one per view, and it can be dismissed |
| `StateMessage`, `SkeletonRows` | Empty, no result and error; loading in the shape of what will appear |
| `Trend`, `Bars` | The only two charts. One hue, no grid, always from zero, time from left to right. Every value can be reached by pointer and keyboard, and a bar opens what it stands for. Bars compare replies only with earlier mail to the same audience |
| `Dropzone`, `Progress`, `Calendar` | Upload, measured progress, choosing a day with blocked days explained |
| `openMenu`, `openPop`, `openDialog`, `confirmDialog`, `toast` | The only ways to open a layer |

Mail-specific tools (block toolbar, insertion, inspector, version history) live in `app/src/workspace`.

## 5. Interaction system

| Situation | Behaviour |
|---|---|
| Reversible change | Happens at once, and the toast offers "ביטול" |
| What undo does | Reverses only its own change, on the records it touched. It never pulls back a send that started or anything that happened since |
| Scheduling or sending | Freezes the content and the audience. Later edits wait for "עדכון הדיוור". Status, calendar, audience and the unsubscribe line are checked again at the click and when the time comes |
| Dates and times | Always Israel time, through `data/calendar.ts` |
| Deletion that the trash keeps | No question. A toast with "ביטול", then 30 days in "סל מחזור" |
| Permanent or outward change | `confirmDialog`; the button names the action ("מחיקת הטיוטה"), never "אישור" |
| Secondary actions | On row hover, on focus and in "⋯". Always visible on touch |
| Selecting rows | Checkbox, Shift for a range. The bulk bar takes the place of the filters |
| Opening a row | The list stays, the panel opens and the address changes, so Back and links work |
| One layer at a time | Opening a menu closes the previous one. Escape closes the top layer only |
| Focus | Moves into a dialog (`data-autofocus`) and returns to the control that opened it |
| Validation | On submit or on leaving a field, never on the first keystroke. Typing clears the error |
| Disabled | Only when the reason is visible. Otherwise allow the click and explain |
| Long work | Progress, pause, leaving the screen, and resuming after an interruption |
| Laiby's help | Appears where the problem is, says what was found, and never acts without a click |

**Keyboard**

| Key | Action |
|---|---|
| Ctrl/⌘ K | Search everything |
| Ctrl/⌘ Z, Shift+Z | Undo, redo in the workspace |
| ↑ ↓ | Move between rows, menu items and options |
| Enter / Shift+Enter | Send or confirm / new line |
| / | Commands in the composer |
| Escape | Close the top layer, then the detail panel |

## 6. States

Every data view has five: **loading** (skeleton rows), **empty** (what will appear, and how), **no result** (with a way to clear), **error** (what is safe, and retry) and **populated**. Preview them with `?state=loading`, `empty` or `error`, for example `#/subscribers?state=error`.

## 7. Hebrew and direction

- Write logical CSS: `margin-inline-start`, `inset-inline-end`, `text-align: start`.
- Wrap addresses, URLs and file names in `<bdi dir="ltr">`; inputs for them get `dir="ltr"`. Never fix order by adding characters to the data.
- A logical margin follows the element's **own** direction. A `dir="ltr"` child needs the opposite side.
- Numbers go through `ops.num()`, dates through `ops.when()`. Hebrew needs a separate singular: "כתובת אחת", not "1 כתובות".
- Arrows and chevrons that mean "forward" point left.
- Words: מנוי, קבוצה, דיוור, טיוטה, ממתין לאישור, הוסר, חסום. Use one word for one thing.

## 8. Accessibility

Every control has a name, a visible keyboard focus and a target of at least 36px on touch. Errors are linked to their field, and results are announced with `role="status"` or `"alert"`.

Known exception: two approved prototype greys fall slightly short of the 4.5:1 text contrast target. `--text-subtle` measures 4.44 on the sidebar and detail panel, and `--text-placeholder` 3.89. They are unchanged to keep the workspace faithful; do not use them for essential information.

## 9. What is real

| Area | Prototype behaviour | Mock in this phase | Connected to production |
|---|---|---|---|
| Workspace editing, undo, versions, image, forms, flows | Ported | Without a server: kept in this browser | Drafts, versions, trash and handing over: yes, through `server/`. The conversation stays in the browser |
| Laiby writing and changing mails | Scripted | Without a server or a key: scripted, and marked "מצב הדגמה" | Yes, through `server/src/laiby.ts`. Forms and flows are still scripted |
| Publishing a form or flow | Simulated | Simulated | No |
| Templates, a blank mail, writing alone | | | Runs fully in the browser |
| Laiby's answers in the bubble | | Without a server: from the invented data | Counted from the real lists. No language model: it knows a fixed set of questions, among them buying and connecting a domain |
| Subscribers, groups, consent records | | Without a server: invented people, saved in this browser | Yes, through `server/` |
| Own fields, saved views, pictures of people, the bell, erasing a person | | Without a server: kept in this browser | Yes, through `server/` |
| Privacy policy, accessibility statement | | Drafts with blanks for the details of the business | The text is public; it is not approved by a lawyer |
| Joining by mail, the automatic reply, leaving, sign-in | | Without a server: "הדמיית הצטרפות" | Yes, through `server/`. The mail providers have not been tried live |
| Scheduling, sending, results, test mail | | Without a server: simulated by a timer; no mail leaves | Yes, through `server/`. The mail provider has not been tried live |
| Files by mail: upload, the button, who received | | Without a server: only the file's name is kept, and nobody receives it | Yes, through `server/`. The mail providers have not been tried live |
| The team and the account | | Without a server: four invented people; changes stay until the page closes | Yes, through `server/`. Google sign-in needs a client ID and was not tried live |
| Homepage (`#/welcome`, and the plain address for a visitor), packages | | An invented business in the example mail. Without a server: an invented package | The limits: yes, through `server/src/plans.ts`. Paying: no. A request opens a ticket, and whoever runs Laiby sets the package in `#/businesses` |
| A studio's own domain | | Without a server: invented records, and every check succeeds | Yes, through `server/`, when it has a Mailgun API key. Not tried live |
| Import: reading CSV and XLSX, checking, fixing | | Reading and checking are real, in the browser | Saving: yes, through `server/` |

**Two modes, one interface.** When `server/` delivers the app, it adds `<meta name="laiby-api">` and the lists come from the server; otherwise the app is a demo. Every change is an `Action` (`app/src/data/actions.ts`), applied on screen at once and checked again in `server/src/people.ts`. A new rule belongs in both.

Not designed yet: a dark theme (the approved prototype is light only).

## 10. Run and check

See `app/README.md`. Checklist: `docs/design/QA_CHECKLIST.md`. Comparison with the prototype: `docs/design/comparison/README.md`.
