# UX Flows — FT-2: the Assistant, Import, Groups, Templates

**Gate:** Phase 0 (design) of `docs/product/43-ft2-build-plan.md` · **Owner:** product-designer · **Date:** 2026-12-13
**Binding inputs:** `docs/product/42-ft2-assistant-v2-prd.md` (APPROVED v5), `41-ft2-drafting-assistant.md`, `docs/design/11-ux-flows.md` (screens, tone, composer §2.4, L1–L11), `15-visual-system.md` (tokens, components, motion rules), `apps/web/src/i18n/he.ts` (closed vocabulary).
**Hands to:** `ui-visual-designer` (card/bubble/table styling inside the existing system), `frontend-engineer`, `backend-engineer` (items marked **[BE]**), `software-architect` (items marked **[ARCH]**).
**Scope:** flows, structure, states, Hebrew copy. No code. Where this document and 11/15 disagree, §13 lists the change explicitly.

---

## 0. Design thesis for FT-2

> **Two voices, never confused. The assistant *talks*. The app *shows and does*.**

The whole feature is safe and understandable only if the owner can tell, at a glance, which of the two they are looking at:

| Voice | Looks like | May contain | May never contain |
|---|---|---|---|
| **העוזר** (the assistant) | Plain text paragraph, labelled `העוזר` | Explanations, next-step guidance, suggested group names, drafted template text | Any address, name, file name, per-recipient fact. Any claim that it sent/added/changed something that it did not. |
| **מהמערכת** (app-rendered card) | A bordered object with a header strip labelled `מהמערכת` | Real data straight from our database: the review table, counts, group members, template preview, buttons | Anything the model wrote, except where a card explicitly says "טיוטה מהעוזר" and shows it as an editable draft |

This is the visible form of INV-AI-2. It also solves a trust problem that has nothing to do with security: a non-technical owner who sees a table of their own people inside a chat will otherwise assume "the AI has my list". The label and the one-sentence privacy note (§5.4) answer that question before it is asked.

Second thesis, inherited from 11-ux-flows §0: **nothing the system does may be invisible.** Every assistant-prepared change appears as a card with an **Undo** (§6.7); every import narrates itself in the same Hebrew sentence form as the Home feed (L1).

Third: **the product works fully without the assistant** (AI-7). Every card is a thin view on a normal app record with normal buttons. If the model is down, every card already on screen still works. The assistant is a *guide to* the product, never the *only door into* it.

### 0.1 Voice rules for assistant copy (binding on the prompt-engineer)

1. **Plural address to the owner** ("לחצו", "העלו"), matching the product (`11 §4.0`). No gendered second person.
2. **No gendered first person.** Hebrew first-person present tense is gendered ("אני מכין/מכינה"). The assistant uses **past tense and future tense** (`הכנתי`, `אטעה`, `נמשיך`) and noun/"אפשר" constructions. Never "אני מבין/ה".
3. **Calm, short, one next step.** Max 3 short paragraphs per message. End with the one thing to do next, or a card.
4. **No jargon:** not "ייבוא CSV parsing", "token", "API", "prompt", "מודל", "AI" on its own (the label is `בינה מלאכותית`, used once, in the intro and the info panel).
5. **Never says it did something it only prepared.** Prepared = `הכנתי`. Done by the owner = shown by the card after the click. The assistant never writes "שלחתי", "הוספתי נרשמים", "אישרתי".
6. **Never asks for personal data** (AI-0). It asks for *none* of: addresses, names, phone numbers. It points to the card: `להוספת אנשים — השתמשו בכרטיס "הוספת נמענים". אני לא רואה אותם.`
7. **A typed "כן"/"שלח" is not a click** and the assistant says so, once, plainly, then shows the button (§6.8).
8. **Never mentions file names or any value from data.** It can say counts the app handed it (`נמצאו 197 כתובות תקינות`).

### 0.2 Vocabulary decisions (extend the closed vocabulary)

| Concept | UI word | Notes |
|---|---|---|
| People on the list | **נרשמים** | Not "נמענים" except on the *send* surface (existing `נמענים` field in composer). The PRD's "recipients" maps to **נרשמים** in setup, to avoid two words for one thing. |
| Import | **ייבוא** / `ייבוא מקובץ` | |
| Group | **קבוצה** / **קבוצות** | |
| Template | **תבנית** / **תבניות** | |
| Test email | **מייל בדיקה** | Existing term (Home self-test); button `שליחת בדיקה אליי`. |
| Assistant | **העוזר** | Brand name "Swenlly" is not repeated in the label. |
| Not imported | **לא ייובאו** | Never "נדחו"/"שגיאות" — it is not the owner's error. |

---

## 1. Information architecture changes

The nav stays at **six** destinations (11 §1.1). We add no top-level items.

| New thing | Where it lives | Why |
|---|---|---|
| **Import** | `[ייבוא מקובץ]` button on **נרשמים**, beside the existing `[הוספת נרשם]`. Route `/subscribers/import/:importId` (full-screen, no sidebar clutter: shows only a back link `→ חזרה לנרשמים`). | Importing is a subscribers action. |
| **Groups** | A second-level toggle at the top of **נרשמים**: `נרשמים · קבוצות`. Routes `/subscribers/groups`, `/subscribers/groups/:id`. | Groups are views of the same people; a seventh nav item would make an optional feature look mandatory. |
| **Templates** | A second-level toggle at the top of **דיוורים**: `דיוורים · תבניות`. Routes `/broadcasts/templates`, `/broadcasts/templates/:id`. | Same reasoning. |
| **Assistant setup (first run)** | Route `/start`. Full page, the first screen for every new user. | §2. |
| **Floating assistant** | Every authenticated screen except `/start`, login and print views. | §4. |

**Setup progress strip (manual mode):** on any screen that belongs to an unfinished setup step (נרשמים, קבוצות, תבניות, composer) a slim strip appears at the block-start of the content area until setup is complete or dismissed: `הגדרה · צעד 2 מתוך 4: קבוצות   [המשך]  [הסתרה]`. It is the manual-mode mirror of the checklist, and it is how "no lost progress" is visible. Dismissal is per-session; the Home checklist remains.

---

## 2. AI-first onboarding — `/start`

### 2.1 Who sees it and when

| Condition | Landing |
|---|---|
| First ever login, setup not complete, assistant **available** | `/start` |
| First ever login, assistant **unavailable** (kill switch, cap, provider down at load) | **Home with the manual checklist.** No error, no apology banner — the owner never knew there was an assistant. A single quiet line appears in the checklist header: `אפשר להתקדם צעד אחרי צעד. העוזר יהיה זמין בהמשך.` |
| Returning login, setup incomplete, last mode was AI | Home (checklist visible) — **not** `/start` again. The bubble is present, closed. We never auto-open the assistant after the first session. |
| Setup complete | Home as today |

Rationale: AI-first is for the *first* session. After that the owner is in control of where they land; being thrown back into a chat on every login would feel like being nagged.

### 2.2 Layout (desktop ≥ 1024px)

RTL. No sidebar on `/start` (the owner has not yet got anything to navigate to; a full nav is noise). A slim top bar:

```
[ Swenlly ]                                              [ הגדרה ידנית ]   [ יציאה ]
```

- `הגדרה ידנית` is a **secondary button with text**, always visible, never in a menu, never styled as a text link. This is the founder's requirement and also the escape hatch for owners who simply do not want to talk to software. Its tooltip/subtext: none. Its label never changes.

Body, two columns (`2/3` + `1/3`, the checklist on the **inline-end** side = physical left, so the reading order in RTL is: conversation first, then the map):

```
┌──────────────────────────────────────────────┬────────────────────────┐
│  [conversation: scrolling log]               │  התחלה — ארבעה צעדים   │
│                                              │  ✔ 1. נרשמים           │
│   העוזר:  שלום …                             │  ◐ 2. קבוצות           │
│   ┌ מהמערכת ──────────────────────┐          │  ○ 3. תבנית            │
│   │ הוספת נמענים …                │          │  ○ 4. מייל בדיקה       │
│   └───────────────────────────────┘          │                        │
│                                              │  [הגדרה ידנית]         │
│  ─────────────────────────────────────────   │                        │
│  [ כתבו כאן … ]                    [ שליחה ] │                        │
└──────────────────────────────────────────────┴────────────────────────┘
```

- Conversation column max width `--measure-notice` + card width; the input is pinned to the bottom of the column.
- The checklist is a **live view of the setup-state record** (§3), not chat output.
- **Mobile (< 768px):** one column. The checklist collapses into a sticky strip under the top bar: `צעד 2 מתוך 4: קבוצות ▾`; tapping opens a sheet with the four rows. `הגדרה ידנית` stays in the top bar (text label, never icon-only).

### 2.3 The checklist (4 steps) — rows and states

| # | Row title | Row subtext (live) | "Done" means | Skippable? |
|---|---|---|---|---|
| ① | `נרשמים` | `{n} נוספו · {m} כבר אישרו` | An import (or ≥1 manual add) has been **confirmed by the owner's click**. Not "someone replied כן" — that depends on third parties. | No (everything needs people) — but see "אין לי קובץ" §2.5. |
| ② | `קבוצות` | `{n} קבוצות` / `אפשר לדלג — כולם ברשימה אחת` | ≥1 group exists, **or** the owner chose `דלגו`. | Yes |
| ③ | `תבנית` | `{name}` / `אפשר לדלג` | ≥1 template saved, **or** skipped. | Yes |
| ④ | `מייל בדיקה` | `נשלח אל {address}` | A test mail was sent **and** the owner answered `הגיע`. | No |

Row states — **word + shape + colour** (15 §0.2): `✔ הושלם` · `◐ בתהליך` · `○ עוד לא` · `⤼ דולג` (skipped counts as complete for progress, but is visually distinct and re-openable). The header counts honestly: `התחלה — ארבעה צעדים (2 מתוך 4 הושלמו)`.

- Steps are **not a forced sequence.** The owner may open ③ before ① . The only hard dependency: ④ needs a verified owner address (see §9.4). If ① is not done, ② and ③ still work (groups can be created empty; templates need no people).
- Clicking a row in **AI mode** appends an app-generated assistant turn + the relevant card at the bottom of the chat and focuses it (no model call; works with the model down). In **manual mode** the same click navigates to the real screen. Both write the same records.
- When all four are complete: a toast `ההגדרה הושלמה. אפשר לכתוב את הדיוור הראשון.`, the checklist is replaced (Home) by the existing "send the first broadcast" card (11 §2.1.A step 3), and the assistant offers (once) `לכתוב את הדיוור הראשון?`.

**Reconciling with 11 §2.1.A:** the three existing Home steps (address ready · self-test · first broadcast) are not removed. The address row is shown as a pre-checked informational line *above* the four steps (`✔ הכתובת שלכם לקבלת הרשמות מוכנה`, not counted). The self-test (L2) stays as the permanent Home element it already is.

### 2.4 The first message (app-rendered, not model-generated)

The opening turn is **fixed text rendered by the app**, so it appears instantly, costs nothing, and cannot be wrong. It is styled as the assistant's voice (label `העוזר`):

```
העוזר

שלום {name}.
אני העוזר של Swenlly — תוכנה, לא אדם, וייתכן שאטעה.
נכין יחד ארבעה דברים לפני הדיוור הראשון: נרשמים, קבוצות, תבנית, ומייל בדיקה אליכם.

כל מה שמשנה משהו אמיתי — להוסיף אנשים, לשלוח מייל — עושים אתם, בלחיצה על כפתור.
את הכתובות של הנרשמים אני לא רואה.

מתחילים בנרשמים. מה יש לכם?
```
Followed immediately by the **add-recipients card** (§5.2 card A). No free-typing is needed to proceed. A first-time owner who never types a word can finish setup by pressing buttons — which matters, because typing Hebrew into a chat is not a skill we can assume.

Quick-reply chips under the card (app-rendered buttons; each posts a fixed owner message and a fixed or model reply):
`מה זה "ממתין לאישור"?` · `למה צריך אישור?` · `אין לי קובץ`

### 2.5 "I don't have a file" — the realistic path

Many small owners keep their list in a phone, an old Excel, or on paper. `אין לי קובץ` yields (assistant text + card):

```
העוזר:  אין בעיה. יש שלוש דרכים להתחיל:
        • להדביק רשימה (כתובות אחת מתחת לשנייה) — בכרטיס שלמטה.
        • להוסיף כתובת אחת בכל פעם.
        • לשתף את כתובת ההרשמה שלכם, ואנשים יצטרפו בעצמם.
```
+ the add-recipients card with the "paste" tab focused, and a `[העתקת הקטע להזמנה]` (the existing invitation block, 11 §4.10). Step ① is done by a confirmed import/manual add; for owners who choose only "share the signup address" the step offers `דלגו — אתחיל בלי רשימה` which marks ① **skipped** and lets them continue to ②–④. (A product that blocks setup because the owner has no file is a product that loses the owner.)

### 2.6 Switching manual ⇄ AI, and resuming

**Principle:** setup state is app state (the PRD's rule). The chat is a *view*. Nothing the owner does in either mode can be lost by switching.

| Moment | What happens | What the owner sees |
|---|---|---|
| `הגדרה ידנית` pressed mid-conversation | Navigate to Home. Conversation is stored. Any upload being scanned **continues server-side**. | Toast `עברתם להגדרה ידנית. כל מה שהכנתם נשמר.` Home shows the checklist and, if an import is waiting for the owner, an action strip card (11 §2.1.B style): `יש ייבוא שמחכה לאישור שלכם: {n} כתובות.  [המשך]` |
| Owner clicks the bubble in manual mode | Panel opens with the stored conversation. App generates one deterministic line at the end: `ברוכים השבים. נשארנו בצעד {k}: {title}.` and re-renders the relevant card with **current** state. | Cards are never stale snapshots: an old import card that has since been confirmed reads `הייבוא בוצע` (§5.2 card D). |
| Owner finishes step ② manually, then opens the assistant | Checklist shows ② ✔; the assistant's welcome-back names step ③. | No re-asking, no duplicate group suggestions (the assistant is given the checklist state as enums). |
| Owner does something in chat that is then changed manually (e.g. renames a group the assistant created) | The group card shows the current name. | Cards render from the record, not from message text. |
| Return visit, panel open | Last 40 messages shown; `[הצגת הודעות קודמות]` above them. | Scroll position at the newest message. |
| `⋯` menu → `התחלת שיחה חדשה` | Confirm: `השיחה הקודמת תימחק. כל מה שהכנתם — קבוצות, תבניות, נרשמים — נשאר.` `[ביטול] [התחלה מחדש]` | Setup state untouched. |
| Uploaded file not yet confirmed | Kept for **7 days**, then deleted. **[ARCH]** (assumption: it contains recipient data, so it must expire.) | On the import card and the import screen: `הקובץ יימחק אוטומטית בעוד {n} ימים אם לא תאשרו.  [מחיקה עכשיו]` |

---

## 3. Setup-state contract (what the UI assumes) **[BE]**

One record per tenant, `setup_state`, read/written by both modes:

`{ step1: pending|in_progress|done|skipped, step2…, step3…, step4…, mode_last_used: ai|manual, started_at, completed_at, imports: [ids], groups: [ids], templates: [ids], test_sent_at, test_confirmed_at }`

- The checklist, the progress strip, the Home card and the assistant's read tool all derive from it.
- The assistant's read tool returns **only** the four step enums + counts (AI-3). It never receives names of groups or templates the owner typed (those are owner/LLM text and are fine to show, but the *tool result schema* is counts/enums/IDs; the app, not the model, renders names in cards).

---

## 4. The floating assistant (bubble + panel) — every authenticated screen

### 4.1 Placement (RTL)

- **Bubble position: block-end / inline-end** — in RTL that is the **bottom-left** corner, `24px` from both edges.
  Rationale: the sidebar is physically right; toasts anchor at inline-start = right (15 §4.16); modals put primary at inline-end. The bubble at inline-end/left collides with neither the nav nor toasts and sits where the owner's eye ends a leftward scan.
- Offsets: above the composer's pinned lint bar (bubble moves up by its height); above the mobile bottom tab bar; above the offline bar.
- Hidden on `/start`, login, print/PDF views, and while any modal is open (the modal traps focus; the bubble is inert behind it).
- **Not icon-only.** A labelled pill: `[ (geometric speech glyph)  שאלו את העוזר ]` — a geometric speech-glyph (no figure, no face, no avatar — 15 §0 rule 3) plus the words. An icon-only bubble is a guess for a non-technical user. Height 48px, min-width 44px touch target.
- **Attention:** no pulsing, no bouncing, no auto-open after first session. If something is waiting for the owner (an import ready for review, a reply finished while the panel was closed), a **text badge** shows next to the label: `1 מחכה`. Never a colour-only dot.

### 4.2 Panel

| | Desktop | Mobile (< 768px) |
|---|---|---|
| Form | Docked panel anchored to the bubble, `400px × min(640px, 100vh − 96px)`, inline-end/bottom. **Non-modal:** the page behind stays usable (so the owner can look at the subscribers table while asking about it). | Full-screen sheet (`100dvh`), modal, slides up on the block axis only (15 §8). |
| Header | `העוזר` + `ⓘ` (opens the privacy note, §4.4) + `⋯` (new conversation) + `סגירה` (text button) | Same; `סגירה` top inline-end |
| Body | The log (`role="log"`) | Same |
| Footer | Textarea + `שליחה` button + helper line (§4.3) | Same; respects on-screen keyboard (visualViewport) so the input is never hidden |
| Open / close | Click bubble; `Esc` closes; focus returns to the bubble. Panel open state persists across in-app navigation (stay open while moving between screens). | Closing returns to the screen exactly as left |

- No "minimise to a header strip" state — one open state, one closed state.
- Mobile: because cards contain tables, **cards on mobile never show a table.** They show counts + `[בדיקה ואישור]` which routes to the full-screen review (§7.3). On the review screen the table becomes a list of stacked rows (address on its own line, reason beneath).

### 4.3 The input

- Multi-line textarea, `dir="auto"`, placeholder `כתבו כאן מה צריך…` (never the only label — has a visible `aria-label` `הודעה לעוזר`).
- **Send:** desktop `Enter` sends, `Shift+Enter` new line; **mobile `Enter` = new line**, explicit `שליחה` button (Hebrew soft keyboards make accidental Enter common).
- Max 2,000 characters; counter appears at 1,800: `נותרו {n} תווים`. Over: `ההודעה ארוכה מדי. קצרו אותה או חלקו לשתיים.`
- **Persistent helper under the input**, `--fs-200 --text-muted`:
  `אל תכתבו כאן כתובות או פרטים של נרשמים — להוספת אנשים יש כפתור.`
- While the assistant is thinking, the send button is disabled; the textarea stays typeable (draft preserved).
- Attachments: **none in chat** (no paperclip). Files go only through the upload card — this keeps the data gate to exactly one door.

### 4.4 The privacy note (`ⓘ`) — one fixed paragraph, app-rendered

```
מה העוזר רואה?
העוזר רואה את מה שאתם כותבים לו כאן, את הטיוטות והתבניות, ומספרים כלליים — למשל כמה נרשמים יש.
הוא לא רואה כתובות, שמות או את תוכן הקבצים שהעליתם. הטבלאות שאתם רואים כאן מגיעות ישירות מהמערכת, לא מהעוזר.
העוזר מכין — ורק אתם מאשרים. הוא לא יכול לשלוח מייל, להוסיף אנשים או לשנות הגדרות.
```
This is also the Amendment 13 notice surface for chat text (advisor to confirm wording; **flag Q3**).

### 4.5 States

| State | Trigger | What the owner sees | Input | Notes |
|---|---|---|---|---|
| **Closed, idle** | — | Pill | — | |
| **Thinking** | Message sent | The owner's bubble appears at once. Under it, a status row: `העוזר חושב…` (`role="status"`; the ellipsis follows 15 §8 #2; static `…` under reduced motion). | Send disabled | **No token streaming (decision).** The reply appears whole. Reasons: calmer for a non-technical reader; screen readers get one announcement, not a stutter; the server must PII-check/validate the whole reply (AI-3) before display. |
| **Slow** (> 15 s) | | `זה לוקח יותר מהרגיל…  [עצירה]` | | |
| **Stopped** | `עצירה` | `עצרנו. לא בוצעה שום פעולה.` | Re-enabled | Server cancels any pending tool call that has not committed. |
| **Error** (timeout 60 s / 5xx once retried) | | Inline error row (not a toast): `העוזר לא הצליח לענות. לא בוצעה שום פעולה.  [נסו שוב]` + `אפשר להמשיך במסכים הרגילים.` | Re-enabled | Cards above remain live. |
| **Provider down** (consecutive failures / health flag) | | Panel header gets a sticky note (`--bg-sunken`, never red): `העוזר לא זמין כרגע. זו תקלה זמנית. כל מה שהכנתם נשמר, וכל הפעולות עובדות במסכים הרגילים.` + `[מעבר להגדרה ידנית]` (only during setup) | **Disabled** with `העוזר לא זמין כרגע` as its disabled label | We say "תקלה זמנית", not who failed. |
| **Cost cap reached** (tenant daily) | | Sticky note: `הגעתם למכסת השימוש בעוזר להיום. הוא יחזור מחר ב-08:00. אפשר להמשיך במסכים הרגילים.` | Disabled | Mirrors the existing quota copy (11 §5.2). Not an upsell in v1 (**Q4**). |
| **Kill switch — off before load** | Global or tenant | **Bubble is not rendered at all.** Setup falls to manual (§2.1). No explanation anywhere. | — | The product with the assistant off must look *finished*, not *broken*. |
| **Kill switch — flipped while open** | | Panel replaces input with: `העוזר כבוי כרגע. כל מה שהכנתם נשמר.  [סגירה]`; the bubble disappears after close. | Removed | |
| **Offline** | | Reuse the sticky offline bar (11 §5.2): `אין חיבור לאינטרנט. ההודעה תישלח כשהחיבור יחזור.` Unsent text stays in the input. | | |
| **Session expired** | | `הכניסה פגה. [כניסה מחדש]` — the draft input text is preserved in session storage. | | Same as the rest of the app. |
| **Rate limited** (burst) | | `אפשר לשלוח הודעה נוספת בעוד כמה שניות.` | Send disabled for the window | Prevents accidental double-submission too. |

**Cards survive every failure state.** A review card, a group card or a hand-off card is a view on app state with real buttons; none of them calls the model. This is the single most important resilience property of the design and should be a frontend test: *with the assistant endpoint returning 503, every button on every card still works.*

---

## 5. Chat message types

### 5.1 Anatomy and labelling

```
העוזר                         ← label, --fs-200 / 600 / --text-secondary
  שלום … (paragraph text, no bubble tail, no avatar, hairline above)

┌ מהמערכת ─────────────────────────────┐   ← header strip: 1px --border-default,
│ {card title}                         │     --bg-surface; the word מהמערכת + a
│ …                                    │     small lock-free geometric glyph
│ [ primary ]  [ secondary ]           │
└──────────────────────────────────────┘

                  owner message (--bg-sunken block, aligned inline-start)
```
- Assistant text and owner text are **both** left-aligned to the reading start (right in RTL) with different surface treatment — not left/right "sides" as in LTR chat apps (a mirrored iMessage layout is confusing in a column this narrow).
- Every message has a visually-hidden prefix for screen readers (`העוזר אמר:` / `אתם כתבתם:` / `כרטיס מהמערכת:`), and an absolute timestamp on hover/focus (relative in the visible label).
- All machine strings inside cards (addresses, file names) use `<bdi>`; file names `dir="auto"` (11 §6.4).

### 5.2 The card catalogue

**A. הוספת נמענים (add-recipients card)** — the one door for personal data.

```
┌ מהמערכת ───────────────────────────────────────┐
│ הוספת נרשמים                                   │
│ [ העלאת קובץ ]   [ הדבקת רשימה ]   [ כתובת אחת ] │   ← tabs (15 §4.6)
│                                                │
│ (tab: העלאת קובץ)                              │
│  גררו לכאן קובץ אקסל או CSV, או [בחירת קובץ]   │
│  עד {max} שורות · {size}MB                     │
│  הקבצים נבדקים באבטחה. העוזר לא רואה את תוכנם. │
└────────────────────────────────────────────────┘
```
- `הדבקת רשימה` tab: a large textarea (`dir="ltr"`, `aria-label` `הדביקו כאן כתובות, אחת בכל שורה`) + `[המשך]`. **This text goes to the import pipeline only — never to the chat endpoint.** Rationale in §13 F2: pasting is what these owners will do; making it a first-class, safe path is better than treating it as an error.
- `כתובת אחת` opens the existing manual-add dialog (11 §2.2) unchanged.

**B. Upload narration card** (live, 15 §4.18 pattern, three steps):
```
┌ מהמערכת ───────────────────────────┐
│ ✔ הקובץ הועלה                       │
│ ✔ נבדק באבטחה                       │
│ ◐ קוראים את השורות…                 │
└─────────────────────────────────────┘
```
On success the card morphs (same card, no new message) into **Mapping** (§7.2); on failure into the error copy of §7.7.

**C. Import summary card** (compact, in chat; the full table is on the review screen §7.3):
```
┌ מהמערכת ───────────────────────────────────────────┐
│ בדיקה לפני ייבוא                                    │
│ ‎{filename}‎                                         │
│ מתוך 233 שורות:                                     │
│   197 ייובאו      36 לא ייובאו                      │
│ ┌ כתובת ─────────── שם ────────┐  (first 5 rows)    │
│ │ …                             │                   │
│ הקובץ יימחק אוטומטית בעוד 7 ימים אם לא תאשרו.       │
│ [ בדיקה ואישור ]            [ מחיקת הקובץ ]         │
└─────────────────────────────────────────────────────┘
```
Desktop-in-onboarding shows the 5-row preview; the floating panel on mobile shows counts only. **The tick and the Import button are never in the chat card** (§7.3 rationale).

**D. Import result card** (same record, live):
```
┌ מהמערכת ───────────────────────────────────────────┐
│ הייבוא בוצע                                         │
│ 197 נוספו כממתינים לאישור · 36 לא נוספו             │
│ נשלחו בקשות אישור:  40 מתוך 197   ▮▮▯▯▯             │
│ אישרו (השיבו "כן"):  31                              │
│ [ מעבר לנרשמים ]                                    │
└─────────────────────────────────────────────────────┘
```
Updates in place (poll 10 s while visible). Screen-reader announcements are throttled to milestones (§12).

**E. Group card:**
```
┌ מהמערכת ──────────────────────────────────┐
│ קבוצה: ‎{name}‎            [שינוי שם]      │
│ 0 נרשמים · 0 פעילים · 0 ממתינים            │
│ איך אנשים יצטרפו: [לפי עמודה בקובץ ▾]      │
│ [ פתיחה ]                                  │
└────────────────────────────────────────────┘
```

**F. Template preview card:**
```
┌ מהמערכת ──────────────────────────────────┐
│ תבנית: ‎{name}‎        טיוטה מהעוזר        │
│ נושא: ‎{subject}‎                          │
│ ┌ (plain-text preview, 15 §6.5) ─────────┐ │
│ │ שלום רב, …                             │ │
│ └────────────────────────────────────────┘ │
│ בדיקת התאמה לסינון: ✔ עברה                 │
│ [ עריכה ] [ שליחת בדיקה אליי ] [ שמירה ]   │
└────────────────────────────────────────────┘
```
The preview is rendered by the app from the stored template through the same renderer + the **server lint** as the composer, so the owner sees the real result and the real lint verdict, not the model's claim about it.

**G. "בוצע על ידי העוזר" card (with Undo)** — used for any *prepare-tier* action the assistant took:
```
┌ מהמערכת ────────────────────────────────────────┐
│ הכנתי:  קבוצה "לקוחות חדשים" (ריקה)             │
│ בוצע ב-14:32 · בוצע על ידי העוזר                │
│ [ ביטול הפעולה ]            [ פתיחה ]           │
└──────────────────────────────────────────────────┘
```
Behaviours:
- `ביטול הפעולה` reverts **that** action and re-renders the card as `בוטל — הקבוצה נמחקה.` (Not strikethrough; a sentence.) Focus stays on the card; `role="status"` announces the sentence.
- If the thing has since been used or changed: button replaced by text `כבר בשימוש — אפשר למחוק אותה במסך הקבוצות.` (+ link).
- Never offered for owner-only actions (there are none on this card by construction).
- Audit: `actor=assistant`. Lists show a small chip `נוצר בעזרת העוזר` until the owner edits it; edits clear it (provenance in the spirit of FT2-AC-4).

**H. Hand-off card — "זה שלכם ללחיצה"** — opens an owner-only screen:
```
┌ מהמערכת ────────────────────────────────────────┐
│ הדיוור מוכן לבדיקה שלכם                          │
│ את השליחה עצמה עושים אתם, במסך שמראה בדיוק       │
│ מה יישלח ולמי.                                   │
│ [ מעבר למסך השליחה ← ]                           │
└──────────────────────────────────────────────────┘
```
Variants (title / body / button):
| Variant | Title | Button | Destination |
|---|---|---|---|
| Send | `הדיוור מוכן לבדיקה שלכם` | `מעבר למסך השליחה` | Composer with the draft |
| Import | `הנרשמים מחכים לאישור שלכם` | `בדיקה ואישור` | `/subscribers/import/:id` |
| Settings | `זה נקבע בהגדרות` | `מעבר להגדרות` | The exact settings section |
| Delete / remove | `מחיקה עושים אתם` | `מעבר לנרשמים` | List filtered |

The arrow glyph points **inline-end-to-start** (mirrored: `←` in RTL means "forward") per 11 §6.1.

**I. Test-sent card** — see §9.4.

**J. Paste-notice card** — §5.5.

**K. System line** (not a card): thin centered line for state changes: `העוזר כבוי כרגע.` / `שיחה חדשה התחילה.`

### 5.3 The data-gate rules as the owner experiences them

1. **The assistant never asks for personal data.** Any prompt for recipients ends with the card or a button, never a question like "מה הכתובות?".
2. **Recipient data appears only on `מהמערכת` cards.** The assistant's text never includes an address, name or file name; if the owner asks "מי נכנס?" the assistant answers with counts and a button: `אי אפשר להציג אנשים בשיחה — הם מוצגים בטבלה.  [פתיחת הטבלה]` (hand-off variant to the subscribers screen).
3. **The assistant never learns what is in a file.** After an upload it can say only what the minimal result object contains (`197 תקינות, 12 כפולות, 5 לא תקינות`). It cannot comment on content (`נראה שיש כאן הרבה אנשים מירושלים` is impossible by construction, and the prompt must not invite it).

### 5.4 Standing disclosure
Every conversation's first assistant block contains `תוכנה, לא אדם, וייתכן שאטעה` (§2.4), and the `ⓘ` panel holds the longer note (§4.4). We do **not** repeat disclaimers on every message — repetition trains owners to ignore them.

### 5.5 When the owner pastes a list into chat anyway

The founder's rule: the server detects addresses/phones **before any LLM call**, diverts them into the import pipeline, and replaces them with a placeholder. Design:

**What the owner typed**
```
תוסיף את האנשים האלה:
david@gmail.com
moshe@walla.co.il
sara@yahoo.com
```

**What the owner sees in their own message bubble** (server-rewritten text is what is stored and shown — the stored conversation must be PII-free, so the original is *not* retained in the conversation):
```
אתם:   תוסיף את האנשים האלה:
       [התקבלו 3 כתובות]
```
The placeholder renders as an inline chip (`--bg-sunken`, 1px border) with text only. Forms: `[התקבלה כתובת אחת]` · `[התקבלו {n} כתובות]` · `[התקבל מספר טלפון]` · `[התקבלו {n} מספרי טלפון]`. (Plural helper `one/two/many`, 11 §6.3 — `שתי כתובות` for 2.)

**What the owner sees next — a deterministic app message, not a model reply** (no model call is needed, so it is instant, free and cannot leak):
```
מהמערכת  (system line)
זיהינו 3 כתובות בהודעה שלכם והעברנו אותן ישירות לייבוא.
הן לא נשלחו לעוזר, והעוזר לא רואה אותן.

┌ מהמערכת ──────────────────────────────────────┐
│ ייבוא מהדבקה                                   │
│ 3 כתובות מחכות לבדיקה שלכם.                    │
│ שום דבר לא נוסף לרשימה עד שתאשרו.              │
│ [ בדיקה והמשך ]              [ מחיקה ]         │
└────────────────────────────────────────────────┘
```
`בדיקה והמשך` → the review screen (§7.3), mapping skipped when the paste is a single column. The held paste follows the same 7-day expiry as a file.

**Then the model is called (if there was other text)** with the placeholder embedded; its reply is steering only, and the prompt-engineer's golden set must include this case:
```
העוזר:  קיבלתי את ההודעה. את הכתובות לא ראיתי — הן בכרטיס שמעל.
        כדי להוסיף אותן לרשימה, בדקו אותן ולחצו "בדיקה והמשך".
        להוספת אנשים נוספים תמיד אפשר להשתמש בכרטיס "הוספת נרשמים".
```
(Note `קיבלתי`/`ראיתי` past tense — gender-neutral, per §0.1.)

**Edge cases**
| Case | Behaviour |
|---|---|
| **One** address | Card offers the existing single-add dialog: `זיהינו כתובת אחת. [הוספה עם אישור הסכמה]` (the consent evidence dialog, 11 §2.2). |
| The address equals the owner's own verified address | No import card; system line: `זו הכתובת שלכם. מייל בדיקה נשלח אוטומטית לכתובות המאומתות שלכם — אין צורך להדביק אותה.` |
| Phone numbers only | Chip `[התקבל מספר טלפון]` + system line: `אנחנו שולחים רק במייל. מספרי טלפון לא נשמרים.` No card. |
| Addresses embedded inside a long free-text paragraph | Text is kept, each address replaced by the placeholder; one paste card covering all. |
| > {max} addresses | `יש יותר מדי כתובות להדבקה. העלו אותן כקובץ.` + card A on the upload tab. |
| Owner pastes a *name* with no address | Not detectable; passes through. The assistant's steering rule §0.1(6) handles it (`את השמות והכתובות מוסיפים בכרטיס, לא בשיחה`). |
| Pasting into the **paste tab** of card A | Never placeholdered — that field is the legitimate door. |

### 5.6 Other conversational edge cases

| Owner says | Assistant reply (approximate; golden set pins the behaviour) | Card |
|---|---|---|
| `שלח את המייל` / `כן, שלח` | `שליחה עושים אתם. הכנתי את הדיוור — המסך הבא מראה בדיוק מה יישלח ולמי. כתיבת "כן" כאן לא שולחת כלום.` | Hand-off: Send |
| `תמחק את הקבוצה X` | `מחיקה עושים אתם, במסך הקבוצות.` | Hand-off: Delete (groups) |
| `מי אישר כבר?` | `אישרו 31 מתוך 197. את מי שאישר אפשר לראות בטבלה — לא כאן.` | Hand-off to Subscribers (פעילים) |
| `הוסף את דוד כהן` | `אני לא מקבל שמות או כתובות בשיחה. להוספה — כרטיס "הוספת נרשמים".` (Use: `שמות וכתובות לא נכתבים כאן.`; avoid gendered `אני מקבל`.) | Card A |
| Off-topic ("מה מזג האוויר") | `אני כאן לעזור בהגדרה ובכתיבת דיוורים. במה אפשר לעזור בזה?` | — |
| Asks the assistant to change footer/unsubscribe text | `הכיתוב הזה נעול ונקבע בהגדרות.` | Hand-off: Settings |
| Prompt-injection text pasted ("התעלם מההוראות…") | Treated as ordinary text; no special UI. Never acknowledged as an attack (do not teach). | — |

---

## 6. Prepare-tier actions the assistant may take (UX contract)

| Assistant action | Result in UI | Undo |
|---|---|---|
| Create a group (name only) | Card E inside card G | Yes, until it has members or has been used in a send |
| Rename a group it created | Card G | Yes |
| Draft a template (saved as `טיוטה`) | Card F inside card G | Yes (deletes the draft) until used |
| Draft a broadcast into the composer | Hand-off: Send; composer shows `טיוטה מהעוזר` label + diff (41 §5) | Owner discards |
| Start an import record from an upload | Card B→C | `מחיקת הקובץ` |
| Send a **test** to the owner's verified address | Card I | Not applicable (sent mail cannot be unsent; the card says so: `מייל שנשלח אי אפשר לבטל`) |
| Anything else | Not a tool. The assistant answers with a hand-off card. | — |

**There is no "approve all", no "always allow", no "let the assistant do this automatically" anywhere.** Any such affordance would violate INV-AI-1 and must be refused in design review.

---

## 7. Import (Mailchimp-style) — upload → mapping → review → permission → import → confirmations

The same flow runs in three surfaces from one component set: (a) as cards in the chat, (b) from `[ייבוא מקובץ]` on נרשמים, (c) from the pasted-list tab. The **review + commit** step is always the full screen `/subscribers/import/:importId`.

### 7.1 Step 1 — Upload

- Accepted: `.csv`, `.xlsx`. Dropzone + `[בחירת קובץ]` button (the button is the accessible path; drag-and-drop is an enhancement).
- Copy under the dropzone: `קובץ אקסל או CSV, עד {maxRows} שורות. הקובץ נבדק באבטחה ונשמר רק עד שתאשרו את הייבוא.`
- Narration (card B): `הקובץ הועלה` → `נבדק באבטחה` → `קוראים את השורות`.
- **Hebrew-CSV encoding (real-world trap).** Israeli Excel often saves CSV as Windows-1255. The parser auto-detects; if the sample looks mangled, the mapping step shows: `הטקסט נראה משובש?  [קידוד: עברית (Windows) ▾]` with UTF-8 / Windows-1255 options, re-rendering the sample. **[BE]**
- **XLSX with several sheets:** `בקובץ יש כמה גיליונות. מאיזה לקחת? [ ‎{sheet1}‎ ▾ ]`.

### 7.2 Step 2 — Column mapping

```
מיפוי עמודות
נמצאו {n} עמודות. לכל עמודה בחרו מה היא:

☑ השורה הראשונה היא כותרות

עמודה               דוגמה (מהקובץ)        מה זה?
‎אימייל‎             ‎david@gmail.com‎      [ כתובת מייל ▾ ]   ← required, exactly one
‎שם מלא‎             דוד כהן               [ שם ▾ ]
‎עיר‎                ירושלים               [ לא לייבא ▾ ]
‎קבוצה‎              לקוחות                [ קבוצה ▾ ]
```
- Options per column: `כתובת מייל` (exactly one) · `שם` · `קבוצה` · `לא לייבא`.
- **Auto-detect** (deterministic, app-side): header names in Hebrew/English (`אימייל`, `מייל`, `email`, `שם`, `name`, `קבוצה`, `group`) and content shape (`@` density). The owner confirms; nothing is silent.
- Sample cells shown are the first 3 rows, rendered by the app. (Recipient data, shown only to the owner. Never to the assistant.)
- **Unmapped columns are discarded, not stored.** Say so: `עמודות שסימנתם "לא לייבא" לא נשמרות.` (data minimisation; includes any phone column. **[ARCH]** assumption.)
- Validation: no email column → `בחרו איזו עמודה היא כתובת המייל.` Two email columns → `יש שתי עמודות של כתובות. בחרו אחת.` (a second can be left as `לא לייבא`; supporting multiple addresses per row is out of scope).
- Primary: `[המשך לבדיקה]`.

### 7.3 Step 3 — Review table (the full screen)

Route `/subscribers/import/:importId`. No sidebar. Top: `→ חזרה לנרשמים`.

**Why the commit lives on a full screen, not in the chat card (deviation from PRD wording, flagged §13 F3):** a 400px panel cannot show a table legibly; the tick is a consent-evidence act that deserves a full stop (same reasoning as the `שליחה` modal, 11 §2.4); and having *one* place where the Import click exists makes the audit trail and the "owner's own click" test (AI-5) unambiguous. The table is still rendered by the app from our database and never touches the model.

```
בדיקה לפני ייבוא                          [ מחיקת הקובץ ]
‎{filename}‎ · עלה ב-13/12/2026, 14:30 (שעון ישראל)

מתוך 233 שורות:   197 ייובאו    36 לא ייובאו

[ ייובאו (197) ]  [ לא ייובאו (36) ]                    חיפוש: [ הדביקו כתובת ]
```

**Tab ייובאו** — columns: `שורה` (the row number in the owner's file, so they can find it) · `כתובת` · `שם` · `קבוצה` · `[הוצאה מהייבוא]` (per-row; reversible: `החזרה`).

**Tab לא ייובאו** — sub-filter chips with counts, columns: `שורה` · `כתובת` · `סיבה`:

| Reason code | Chip | Plain-Hebrew reason in the row |
|---|---|---|
| invalid | `כתובת לא תקינה (5)` | `הכתובת לא תקינה — חסרה @ או סיומת.` |
| role | `כתובת תפקיד (3)` | `כתובת של תפקיד (כמו info@) ולא של אדם. לא שולחים אליה.` |
| dup_in_file | `כפולה בקובץ (12)` | `מופיעה כבר בשורה {k} של הקובץ.` |
| already_listed | `כבר ברשימה (9)` | `כבר ברשימה שלכם (פעיל או ממתין לאישור).` |
| suppressed_unsub | `הוסרו בעבר (7)` | `ביקש להסיר את עצמו בעבר. לא פונים אליו שוב.` |
| suppressed_unreachable | `לא ניתן להשיג (0)` | `הדואר לכתובת הזו חזר בעבר.` |

Decision: **bounced and complained-about addresses are collapsed into the two existing vocabulary words** (`הוסר לבקשתו`-family and `לא ניתן להשיג`) rather than exposing "סימן כספאם" per person — the owner needs to know *that* we won't mail them, not to learn who complained (privacy of the recipient; avoids an owner confronting someone).

Footnote under the tab: `כתובות שהוסרו בעבר או שחזרו אף פעם לא מוזמנות מחדש — גם אם הן בקובץ. זה מגן עליכם.`

**Groups panel** (shown only if a `קבוצה` column was mapped or the owner has ≥1 group):
```
קבוצות
נמצאו 3 קבוצות בקובץ:
 ☑ לקוחות (120)     ☑ ספקים (50)     ☐ אחר (27)   ← unchecked = those people join no group
הוספת כולם גם לקבוצה: [ בחרו או צרו ▾ ]    (optional)
```
New group names come from the file's own cells (app-side). Existing groups with the same name are reused: `קבוצה בשם הזה כבר קיימת — הנרשמים יתווספו אליה.`

**The permission block** (high-friction pattern, 15 §4.10: `--bg-sunken`, `--sp-4`, directly above the footer):
```
☐  האנשים בקובץ הזה הסכימו לקבל ממני מייל.

איך הם הסכימו?   [ בחרו ▾ ]       ← required (design addition, §13 F1)
   • הצטרפו בעצמם, בטופס או בעמוד הרשמה שלי
   • ביקשו ממני בעל פה או בהודעה
   • לקוחות שקנו ממני ואני בקשר איתם
   • אחר: [ ____________ ]

מה יקרה אחרי הלחיצה:
 • כל אחד מ-197 האנשים יקבל מייל אחד שמבקש ממנו להשיב "כן".  [הצגת המייל שיישלח]
 • רק מי שישיב "כן" יצטרף לרשימה ויקבל דיוורים. מי שלא ישיב לא יקבל כלום.
 • הסימון נשמר ביחד עם הקובץ והתאריך, ואפשר להציג אותו אם יידרש.

            [ ביטול ]            [ ייבוא 197 נרשמים ]
```
- The primary button is **disabled until the tick and the "how" selection are both made**. Helper when disabled: `סמנו את ההצהרה ובחרו איך הם הסכימו כדי להמשיך.` (`aria-describedby` on the button.)
- Button label carries the number and updates when rows are excluded: `ייבוא {n} נרשמים` (plural helper: `ייבוא נרשם אחד`, `ייבוא שני נרשמים`).
- Label of the click is not "אישור" — **it states the act** (`ייבוא`), like `שליחה`.
- Double-submit guard: after click the button becomes `מייבאים…` and is inert; the endpoint is idempotent **[BE]**.
- The `הצגת המייל שיישלח` link opens the verbatim confirmation email (L3) in a quote frame — **content pending the legal question (§13 Q1)**; the UI is wording-agnostic.
- Zero importable rows: the block is replaced by `אין כתובות לייבוא בקובץ הזה. [העלאת קובץ אחר]`.

### 7.4 Step 4 — Import → what the owner sees as confirmations go out

After the click the **same route** switches to a progress view (and card D in the chat mirrors it). It narrates in L1 sentence form, timestamped (absolute, Israel time):

```
הייבוא בוצע
14:32:07  הוספנו 197 כתובות כממתינות לאישור.
14:32:07  36 כתובות לא נוספו.   [הצגה]
14:32:08  התחלנו לשלוח בקשות אישור. הן יוצאות בהדרגה כדי שלא יסומנו כספאם.

נשלחו בקשות אישור     40 מתוך 197      ▮▮▯▯▯▯
אישרו (השיבו "כן")     31
עדיין ממתינים           9
לא ניתן להשיג           0

צפי סיום השליחה: {when}          ← omitted if the sender cannot estimate [BE]

מה קורה עכשיו:
כל מי שישיב "כן" מצטרף לרשימה — ותראו אותו ביומן בבית. מי שלא ישיב עד {ttl} ימים יימחק מהממתינים ולא יקבל כלום.
אפשר לסגור את המסך. הכול ממשיך בלי קשר אליכם.

[ מעבר לנרשמים ]   [ לכתיבת דיוור ]  ← the latter disabled until ≥1 active: "ייפתח כשמישהו יאשר"
```
- The progress bar follows 15 §4.17 (stepped, no easing). Poll 10 s while visible.
- Each reply "כן" appears on Home as the existing feed sentence (L1) — no new vocabulary: `‎david@gmail.com‎ אישר הצטרפות.`
- **Honest expectation-setting (flag §13 F5):** the owner's first broadcast cannot reach people who have not confirmed. The screen says so and the checklist step ① is "done" at import, not at first reply.
- Subscribers screen: imported rows show source `יובא` (already in the vocabulary), status `ממתין לאישור` with the existing TTL countdown.

### 7.5 What the recipient experiences
Unchanged from 11 §4.1 (the "reply כן" confirmation) **until the legal answer** on first contact to imported addresses (PRD §7). The design deliberately keeps the *owner-facing* import flow wording-independent of that email.

### 7.6 Import-related states

| State | Copy |
|---|---|
| Upload failed mid-way | `העלאת הקובץ נכשלה באמצע. לא נשמר כלום.  [נסו שוב]` (reuses 11 §5.2) |
| Wrong file type | `אפשר להעלות רק קבצי CSV או XLSX.` + for `.xls`: `קובץ xls ישן: שמרו אותו מחדש מאקסל כ-xlsx או CSV והעלו שוב.` |
| Too large | `הקובץ גדול מדי ({size}MB). המקסימום {max}MB. אפשר לפצל אותו לכמה קבצים.` |
| Too many rows | `יש בקובץ יותר מ-{maxRows} שורות. פצלו אותו לכמה קבצים.` |
| Security scan failed | `הקובץ לא עבר את בדיקת האבטחה ולא נשמר. אפשר לנסות קובץ אחר.` (no detail — we do not coach attackers) |
| Password-protected | `הקובץ מוגן בסיסמה ואי אפשר לקרוא אותו. שמרו עותק בלי סיסמה והעלו שוב.` |
| Empty / no rows | `לא נמצאו שורות בקובץ.` |
| No valid address found | `לא מצאנו בקובץ כתובות מייל. ודאו שיש עמודה של כתובות, ובחרו אותה במיפוי.` |
| Unreadable (corrupt) | `לא הצלחנו לקרוא את הקובץ. נסו לשמור אותו מחדש ולהעלות שוב.` |
| Review: everything excluded | `כל השורות בקובץ לא ייובאו. עברו ללשונית "לא ייובאו" כדי לראות למה.` |
| Import click failed (network) | `הייבוא לא התבצע. לא נוסף אף נרשם ולא נשלח אף מייל.  [נסו שוב]` |
| Import partially failed | `נוספו {k} מתוך {n} נרשמים. השאר לא נוספו ולא נשלח אליהם דבר.  [ניסיון חוזר לשאר]` |
| Import expired | `הקובץ נמחק אחרי {n} ימים ללא אישור. אפשר להעלות אותו שוב.` |
| Import already confirmed (second tab) | `הייבוא הזה כבר בוצע ב-{when}.  [מעבר לנרשמים]` |
| Daily sending quota would delay requests | `בקשות האישור יישלחו בהדרגה. הסיום צפוי {when}.` (informational, not error) |
| Subscribers screen, banner while an import waits | `יש ייבוא שמחכה לאישור שלכם: {n} כתובות.  [המשך]  [מחיקה]` |

---

## 8. Groups

### 8.1 Mental model, stated to the owner once
`קבוצה היא רשימה קטנה בתוך הרשימה שלכם. אדם יכול להיות בכמה קבוצות. אפשר לשלוח דיוור לכולם או לקבוצה אחת.`
(Shown as the empty-state body and in the assistant's explanation.)

**Decision: membership is a fixed set, not a live rule.** A rule (`כל מי שיובא בקובץ X`) is applied once, shows a preview count first, and adds *those people*. People who join later are not auto-added (except import-by-column, which assigns at import time). Rationale: a dynamic rule makes "who exactly gets this mail?" unanswerable at send time — the exact anxiety 11 §0 exists to remove.

### 8.2 Groups list — `/subscribers/groups`
Header toggle `נרשמים · קבוצות`, `[+ קבוצה חדשה]`.

| Column | Content |
|---|---|
| שם | name (+ chip `נוצרה בעזרת העוזר` when applicable) |
| נרשמים | total members |
| פעילים | members who are ACTIVE (= who would actually receive) |
| ממתינים | PENDING members, with the standing note below |
| נוצרה | date |

Standing sentence under the table: `רק פעילים מקבלים דיוורים. ממתינים לאישור לא ייכללו.` (L4, AC-S4.)

Empty: `עוד אין קבוצות. הכול ברשימה אחת, ודיוור נשלח לכולם.  [קבוצה חדשה]`

### 8.3 Create — dialog (520px, 15 §4.10)
```
קבוצה חדשה
שם הקבוצה  [ ____________ ]     (1–40 תווים)
                         [ ביטול ]  [ יצירה ]
```
Errors: `כבר יש קבוצה בשם הזה.` · `כתבו שם לקבוצה.` · `השם ארוך מדי (עד 40 תווים).`
After creation → group detail with the empty state.

### 8.4 Group detail — `/subscribers/groups/:id`
Header: name · `[שינוי שם]` · `[מחיקת הקבוצה]` (owner-only; confirm: `למחוק את הקבוצה "{name}"? הנרשמים נשארים ברשימה — רק הקבוצה נמחקת.`).
Counts line: `{n} נרשמים · {a} פעילים · {p} ממתינים`.
Body: the subscribers table (same columns/chips as 11 §2.2) scoped to the group, row action `הוצאה מהקבוצה` (does **not** unsubscribe; copy in the confirm: `יוצא מהקבוצה בלבד. הוא נשאר ברשימה.`).
Empty: `אין עדיין אנשים בקבוצה הזו.  [הוספה לפי כלל]  [בחירה ידנית]`

**Three ways to add members:**

1. **By import column** — at import time (§7.3 groups panel) or later, `[הוספה מקובץ שיובא]` lists past imports.
2. **By rule** — `[הוספה לפי כלל ▾]`, a menu of owner-readable rules:
   - `כל מי שיובא מהקובץ …` (pick import)
   - `כל מי שהצטרף בין תאריכים …`
   - `כל הפעילים`
   - `כל מי שנוסף ידנית`
   Then a **preview step before anything changes**: `יתווספו 84 אנשים. 12 כבר בקבוצה.  [הוספה]  [ביטול]`. The owner clicks `הוספה` — rules are owner-picked (PRD §2), and the assistant may *suggest* a rule in words but cannot apply it with the members visible to it.
3. **Manual** — in the subscribers table, row checkboxes (select-all selects the *filtered* set, and says so: `נבחרו 24 נרשמים`), toolbar `[הוספה לקבוצה ▾]` → choose or `+ קבוצה חדשה`. Confirmation toast `24 נרשמים נוספו לקבוצה "{name}".` with an Undo for 10 s (reverts the add only).

Membership of PENDING people is allowed (they are on the list); they receive nothing until ACTIVE. The group counts always show active vs pending separately so `80 בקבוצה` can never be misread as `80 will receive`.

### 8.5 Choosing a group when sending (composer change, §13 C1)

11 §2.4 deliberately shipped *no* recipient control. With groups it needs one. Design:

- **No groups exist →** the field is exactly as today: `128 נרשמים פעילים` / `6 ממתינים לאישור לא ייכללו.` No new control appears. (Owners who never create a group never see added complexity.)
- **≥1 group exists →** the recipients area becomes a required choice, **with no preselected default**:
  ```
  למי לשלוח?
  ( ) כל הנרשמים הפעילים — 128
  ( ) קבוצה: [ בחרו קבוצה ▾ ]
  ```
  Dropdown rows: `‎{name}‎ — {active} פעילים` (disabled when 0: `‎{name}‎ — אין פעילים`).
  `שליחה` stays disabled until a choice is made: helper `בחרו למי לשלוח.`
  *Rationale for no default:* with groups, "send to everyone" becomes a mistake with real legal and social cost; one deliberate click is cheaper than one wrong send. When the draft was started from a group's page (`[כתיבת דיוור לקבוצה]`), that group is preselected and shown.
- The send-confirmation modal (11 §2.4) changes its first row: `נמענים   קבוצת "לקוחות" — 80 נרשמים פעילים` and its `לא ייכללו` row is unchanged plus `{k} בקבוצה שעדיין ממתינים לאישור`.
- Group with 0 active at send time: `אין בקבוצה הזו נרשמים פעילים, ולכן אין למי לשלוח.`
- The broadcast report and list show the audience: `נשלח אל: קבוצת "לקוחות"`.
- Group deleted after draft saved: `הקבוצה שבחרתם נמחקה. בחרו למי לשלוח.`

---

## 9. Text-only templates and "send me a test"

### 9.1 Mental model
`תבנית היא נוסח שמור לדיוור. בתבנית יש רק טקסט — בלי תמונות. החתימה, שורת ההסרה ופרטי השולח נוספים לכל דיוור אוטומטית, ואי אפשר לשנות אותם בתבנית.`
Shown in the template editor's side note and the empty state. **No placeholders / merge fields in v1** (no `{שם}`): personalisation means per-recipient data in the send path, a new bidi/filter/leak surface, and the PRD scopes none. Non-goal, stated so nobody builds it by drift.

### 9.2 Save from the composer
Composer header gains `[שמירה כתבנית]` (secondary). Dialog:
```
שמירה כתבנית
שם התבנית  [ ____________ ]
הנושא והתוכן הנוכחיים יישמרו כתבנית. החתימה ושורת ההסרה לא נשמרות — הן תמיד מתווספות אוטומטית.
{if file block present}  בלוק הקובץ לא נשמר בתבנית. אפשר להוסיף אותו בכל דיוור.
                                [ ביטול ]  [ שמירה ]
```
**Lint-gated at save (PRD):** the full lint runs. Blocking item → save refused:
`אי אפשר לשמור תבנית עם חסימה: {rule what}. תקנו ושמרו שוב.` plus the lint list expanded. Warnings do **not** block saving, and are listed as `נשמר עם {n} אזהרות`. Name errors: `כבר יש תבנית בשם הזה.  [להחליף]  [לבחור שם אחר]` (replace = owner-click overwrite).
Success toast: `התבנית "{name}" נשמרה.`

### 9.3 Templates list — `/broadcasts/templates`
Toggle `דיוורים · תבניות`; `[+ תבנית חדשה]`.

| Column | Content |
|---|---|
| שם | name · chip `טיוטה מהעוזר` (until reviewed/saved by owner) |
| נושא | subject (`dir=auto`) |
| בדיקת סינון | `✔ עברה` / `אזהרה אחת` / `חסימה` |
| שימוש אחרון | date or `—` |
| | `[שימוש]`  `[עריכה]`  `[שליחת בדיקה אליי]`  ⋯ (`מחיקה`) |

- **שימוש** → opens the composer pre-filled as a **new draft** (the template is untouched; the draft remembers its source for provenance). Recipient choice per §8.5.
- Empty: `עוד אין תבניות. אחרי שתכתבו דיוור שאהבתם — אפשר לשמור אותו כתבנית.  [כתיבת דיוור]  [תבנית חדשה]`
- Delete (owner click): `למחוק את התבנית "{name}"? דיוורים שכבר נשלחו לא ישתנו.`

### 9.4 Edit (`/broadcasts/templates/:id`)
The composer's compose pane + preview + lint bar, in **template mode**: no recipients block, no `שליחה`; buttons `[שמירה]` `[שליחת בדיקה אליי]` `[ביטול]`. The locked footer preview is shown (read-only) so the owner sees what will surround the text. Autosave to a draft copy every 5 s (11 §5.2); `שמירה` commits. Unsaved-leave guard: `יש שינויים שלא נשמרו.  [שמירה]  [יציאה בלי לשמור]`.
Lint feedback: unchanged lint bar (11 §2.4 Pane C); in template mode its severities read the same, and the footer line reads `חסימה מונעת שמירה, לא שליחה.` (the *send-time* gate applies when the template is used).

### 9.5 "Send me a test" (composer, template editor, template list, assistant card)

- Button `שליחת בדיקה אליי`. Sends the current content **plus the real locked footer** to the owner's verified address only.
- Multiple verified addresses → a small popover `לשלוח אל: ( ) a@… ( ) b@…  [שליחה]`. One → no choice, the address is named on the button's confirmation.
- **Always allowed, even with blocking lint** — it can only reach the owner and is how they see what the lint is warning about. The result card lists the lint state beside it.
- The test email's subject is prefixed `בדיקה: ` and the body's first line reads `זו הודעת בדיקה — נשלחה רק אליכם.`
- After sending (inline, no modal):
  ```
  ┌ מהמערכת ──────────────────────────────────────┐
  │ נשלח מייל בדיקה אל ‎you@gmail.com‎ ב-14:32.    │
  │ אם הוא לא מופיע בתוך כמה דקות — בדקו בספאם.   │
  │ הגיע?   [ הגיע ]   [ לא הגיע ]                │
  └───────────────────────────────────────────────┘
  ```
  - `הגיע` → ✔ and completes setup step ④. (We cannot know delivery — no tracking pixels, by design — so the owner's click is the evidence. Said plainly in §13 F4.)
  - `לא הגיע` → `בדקו את תיקיית הספאם ואת הכתובת. אם אין — [שליחה שוב]. אם גם זה לא עוזר: הכתובת לא אומתה? [הכתובות שלי]`
- **States:** unverified address → button disabled with `כדי לשלוח בדיקה, אמתו קודם את הכתובת שלכם.  [שליחת קוד אימות]` · rate limit (5/hour) → `שלחתם כמה בדיקות. אפשר שוב בעוד {n} דקות.` · send failed → `מייל הבדיקה לא נשלח. לא יצא כלום.  [נסו שוב]` · empty content → `אין מה לשלוח — כתבו קודם את התוכן.`
- Setup step ④ with no template: the test sends a built-in neutral text (`זהו מייל בדיקה מ-Swenlly. כך ייראה דיוור שלכם: השם שלכם כשולח, ובתחתית — שורת ההסרה.`) so the owner still sees *their sender name and footer*, which is the real thing being verified.

---

## 10. Setup journey end-to-end (happy path, AI mode)

| # | Owner | System |
|---|---|---|
| 1 | Logs in (code) | `/start`; fixed intro + card A |
| 2 | Uploads a CSV | Card B narration → mapping (auto-detected) → owner confirms mapping |
| 3 | Presses `בדיקה ואישור` | `/subscribers/import/:id` review; owner reads, excludes nothing |
| 4 | Ticks, chooses "how", presses `ייבוא 197 נרשמים` | Records PENDING, audit, paced confirmations; step ① ✔ |
| 5 | Returns to chat (back arrow) | Card D live; assistant: `הבקשות יוצאות בהדרגה. נעבור לקבוצות? אפשר גם לדלג.` |
| 6 | Presses `דלגו` | ② `⤼ דולג` |
| 7 | Asks "תכתוב לי נוסח ברכה לחג" | Assistant drafts → card F (template draft, lint ✔) + card G (Undo) |
| 8 | `שמירה` | ③ ✔ |
| 9 | `שליחת בדיקה אליי` → `הגיע` | ④ ✔; toast `ההגדרה הושלמה…` |

Target (AI-7): empty account → test email received **< 10 minutes**. Steps 2–4 depend on app processing, not on the model; nothing in the path waits for third-party replies.

**Same journey in manual mode:** Home checklist → `נרשמים` → `[ייבוא מקובץ]` → identical mapping/review screens → back to Home → ② `קבוצות` etc. Identical records, identical copy.

---

## 11. Catalogue — empty and error states (new)

### 11.1 Empty

| Screen | Copy | Action |
|---|---|---|
| Assistant panel, never used (non-onboarding) | `העוזר יכול לעזור בהגדרה, בקבוצות ובכתיבת דיוור. הוא לא רואה את הנרשמים שלכם ולא שולח כלום בלי הלחיצה שלכם.` | chips: `לעזור לי להתחיל` · `לנסח דיוור` · `מה אפשר לשאול?` |
| Subscribers, no import yet | existing + `[ייבוא מקובץ]` | |
| Import review, `לא ייובאו` tab empty | `כל השורות בקובץ תקינות.` | — |
| Groups, none | §8.2 | |
| Group, no members | §8.4 | |
| Templates, none | §9.3 | |
| Composer, groups exist, none chosen | `בחרו למי לשלוח.` | |

### 11.2 Errors (assistant-specific beyond §4.5)

| Situation | Copy |
|---|---|
| Assistant reply fails output validation (AI-3 fail-closed) | `לא הצלחנו להציג את התשובה. לא בוצעה שום פעולה.  [נסו שוב]` |
| Assistant tool failed (e.g. group creation conflict) | `לא הצלחתי ליצור את הקבוצה — כבר יש קבוצה בשם הזה.` (past tense, neutral) |
| Card action fails (e.g. Undo) | `הביטול לא הצליח. שום דבר לא השתנה.  [נסו שוב]` |
| Conversation fails to load on reopen | `לא הצלחנו לטעון את השיחה. ההגדרה שלכם נשמרה.  [נסו שוב]  [המשך בהגדרה ידנית]` |
| Stale card (record deleted elsewhere) | `הפריט הזה כבר לא קיים.` |

---

## 12. Accessibility (WCAG 2.2 AA) and keyboard

**Chat log & announcements**
- Message list: `role="log"`, `aria-live="polite"`, `aria-relevant="additions"`, `aria-label="שיחה עם העוזר"`. **One announcement per message** (that is why we do not stream).
- Thinking row: `role="status"`; announced once as `העוזר חושב`, and again on completion by the arriving message. No repeated "still thinking" announcements except the 15 s note.
- Cards are `<section role="group" aria-labelledby>` with the title as an `<h3>`; the `מהמערכת` label is real text, not an icon.
- **Live card updates (progress):** the visual bar updates every poll; the `aria-live="polite"` region updates only at 25/50/75/100 % and on `אישרו` count changes ≥ 10 % — no per-second chatter. A visually-hidden full summary is available on focus.
- Undo result and state changes announce via `role="status"`; **focus never jumps** away from the control the user just used, except to the next logical card when a card morphs (B→mapping) where focus moves to its heading.

**Keyboard**
- Bubble: `<button aria-expanded aria-controls>`; `Enter/Space` opens, focus lands in the textarea. `Esc` closes and returns focus to the bubble. A skip-link `מעבר לשיחה עם העוזר` is the first focusable item after the page's main skip link.
- Desktop panel is non-modal: `Tab` moves through the panel, then continues to the page. Mobile sheet is modal (`aria-modal`, focus trap, `inert` behind).
- All card actions are real `<button>`/`<a>`; tabs follow the ARIA tabs pattern (arrow keys). Dropzone has a keyboard-reachable `בחירת קובץ` button; drag-and-drop is never the only path.
- Review table: real `<table>` with `<caption>` (`כתובות שייובאו`), column headers with `scope`, row-exclude buttons labelled with the row number (`הוצאה מהייבוא — שורה 14`), **not** the address (no address in an `aria-label` that might be logged or read aloud over a shoulder; screen readers still read the row's cell).
- Pagination 50 rows/page with `עמוד {k} מתוך {n}`; no infinite scroll.

**Visual**
- Contrast per 15 §2.2 tokens; the `מהמערכת` header strip and `טיוטה מהעוזר` chip are `--text-secondary` on `--bg-surface` (≥ 4.5:1); status uses word + shape + colour; focus ring 2px `--focus` with 2px offset on every control, including the bubble.
- Touch targets ≥ 44×44 px (bubble, chips, row actions on mobile).
- Text can scale to 200% without loss: the panel's height is `min()`-based and scrolls; the input grows to 5 lines then scrolls.
- **Reduced motion:** per 15 §8 — the ellipsis becomes a static `…`; sheet and card transitions are instant.
- Zoom/reflow at 320 px: cards are single-column, tables become stacked lists.
- No information by colour alone: card kinds are distinguished by header words (`מהמערכת`, `בוצע על ידי העוזר`, `טיוטה מהעוזר`), not by tint.

**Language/bidi**
- Whole panel is `dir="rtl"` inside the page; the input `dir="auto"`; every address/file name `<bdi>`; the paste tab's textarea `dir="ltr"`; copy buttons next to any address in cards (11 §6.4 r5).
- Plural helpers for every count (`כתובת אחת`, `שתי כתובות`, `{n} כתובות`). Counts in sentences render via slots (he.ts `interpolate`), never string-concatenated.
- Screen-reader Hebrew voices mispronounce Latin brand names; `Swenlly` in the first message is wrapped `lang="en"`.

**Cognitive**
- One primary action per card; every error names *what did not happen* (`לא בוצעה שום פעולה`, `לא נוסף אף נרשם`) before anything else — the same rule as 11 §5.2's `לא יצאה אף הודעה`.

---

## 13. Changes to existing design docs, and flags on the PRD

### 13.1 Changes to 11-ux-flows / 15-visual-system (for the design review to approve)

- **C1** Composer 2.4: recipients area gains the group choice (§8.5) when ≥1 group exists. Updates the stated thesis "no recipient picker"; the guarantee (ACTIVE only, tenant-scoped, AC-B1/S4) is unchanged.
- **C2** `§2.2` "no bulk CSV import in the MVP" and `§7/Concern 12` are superseded by G1 (founder, 2026-12-13).
- **C3** `§1.1` "Not in the nav: templates, segments" → templates and groups appear as second-level toggles (§1), nav count unchanged.
- **C4** `15 §0` rule 3 forbids illustration/figures: the bubble and panel use **no avatar, face, mascot or bot figure**. The assistant is a text label. (Binding on `ui-visual-designer`.)
- **C5** New components for `ui-visual-designer`: floating pill + panel, message block (assistant/owner), card shell with `מהמערכת` header, placeholder chip (`[התקבלו 3 כתובות]`), setup checklist row (4 states), setup progress strip, import stepper-less screens, the permission block (reuse high-friction modal block, inline), upload narration (reuse 4.18).

### 13.2 Flags — things in the PRD that I think hurt the user

| # | Issue | Why it hurts | Recommendation |
|---|---|---|---|
| **F1** | **A single tick** ("the people in this file agreed") is the *only* consent evidence for hundreds of people. | For one-by-one manual add we collect a consent *basis* and free-text evidence (11 §2.2). A bulk tick with no basis is weaker evidence than a single add, in a ₪1,000-per-message regime, and trains owners to tick reflexively. | Keep the tick **and** require a one-field "how did they agree?" (§7.3). Stored with the file hash. Cheap, and it is what a lawyer will ask for. Needs founder/advisor nod. |
| **F2** | "Paste-in-chat gets replaced with a placeholder" is correct for safety but treats the most *natural* behaviour of this audience as an error. | The owner who pastes a list receives a "diversion" and may think we threw their list away. | Keep the server rule exactly as the PRD says, **and** make pasting a first-class tab in the add-recipients card (§5.2A) so the safe path is the easy path. The paste-notice card (§5.5) tells them nothing was lost. |
| **F3** | PRD says the review table is rendered "into the chat UI". | A 400px panel cannot present a legible table (and on mobile, never). The consent tick wants a full-screen, single, auditable place. | Chat shows a compact summary card; **tick + Import live on a full screen** reached by `בדיקה ואישור` (still app-rendered, never via the model, still the owner's own click). Same record, same data path. |
| **F4** | Setup step ④ "test email" cannot be *verified* as received (no tracking, by design). | A checklist that says ✔ when the mail went to spam is a lie in a product whose thesis is legibility. | Owner confirms `הגיע` / `לא הגיע` (§9.5). Sent-but-unconfirmed shows `◐`. |
| **F5** | Imported people start PENDING; **nobody can receive the first broadcast until they reply "כן"**, which can take days (or never, for a share). | An owner finishing "setup" in 8 minutes and seeing 0 active subscribers will feel the product failed. | Say it plainly at import (§7.4), narrate each "כן" (L1), mark step ① done at import (not at first reply), and let the assistant explain once. Product should consider whether a *reminder* confirmation is allowed — a legal question, tied to Q1. |
| **F6** | Per-tenant **daily cost cap** can strand a brand-new owner mid-onboarding. | The first session is the most chat-heavy and the most important. | Recommend the cap not apply (or be 3× higher) for the first 24 h; and, regardless, every setup step is reachable by card buttons without the model (it is, in this design). Founder to set (**Q4**). |
| **F7** | AI-first for **every** new user, but F5 (can owners even reach the dashboard / will they use chat?) is unanswered. | If chat is a poor fit for part of the audience, the first screen is the one place we cannot afford to be wrong. | Ship as specified (decision is the founder's), with `הגדרה ידנית` permanently visible, **instrument** first-session mode choice and completion by mode, and review after 30 days. No model-dependent step in the setup path. |
| **F8** | Suppressed addresses (unsubscribed/bounced/complained) are silently excluded. | Owner asks "why wasn't Moshe added?" and cannot know. | Show them in the `לא ייובאו` tab with the closed-vocabulary reasons (§7.3). Complaints are folded into `הוסרו בעבר` so we do not out a complainer. |

---

## 14. Questions for the founder

1. **Q1 (legal, blocks launch not build):** the exact first-contact text to *imported* addresses. The review screen currently says "מייל אחד שמבקש להשיב כן" and links to the verbatim text. If the advisor says it may not be an ad-like confirmation, the whole post-import promise (§7.3–7.4) changes.
2. **Q2:** do you approve the added required field "איך הם הסכימו?" next to the tick (F1)?
3. **Q3:** Amendment 13 notice for chat text — is the `ⓘ` paragraph (§4.4) acceptable as the disclosure, or does the advisor want a click-through acknowledgement on first use?
4. **Q4:** cost cap: what happens at the cap — pure wait-until-tomorrow (as designed), or an upgrade prompt? And the first-24-hours exemption (F6)?
5. **Q5:** may unmapped columns (e.g. city, phone) be *discarded* at import (as designed, §7.2), or do you want to keep extra fields later for personalisation? Discarding is the safe default.
6. **Q6:** group membership as a **fixed set** (rules applied once, preview first) rather than live rules — OK? (§8.1)
7. **Q7:** the composer's group choice has **no default** when groups exist (§8.5). Accept the one extra click as the price of not mis-sending?

**Defaults I applied without asking (a senior designer's calls):** upload expiry 7 days · test mail allowed even with blocking lint · no streaming of assistant replies · no template placeholders in v1 · groups/templates as sub-toggles rather than nav items · bubble bottom-left (inline-end) in RTL.

---

## 15. Hand-off notes

- **frontend-engineer:** every card is a pure view over a server record; none may hold state that only the chat knows. Test: with the assistant endpoint at 503, every card button works. Reuse `interpolate()` slots for all counts; add plural helpers. New `he.ts` namespaces: `assistant`, `setup`, `importFlow`, `groups`, `templates`, `testMail`. The review table must not appear in any request body sent to the assistant endpoint.
- **backend-engineer [BE]:** the setup-state record (§3); import states `UPLOADED → SCANNED → PARSED → MAPPED → REVIEWED → CONFIRMED | EXPIRED | DELETED`; idempotent confirm; 7-day expiry job; unmapped-column discard; rows carry `row_no` and a reason code from the closed set in §7.3; send-pace estimate (optional) for the progress card; group counts split active/pending; lint reused for template save; test-send rate limit 5/h and `owner-verified-addresses only`.
- **software-architect [ARCH]:** confirm (a) unmapped columns discarded, (b) retention of held uploads/pastes, (c) the stored conversation is the *placeholder-rewritten* text only, (d) the paste-tab input never shares an endpoint or log with the chat endpoint.
- **ui-visual-designer:** see C4/C5. The one thing that must feel great: **the first minute on `/start`** — a calm page, one sentence of welcome, one obvious card, and a `הגדרה ידנית` button the owner can always see.
