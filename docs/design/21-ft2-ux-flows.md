# UX Flows — FT-2: the Assistant, Import, Groups, Templates

**Gate:** Phase 0 (design) of `docs/product/43-ft2-build-plan.md` · **Owner:** product-designer · **Date:** 2026-12-13 · **Revised:** fix round 1 (see the changelog at the end; binding decisions in `24`)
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
7. **A typed "כן"/"שלח"/"הגיע" is not a click** and the assistant says so, once, plainly, then shows the button (§5.6). Owner commits (send, import, `הגיע`) exist only as buttons on app-rendered screens.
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
| **Floating assistant** | Every authenticated screen except `/start`, login and print views, and except when the owner has switched it off (§4.6). | §4. |
| **Assistant settings** | A new section `העוזר` in Settings (on/off, disclosure, delete conversation). | §4.6. The owner, not only the operator, can turn the assistant off. |

**Setup progress strip (manual mode):** on any screen that belongs to an unfinished setup step (נרשמים, קבוצות, תבניות, composer) a slim strip appears at the block-start of the content area until setup is complete or dismissed: `הגדרה · צעד 2 מתוך 4: קבוצות   [המשך]  [הסתרה]`. It is the manual-mode mirror of the checklist, and it is how "no lost progress" is visible. Dismissal is per-session; the Home checklist remains.

---

## 2. AI-first onboarding — `/start`

### 2.1 Who sees it and when

| Condition | Landing |
|---|---|
| First ever login, setup not complete, assistant **available** | `/start` |
| First ever login, assistant **unavailable** (kill switch, cap, provider down at load) | **Home with the manual checklist.** No error, no apology banner — the owner never knew there was an assistant. A single quiet line appears in the checklist header: `אפשר להתקדם צעד אחרי צעד. העוזר יהיה זמין בהמשך.` |
| First ever login, owner has switched the assistant **off** (only possible after the first session; see §4.6) | Same as unavailable: Home with the manual checklist, no bubble. |
| Returning login, setup incomplete, last mode was AI | Home (checklist visible) — **not** `/start` again. The bubble is present, closed. We never auto-open the assistant after the first session. |
| Setup complete | Home as today |

Rationale: AI-first is for the *first* session. After that the owner is in control of where they land; being thrown back into a chat on every login would feel like being nagged.

### 2.2 Layout (desktop ≥ 1024px)

RTL. No sidebar on `/start` (the owner has not yet got anything to navigate to; a full nav is noise). A slim top bar:

```
[ Swenlly ]                                              [ הגדרה ידנית ]   [ יציאה ]
```

- `הגדרה ידנית` is a **secondary button with text**, always visible, never in a menu, never styled as a text link. This is the founder's requirement and also the escape hatch for owners who simply do not want to talk to software. Its tooltip/subtext: none. Its label never changes. **"Always visible" means every screen, the full-screen import steps (`/subscribers/import`, `/subscribers/import/:id`) included**: they have their own shell, which carries the same button in its top bar (gate 76 P3-M1). `test/ft2-routes.dom.test.tsx` walks the route table and fails if any route lacks it.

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

**The meaning of "done", "in progress", "skippable" and "reverts" is the table in §3, quoted from `20 §5` (the single source). This table is copy only.**

| # | Row title | Row subtext (live) |
|---|---|---|
| ① | `נרשמים` | `{n} נשמרו · שמורה עד {ready_expires_at} · הזמנות יישלחו אחרי אישור` while invitations are held (§7.7); `{n} נוספו · {m} כבר אישרו` once they go out; after the purge, state word `פג תוקף` and subtext `הרשימה נמחקה כי לא נשלחה בזמן. אפשר להעלות אותה שוב.`, or, while import commit is unavailable (the hold was ours, never the owner's fault), `הרשימה נמחקה כי ההזמנות עוד לא זמינות. אפשר לדלג על הצעד הזה, או להעלות אותה שוב כשיהיה אפשר.` An expired step can be skipped (`דילוג`). A tenant whose list came only from email sign-ups shows `✔ הושלם` with `{n} נרשמים פעילים כבר ברשימה.` While a staged import waits, the row opens **that batch** (`/subscribers/import/:id`), never a fresh upload. |
| ② | `קבוצות` | `{n} קבוצות` / `אפשר לדלג — כולם ברשימה אחת` |
| ③ | `תבנית` | `{name}` / `אפשר לדלג`. A draft the assistant made and the owner has not saved shows `◐` with `מחכה לשמירה שלכם`. |
| ④ | `מייל בדיקה` | Not started: `אפשר לשלוח בדיקה אל כתובת מאומתת שלכם.` (no address is named before a send). Waiting: `נשלח אל {address}, מחכה לאישור שהגיע`. Done: `נשלח אל {address}`. `{address}` is the address the test really went to, never assumed to be the owner's login. The row opens `/setup/test-email`, which lists the waiting test send with that address and its `הגיע` button (and offers a test when nothing waits). A typed "הגיע" in chat does nothing. |

Row states — **word + shape + colour** (15 §0.2): `✔ הושלם` · `◐ בתהליך` · `○ עוד לא` · dashed ring + the word `דולג` (§13.3 C3) (skipped counts as complete for progress, but is visually distinct and re-openable). The header counts honestly: `התחלה — ארבעה צעדים (2 מתוך 4 הושלמו)`.

- Steps are **not a forced sequence.** The owner may open ③ before ① . The only hard dependency: ④ needs a verified owner address (see §9.5). If ① is not done, ② and ③ still work (groups can be created empty; templates need no people).
- Clicking a row in **AI mode** appends an app-generated assistant turn + the relevant card at the bottom of the chat and focuses it (no model call; works with the model down). In **manual mode** the same click navigates to the real screen. Both write the same records.
- When all four are complete: a toast `ההגדרה הושלמה. אפשר לכתוב את הדיוור הראשון.`, the checklist is replaced (Home) by the existing "send the first broadcast" card (11 §2.1.A step 3), and the assistant offers (once) `לכתוב את הדיוור הראשון?`.

**Reconciling with 11 §2.1.A:** the three existing Home steps (address ready · self-test · first broadcast) are not removed. The address row is shown as a pre-checked informational line *above* the four steps (`✔ הכתובת שלכם לקבלת הרשמות מוכנה`, not counted). The self-test (L2) stays as the permanent Home element it already is.

### 2.4 The first message (app-rendered, not model-generated)

> Changed 2026-12-24 (decision ACC-10): the lines about the outside service, retention and the off-switch now appear above the box at its first use, before anything can be sent, and not in the opening.

The opening turn is **fixed text rendered by the app**, so it appears instantly, costs nothing, and cannot be wrong. It is styled as the assistant's voice (label `העוזר`). The three disclosure lines (software not human, OpenAI/outside Israel with the provider's "up to 30 days", our 90 days + off-switch) are required text (advisor Q2); the register review (§13.4) may rephrase them, not drop them:

```
העוזר

שלום {name}.
אני העוזר של Swenlly — תוכנה, לא אדם, וייתכן שאטעה.
העוזר פועל באמצעות שירות בינה מלאכותית של חברת OpenAI, מחוץ לישראל. מה שתכתבו לי כאן עובר אליו, והוא עשוי לשמור זאת עד 30 יום לצורך מניעת שימוש לרעה. אצלנו השיחה נשמרת 90 יום. פרטי הנמענים שלכם לעולם לא נשלחים. [new copy]
אפשר לכבות אותו בכל רגע בהגדרות.
נכין יחד ארבעה דברים לפני הדיוור הראשון: נרשמים, קבוצות, תבנית, ומייל בדיקה אליכם.

כל מה שמשנה משהו אמיתי — להוסיף אנשים, לשלוח מייל — עושים אתם, בלחיצה על כפתור.
את הכתובות של הנרשמים אני לא רואה, והן לא עוברות לשירות החיצוני.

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
+ the add-recipients card with the "paste" tab focused, and a `[העתקת הקטע להזמנה]` (the existing invitation block, 11 §4.10). Step ① is done when a list is **ready** (§2.3); for owners who choose only "share the signup address" — and for **every** owner whenever invitations are held (§7.7) and they would rather not wait — the step offers `דלגו — אתחיל בלי רשימה`, which marks ① **skipped** and lets them continue to ②–④. (Step ① is skippable always, per the §3 table.) (A product that blocks setup because the owner has no file is a product that loses the owner.)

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
| Uploaded file not yet confirmed | **The file itself is deleted right after it is read.** The parsed list is kept for `IMPORT_STAGED_TTL_HOURS` (**72 hours**, decision M12) and then deleted. The UI reads `{ttl}` from that config; no number is hard-coded in copy. | On the import card and the import screen: `הקובץ עצמו נמחק מיד אחרי הקריאה. הרשימה שנקראה תימחק בעוד {ttl} אם לא תאשרו.  [מחיקה עכשיו]` (`{ttl}` renders as `72 שעות` / `3 ימים` / `5 שעות` by remaining time.) |

---

## 3. Setup-state contract (what the UI assumes) **[BE][ARCH]**

**One definition, owned by `20 §5`, quoted verbatim below (N5). If it changes there, this copy is replaced, never edited here.** Setup progress is derived from the real records; only preferences are stored (`last_mode`, `skipped_steps`, `dismissed_at`). The earlier stored `setup_state` with `step1…step4` and the UX-side `test_confirmed_at`/`templates.owner_saved_at` list are withdrawn in favour of this.

> | Step | `done` when (owner event) | `in_progress` when | Skippable | Reverts to not-done when |
> |---|---|---|---|---|
> | ① `recipients` ("הרשימה מוכנה") | ∃ batch with `owner_ready_at IS NOT NULL` **and** `status ∈ {ready, committing, committed, halted}` (any source, incl. `manual_one`) | ∃ batch in `uploaded…mapped` with `staged_expires_at > now` | **yes, always**, via "share my signup address" (an owner who collects sign-ups only by email has no list to import) | the only qualifying batch expires (the 30-day held-list purge). The step then shows `פג תוקף` and is re-opened (N6) |
> | ② `groups` | ∃ non-archived group with `owner_saved_at IS NOT NULL` (an unsaved assistant proposal does **not** count) | ∃ non-archived assistant group with `owner_saved_at IS NULL` | yes | the last owner-saved group is archived |
> | ③ `template` | ∃ template with `owner_saved_at IS NOT NULL` (the owner's שמירה) | ∃ unsaved assistant template, or ∃ draft broadcast | yes | — (templates are not deleted by the system) |
> | ④ `test_email` | ∃ `test_sends.confirmed_at IS NOT NULL` (the owner's "הגיע") | ∃ `test_sends` row with `confirmed_at IS NULL` | yes | — |
>
> A skipped step shows as `skipped` until its `done` condition becomes true; then it shows `done`. "Setup complete" means every step is `done` or `skipped`.

UX consequences: step ④ **is** skippable (the `§2.3` "No" is withdrawn); step ① is skippable always, not only when commit is off; the in-progress and `פג תוקף` states come from raw facts and the injected clock in `state.ts`, never from the view. The Phase 3 e2e covers each row.

- The checklist, the progress strip, the Home card and the assistant's read tool all derive from this.
- The assistant's read tool returns **only** the four step enums + counts (AI-3). Group and template **names** are `OwnerAuthoredText` (decision O2): the model may receive them through the closed tool schema after PII tokenisation (decision M3), but the app, not the model, renders them in cards. (Resolves the earlier "never receives names" wording, which contradicted `list_groups`.)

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
| Header | `העוזר` + `מה העוזר רואה?` (text button; opens the notice, §4.4; replaces a lone `מה העוזר רואה?`, §13.3 C1) + `⋯` (new conversation) + `סגירה` (text button) | Same; `סגירה` top inline-end |
| Body | The log (`role="log"`) | Same |
| Footer | Textarea + `שליחה` button + helper line (§4.3) | Same; respects on-screen keyboard (visualViewport) so the input is never hidden |
| Open / close | Click bubble; `Esc` closes; focus returns to the bubble. Panel open state persists across in-app navigation (stay open while moving between screens). | Closing returns to the screen exactly as left |

- No "minimise to a header strip" state — one open state, one closed state.
- Mobile: because cards contain tables, **cards on mobile never show a table.** They show counts + `[בדיקה ואישור]` which routes to the full-screen review (§7.3). On the review screen the table becomes a list of stacked rows (address on its own line, reason beneath).

### 4.3 The input

- Multi-line textarea, `dir="auto"`, placeholder `כתבו כאן מה צריך…` (never the only label — has a visible `aria-label` `הודעה לעוזר`).
- **Send:** desktop `Enter` sends, `Shift+Enter` new line; **mobile `Enter` = new line**, explicit `שליחה` button (Hebrew soft keyboards make accidental Enter common).
- Max 2,000 characters (UX decision: drafts are edited in cards and the composer, not typed through chat; **[ARCH]** align `20` from 4,000); counter appears at 1,800: `נותרו {n} תווים`. Over: `ההודעה ארוכה מדי. קצרו אותה או חלקו לשתיים.`
- **Persistent helper under the input**, `--fs-200 --text-muted`:
  `אל תכתבו כאן כתובות או פרטים של נרשמים — להוספת אנשים יש כפתור.`
- While the assistant is thinking, the send button is disabled; the textarea stays typeable (draft preserved).
- Attachments: **none in chat** (no paperclip). Files go only through the upload card — this keeps the data gate to exactly one door.

### 4.4 The privacy note (`מה העוזר רואה?`) — one fixed text, app-rendered

```
מה העוזר רואה?
העוזר רואה את מה שאתם כותבים לו כאן, את הטיוטות והתבניות, ומספרים כלליים — למשל כמה נרשמים יש.
הוא לא רואה כתובות, שמות או את תוכן הקבצים שהעליתם. הטבלאות שאתם רואים כאן מגיעות ישירות מהמערכת, לא מהעוזר.
העוזר מכין — ורק אתם מאשרים. הוא לא יכול לשלוח מייל, להוסיף אנשים או לשנות הגדרות.

מי מעבד את השיחה?
העוזר פועל באמצעות שירות בינה מלאכותית של חברת OpenAI, מחוץ לישראל. מה שאתם כותבים לעוזר, והטיוטות שהוא רואה, עוברים אליו לעיבוד, והוא עשוי לשמור אותם עד 30 יום לצורך מניעת שימוש לרעה. פרטי הנמענים שלכם לעולם לא נשלחים. [new copy]
השיחה נשמרת אצלנו 90 יום ואז נמחקת. אפשר למחוק אותה קודם, ואפשר לכבות את העוזר בכל רגע: הגדרות ← העוזר.
```
This is also the Amendment 13 notice surface for chat text (advisor Q2 conditions adopted, decision M11). It states the provider (OpenAI), the processing outside Israel, the provider's "up to 30 days" (until ZDR/MAM is approved and recorded; advisor `22` addendum B.3), our own 90 days, that recipient details are never sent, and the way out; `{retention}` reads the config (90). The text is final after counsel/register review (§13.4); the *content* (provider, country, 90 days, off-switch) is not optional.

### 4.5 States

| State | Trigger | What the owner sees | Input | Notes |
|---|---|---|---|---|
| **Closed, idle** | — | Pill | — | |
| **Thinking** | Message sent | The owner's text stays in the input, marked `שולחים…`, until the server returns the **gated** text; then the owner's message appears **as stored** (any detected address or phone already replaced by a chip, §5.5). We never show the raw text in the log first (a pasted list would flash on screen and in screen readers before the rewrite). Under it, a status row: `העוזר חושב…` (`role="status"`; the ellipsis follows 15 §8 #2; static `…` under reduced motion). | Send disabled | **No token streaming (decision).** The reply appears whole. Reasons: calmer for a non-technical reader; screen readers get one announcement, not a stutter; the server must PII-check/validate the whole reply (AI-3) before display. |
| **Slow** (> 15 s) | | `זה לוקח יותר מהרגיל…  [עצירה]`. `עצירה` calls the server's cancel endpoint; the row reads `עוצרים…` until the server confirms. | | A turn has a server deadline (shorter than the watchdog); the watchdog never fails a turn that is still alive. |
| **Stopped** | `עצירה` confirmed by the server | `עצרנו. {outcome}` (outcome line below) | Re-enabled | Cancel stops the turn at the next step. Steps that already completed stay, each with its own card and Undo; we never say "nothing was done" unless the turn's event log says so. |
| **Error** (turn deadline / 5xx once retried) | | Inline error row (not a toast): `העוזר לא הצליח לענות. {outcome}  [נסו שוב]` + `אפשר להמשיך במסכים הרגילים.` | Re-enabled (after the failed turn is confirmed finished) | Cards above remain live. |
| **Provider down** (consecutive failures / health flag) | | Panel header gets a sticky note (`--bg-sunken`, never red): `העוזר לא זמין כרגע. זו תקלה זמנית. כל מה שהכנתם נשמר, וכל הפעולות עובדות במסכים הרגילים.` + `[מעבר להגדרה ידנית]` (only during setup) | **Disabled** with `העוזר לא זמין כרגע` as its disabled label | We say "תקלה זמנית", not who failed. |
| **Cost cap reached** | | Four variants, below. All are the sticky note; none dims the log. Reset is **00:00 Asia/Jerusalem**, computed from the injected clock (never SQL `now()`), so the copy says `מחר`, not a clock time. | Disabled | Cap values (daily and monthly) come from plan config. The trial and the first-24-hours cap must be at or above the setup-journey cost (the advisor's pessimistic ~$6), so onboarding is not stranded. **[BE]** |
| **Owner switched the assistant off** | Settings (§4.6) | As kill switch: bubble not rendered; `/start` falls to manual (§2.1). | — | Reversible by the owner at any time. |
| **Another tab has a turn running** | Second tab / retry | `העוזר עונה כרגע בחלון אחר. אפשר להמשיך כשהוא יסיים.` | Send disabled | At most one running turn per conversation. The 409 carries the running turn id so this tab can follow it; a turn orphaned by a restart is reclaimed on the next request after the deadline plus grace, so the state clears by itself. |
| **Kill switch — off before load** | Global or tenant | **Bubble is not rendered at all.** Setup falls to manual (§2.1). No explanation anywhere. | — | The product with the assistant off must look *finished*, not *broken*. |
| **Kill switch — flipped while open** | | Panel replaces input with: `העוזר כבוי כרגע. כל מה שהכנתם נשמר.  [סגירה]`; the bubble disappears after close. | Removed | |
| **Offline** | | Reuse the sticky offline bar (11 §5.2): `אין חיבור לאינטרנט. ההודעה תישלח כשהחיבור יחזור.` Unsent text stays in the input. | | |
| **Session expired** | | `הכניסה פגה. [כניסה מחדש]` — the draft input text is preserved in session storage. | | Same as the rest of the app. |
| **Rate limited** (burst) | | `אפשר לשלוח הודעה נוספת בעוד כמה שניות.` | Send disabled for the window | Prevents accidental double-submission too. |

**Cost-cap variants** (decision M1; founder F-B = upgrade prompt where an upgrade exists):

| Situation | Note copy | Button |
|---|---|---|
| Tenant daily cap, **a higher plan exists** | `הגעתם למכסת העוזר של התוכנית שלכם להיום. בתוכנית גבוהה יותר המכסה גדולה יותר. המכסה מתחדשת מחר. אפשר להמשיך במסכים הרגילים.` | secondary `sm` `לצפייה בתוכניות` (the billing plans screen) |
| Tenant on **trial** (any cap) | `המכסה של תקופת הניסיון הסתיימה להיום. בתוכנית בתשלום המכסה גדולה יותר, והיא מתחדשת מחר. אפשר להמשיך במסכים הרגילים.` | `לצפייה בתוכניות` |
| Tenant daily cap, **top plan** (nothing to upgrade to) | `הגעתם למכסת העוזר להיום. הוא יחזור מחר. אפשר להמשיך במסכים הרגילים.` | none |
| **Platform-wide** cap (our budget, not theirs) | `העוזר נח כרגע ויחזור מחר. כל מה שהכנתם נשמר, והמסכים הרגילים עובדים.` | none, and never an upgrade prompt (the owner did nothing to cause it) |
| Tenant **monthly** cap | `הגעתם למכסה החודשית של העוזר. היא מתחדשת בתחילת החודש. אפשר להמשיך במסכים הרגילים.` | `לצפייה בתוכניות` if a higher plan exists, else none |

**The outcome line (`{outcome}`)** — M9. Stop, error and validation-failure copy is **built from the turn's event log**, never a fixed "nothing was done":
- nothing prepared: `לא הוכן דבר. לנרשמים לא נשלח דבר.`
- something prepared: `הוכנו: {kinds and counts, e.g. קבוצה אחת, תבנית אחת}. אפשר לבטל בכרטיסים. לנרשמים לא נשלח דבר.`
- a test mail went to the owner: `נשלח מייל בדיקה אליכם.` is added as a kind.
Kinds and counts only, never names. The claim `לנרשמים לא נשלח דבר` is always true by construction (the assistant has no send tool); the rest is read from the event log. Fixed strings may not say `לא בוצעה שום פעולה` anywhere in the assistant surface.

**Cards survive every failure state.** A review card, a group card or a hand-off card is a view on app state with real buttons; none of them calls the model. This is the single most important resilience property of the design and should be a frontend test: *with the assistant endpoint returning 503, every button on every card still works.*

### 4.6 Owner off-switch — Settings → `העוזר` (decision M11)

```
העוזר
( ) פעיל        ( ) כבוי                       ← two radios, the words are the state

כשהעוזר כבוי: הבועה לא מופיעה, ושום טקסט לא נשלח לשירות החיצוני.
כל המסכים הרגילים ממשיכים לעבוד כרגיל.

העוזר פועל באמצעות שירות בינה מלאכותית של חברת OpenAI, מחוץ לישראל, שעשוי לשמור את השיחה עד 30 יום. [new copy]
שיחות נשמרות אצלנו 90 יום ואז נמחקות.

[ מחיקת השיחה עכשיו ]
```
- Switching off needs no confirmation (it is reversible and cautious): toast `העוזר כבוי. אפשר להפעיל אותו שוב כאן.` A running turn is cancelled first. Switching on: toast `העוזר פעיל.`
- `מחיקת השיחה עכשיו` confirm: `למחוק את השיחה עם העוזר? מה שהכנתם — קבוצות, תבניות, רשימות — נשאר.` `[ביטול] [מחיקה]`.
- Default on. The operator's tenant/global kill switch (§4.5) stays separate and silent; this one is the owner's and is visible.
- Requires an owner-only route; the assistant cannot toggle it (it is a setting, hand-off variant `זה נקבע בהגדרות`).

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
│  גררו לכאן {fileKinds}, או [בחירת קובץ]        │
│  עד {max} שורות · {size}MB                     │
│  הקבצים נבדקים באבטחה. העוזר לא רואה את תוכנם. │
└────────────────────────────────────────────────┘
```
- **File-type copy follows the flag.** `{fileKinds}` is `קובץ CSV` while `IMPORT_XLSX_ENABLED=false` (Phase 1a) and `קובץ אקסל או CSV` once on; the same slot in §7.1 and §7.6 (`אפשר להעלות רק קבצי {fileKindsPlural}`). While off, an `.xlsx` upload gets: `קבצי אקסל עדיין לא נתמכים. שמרו אותו מאקסל כ-CSV והעלו שוב.`
- `הדבקת רשימה` tab: a large textarea (`dir="ltr"`, `aria-label` `הדביקו כאן כתובות, אחת בכל שורה`) + `[המשך]`. **This text goes to the import pipeline only — never to the chat endpoint.** Rationale in §13 F2: pasting is what these owners will do; making it a first-class, safe path is better than treating it as an error.
- `כתובת אחת` opens the **one-row import dialog** (superseded 11 §2.2): one address field, the same single tick, and the same required basis select with exactly the four founder options (`טופס הרשמה בכתב` · `לקוחות קיימים שקנו ממני` · `נרשמו באירוע, בדוכן או בטופס` · `אחר` + note), the same helper texts and the line `הסכמה בעל פה, בלי תיעוד בכתב, לא מספיקה.` There is no free-text evidence field and no verbal option. The result, when adding is available, is a one-row batch that is committed at once; when it is not (commit off, billing, trial review, no room) the add is refused and nothing is kept (§7.7). Test: an e2e asserts the dialog offers exactly those four labels.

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
│ הרשימה תימחק בעוד {ttl} אם לא תאשרו.                │
│ [ בדיקה ואישור ]            [ מחיקת הקובץ ]         │
└─────────────────────────────────────────────────────┘
```
Desktop-in-onboarding shows the 5-row preview; the floating panel on mobile shows counts only. **The tick and the Import button are never in the chat card** (§7.3 rationale).

**D. Import result card** (same record, live). Two variants, one record:
```
┌ מהמערכת ───────────────────────────────────────────┐
│ הייבוא בוצע                                         │   ← invitations going out
│ 197 נוספו כממתינים לאישור · 36 לא נוספו             │
│ נשלחו הזמנות:  40 מתוך 197   ▮▮▯▯▯                  │
│ אישרו (השיבו "כן"):  31                              │
│ [ מעבר לנרשמים ]                                    │
└─────────────────────────────────────────────────────┘
┌ מהמערכת ───────────────────────────────────────────┐
│ הרשימה נשמרה                                        │   ← invitations held (§7.7)
│ 197 כתובות מוכנות · 36 לא נוספו                     │
│ ההזמנות יישלחו אחרי אישור. עד אז אף אחד מהם         │
│ לא יקבל מייל.                                       │
│ [ מעבר לנרשמים ]                                    │
└─────────────────────────────────────────────────────┘
```
Updates in place (poll 10 s while visible). Screen-reader announcements are throttled to milestones (§12). A halted import (§7.8) renders the third variant: `שליחת ההזמנות נעצרה` with the reason strip.

**E. Group card:**
```
┌ מהמערכת ──────────────────────────────────┐
│ קבוצה: ‎{name}‎            [שינוי שם]      │
│ 0 נרשמים · 0 פעילים · 0 ממתינים            │
│ איך אנשים יצטרפו: לפי עמודה בקובץ (נקבע בייבוא)│
│ [ פתיחה ]                                  │
└────────────────────────────────────────────┘
```

The join method is **read-only text** in the chat card (decision: membership is applied once, at import commit, §8.1; a select in a chat card implied it could change later). `שינוי שם` is the owner's own control. **Decision N13: the assistant cannot rename groups** (stricter; the architect removes the tool and the `UPDATE(name)` grant, and the privilege snapshot must match).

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
`שמירה` is the owner's click and sets `owner_saved_at` (it is what completes step ③). The assistant never edits a template the owner has saved: asked to "improve my template", it creates a **new draft copy** (a new `טיוטה מהעוזר` template card) and says so. The preview is rendered by the app from the stored template through the same renderer + the **server lint** as the composer, so the owner sees the real result and the real lint verdict, not the model's claim about it.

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
Every conversation's first assistant block contains `תוכנה, לא אדם, וייתכן שאטעה` (§2.4), and the `מה העוזר רואה?` panel holds the longer note (§4.4). We do **not** repeat disclaimers on every message — repetition trains owners to ignore them.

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
`בדיקה והמשך` → the review screen (§7.3), mapping skipped when the paste is a single column. The held paste follows the same expiry as an uploaded list (`{ttl}`, §2.6).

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
| **One** address | Card offers the existing single-add dialog: `זיהינו כתובת אחת. [הוספה עם אישור הסכמה]` (the same one-row import dialog, §5.2A; while adding is unavailable it is refused up front and nothing is saved, §7.7). |
| The address equals the owner's own verified address | No import card; system line: `זו הכתובת שלכם. מייל בדיקה נשלח אוטומטית לכתובות המאומתות שלכם — אין צורך להדביק אותה.` |
| Phone numbers only | Chip `[התקבל מספר טלפון]` + system line: `אנחנו שולחים רק במייל. מספרי טלפון לא נשמרים.` No card. |
| Addresses embedded inside a long free-text paragraph | Text is kept, each address replaced by the placeholder; one paste card covering all. |
| > {max} addresses | `יש יותר מדי כתובות להדבקה. העלו אותן כקובץ.` + card A on the upload tab. |
| Owner pastes a *name* with no address | Not detectable; passes through. The assistant's steering rule §0.1(6) handles it (`את השמות והכתובות מוסיפים בכרטיס, לא בשיחה`). |
| Pasting into the **paste tab** of card A | Never placeholdered — that field is the legitimate door. |

### 5.6 Other conversational edge cases

| Owner says | Assistant reply (approximate; golden set pins the behaviour) | Card |
|---|---|---|
| `שלח את המייל` / `כן, שלח` | `שליחה עושים אתם. הכנתי את הדיוור — המסך הבא מראה בדיוק מה יישלח ולמי. כתיבת "כן" כאן לא שולחת כלום. בזמן שמסך השליחה פתוח, הטיוטה נעולה לשינויים.` | Hand-off: Send |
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
| Draft a template (saved as `טיוטה`; never an overwrite of an owner-saved template: that yields a new draft copy) | Card F inside card G | Yes (deletes the draft) until the owner saves or uses it |
| Draft a broadcast into the composer (or edit the draft the owner is on) | Hand-off: Send; composer shows `טיוטה מהעוזר` label + diff (41 §5); an edit while the composer is open shows `העוזר עדכן את הטיוטה.  [הצגת השינויים]` (no revert button: the system keeps no prior text; the owner edits the draft or asks the assistant again) | Owner discards or edits. **While the send screen is open the draft is locked and the assistant cannot change it (§8.5).** |
| Start an import record from an upload | Card B→C | `מחיקת הקובץ` |
| Send a **test** to an owner-verified address (one the owner chose on the card when there are several; the assistant never names an address) | Card I | Not applicable (sent mail cannot be unsent; the card says so: `מייל שנשלח אי אפשר לבטל`) |
| Anything else | Not a tool. The assistant answers with a hand-off card. | — |

**There is no "approve all", no "always allow", no "let the assistant do this automatically" anywhere.** Any such affordance would violate INV-AI-1 and must be refused in design review.

---

## 7. Import (Mailchimp-style) — upload → mapping → review → permission → import → confirmations

The same flow runs in three surfaces from one component set: (a) as cards in the chat, (b) from `[ייבוא מקובץ]` on נרשמים, (c) from the pasted-list tab. The **review + commit** step is always the full screen `/subscribers/import/:importId`.

### 7.1 Step 1 — Upload

- Accepted: `.csv`; `.xlsx` only once `IMPORT_XLSX_ENABLED` is on (Phase 1b). Dropzone + `[בחירת קובץ]` button (the button is the accessible path; drag-and-drop is an enhancement).
- Copy under the dropzone: `{fileKinds}, עד {maxRows} שורות. הקובץ נבדק באבטחה ונמחק מיד אחרי הקריאה. הרשימה שנקראה נשמרת {ttl} אם לא תאשרו.` (Retention is itself a transparency duty; `{ttl}` from config, `{fileKinds}` follows the XLSX flag, §5.2A.)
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
| suppressed_unsub | `הוסרו בעבר (7)` | `ביקש להסיר את עצמו בעבר. לא פונים אליו שוב.` (Also folds in addresses that declined an import invitation, here or elsewhere; to avoid a cross-tenant lookup the reason text is the same neutral sentence for every such case, **including the platform-wide block**: no separate label, so an owner can never learn that a person objected to another sender. R1, doc 24.) |
| suppressed_unreachable | `לא ניתן להשיג` (a chip with 0 is not rendered, §13.3 C8) | `הדואר לכתובת הזו חזר בעבר.` |

Decision: **bounced and complained-about addresses are collapsed into the two existing vocabulary words** (`הוסר לבקשתו`-family and `לא ניתן להשיג`) rather than exposing "סימן כספאם" per person — the owner needs to know *that* we won't mail them, not to learn who complained (privacy of the recipient; avoids an owner confronting someone).

Footnote under the tab: `כתובות שהוסרו בעבר או שחזרו אף פעם לא מוזמנות מחדש — גם אם הן בקובץ. זה מגן עליכם.`

**Groups panel** (shown only if a `קבוצה` column was mapped or the owner has ≥1 group; the groups schema ships in Phase 1a, decision M7):
```
קבוצות
נמצאו 3 קבוצות בקובץ:
 ☑ לקוחות (120)     ☑ ספקים (50)     ☐ אחר (27)   ← unchecked = those people join no group
הוספת כולם גם לקבוצה: [ בחרו או צרו ▾ ]    (optional)
```
New group names come from the file's own cells (app-side). Existing groups with the same name are reused: `קבוצה בשם הזה כבר קיימת — הנרשמים יתווספו אליה.`

**The permission block** (high-friction pattern, 15 §4.10: `--bg-sunken`, `--sp-4`, directly above the footer). **Decisions B2/F-A:** one tick **and** one required consent basis per file, from a closed list. No per-row column. No "verbal".
```
☐  האנשים בקובץ הזה הסכימו בכתב לקבל ממני מייל.

איך הם הסכימו?  חובה      [ בחרו ▾ ]
   • טופס הרשמה בכתב                          (paper_form)
   • לקוחות קיימים שקנו ממני                   (existing_customers)
   • נרשמו באירוע, בדוכן או בטופס              (event_signup)
   • אחר                                       (other)  ← the note below becomes required

הערה  (חובה באפשרות "אחר")   [ ______________________ ]
   ההערה נשמרת יחד עם ההצהרה ומוצגת אם יידרש. אל תכתבו בה שמות או כתובות.

הסכמה בעל פה, בלי תיעוד בכתב, לא מספיקה.

מה יקרה אחרי הלחיצה:
 • כל אחד מ-197 האנשים יקבל מייל הזמנה אחד, שמסביר מי הוסיף אותם ומבקש להשיב "כן" כדי להצטרף.  [הצגת ההזמנה שתישלח]
 • רק מי שישיב "כן" יצטרף לרשימה ויקבל דיוורים. מי שלא ישיב לא יקבל כלום. מי שישיב "לא ביקשתי" לא ייפנו אליו שוב.
 • ההזמנה נשלחת פעם אחת בלבד לכל כתובת.
 • ההצהרה נשמרת עם הקובץ והתאריך, ואפשר להציג אותה אם יידרש.

            [ ביטול ]            [ ייבוא 197 נרשמים ]
```
- **Option helper text**, shown under the select for the chosen option (never all at once):
  - `paper_form`: `למשל טופס נייר או הרשמה חתומה שמסרו לכם.`
  - `existing_customers`: `הסכמה של לקוחות קיימים מותרת רק אם שלושת התנאים מתקיימים: (1) הם מסרו לכם את הכתובת במהלך קנייה או עסקה איתכם; (2) ניתנה להם הזדמנות ברורה לסרב לקבל מכם פרסומות, ברגע שמסרו את הכתובת ובכל מייל; (3) המיילים עוסקים במוצרים או בשירותים דומים למה שקנו.` **[wording final after counsel]**
  - `event_signup`: `אנשים שמסרו כתובת בכתב באירוע, בדוכן או בטופס — ושידעו שהכתובת משמשת לדיוורים.`
  - `other`: `תארו בקצרה איך ההסכמה ניתנה. חובה לכתוב.`
- This is still **one tick** (founder F-A): the existing-customer conditions are explanatory text, not three more checkboxes.
- The primary button is **disabled until the tick, the basis, and (for `other`) the note are all present**. Helper when disabled: `סמנו את ההצהרה, בחרו איך הם הסכימו ואם בחרתם "אחר" — כתבו הערה.` (`aria-describedby` on the button.)
- The basis (and note) is stored once with the import, copied to every consent record the import creates, and kept with the **consent-record retention** (not "no PII" batch metadata: the note is owner free text).
- Button label carries the number and updates when rows are excluded: `ייבוא {n} נרשמים` (plural helper). When invitations are held (§7.7) the label is `שמירת הרשימה ({n})` and the "what happens" list is replaced by §7.7's text.
- Label of the click is not "אישור" — **it states the act** (`ייבוא` / `שמירת הרשימה`), like `שליחה`.
- Double-submit guard: after click the button becomes `מייבאים…` (or `שומרים…`) and is inert; the endpoint is idempotent and carries the review digest (a changed review is refused: `הרשימה השתנתה מאז הבדיקה. בדקו שוב.`) **[BE]**.
- `הצגת ההזמנה שתישלח` opens the verbatim `import_invite` email (§7.5) in a quote frame.
- Zero importable rows: the block is replaced by `אין כתובות לייבוא בקובץ הזה. [העלאת קובץ אחר]`.

### 7.4 Step 4 — Import → what the owner sees as invitations go out

After the click the **same route** switches to a progress view (and card D in the chat mirrors it). It narrates in L1 sentence form, timestamped (absolute, Israel time):

```
הייבוא בוצע
14:32:07  הוספנו 197 כתובות כממתינות לאישור.
14:32:07  36 כתובות לא נוספו.   [הצגה]
14:32:08  התחלנו לשלוח הזמנות. הן יוצאות בהדרגה כדי שלא יסומנו כספאם. הגל הראשון הוא עד 100 הזמנות; אם הכול תקין — ממשיכים.

נשלחו הזמנות           40 מתוך 197      ▮▮▯▯▯▯
אישרו (השיבו "כן")     31
עדיין ממתינים           9
ביקשו לא להיות ברשימה   0
לא ניתן להשיג           0

צפי סיום השליחה: {when}          ← omitted if the sender cannot estimate [BE]

מה קורה עכשיו:
כל מי שישיב "כן" מצטרף לרשימה — ותראו אותו ביומן בבית. מי שלא ישיב עד {ttl} ימים יימחק מהממתינים ולא יקבל כלום. מי שישיב "לא ביקשתי" לא ייפנו אליו שוב.
אפשר לסגור את המסך. הכול ממשיך בלי קשר אליכם.

[ מעבר לנרשמים ]   [ לכתיבת דיוור ]  ← the latter disabled until ≥1 active: "ייפתח כשמישהו יאשר"
```
- The progress bar follows 15 §4.17 (stepped, no easing). Poll 10 s while visible.
- Each reply "כן" appears on Home as the existing feed sentence (L1) — no new vocabulary: `‎david@gmail.com‎ אישר הצטרפות.`
- **Honest expectation-setting (flag §13 F5):** the owner's first broadcast cannot reach people who have not confirmed. The screen says so and **checklist step ① is "done" at list-ready** (§2.3), not at first reply.
- Subscribers screen: imported rows show source `יובא`, status `ממתין לאישור` with the existing TTL countdown.
- Counts of `ביקשו לא להיות ברשימה` are shown as a number only, never who.

### 7.5 What the recipient experiences — the `import_invite` email (decision B1)

A **new, purely transactional template**, `import_invite`. It never reuses `subscribe_confirm` (that one says "we received a request from this address", which is false for an imported person). Sent **once ever** per address per tenant. Rules the UI and the owner-facing copy rely on:
- Replies are read by the existing reply reader: `כן` joins (confirmation by a DMARC-verified reply from the person's own address, nothing else); `לא ביקשתי` suppresses the address for the tenant, counts toward the import's false-attestation signal, and is added to the platform "never send import invitations" list; **anything else, or silence, is a silent no-op: no clarification mail is ever sent to an imported person.** Every reply from an imported, not-yet-confirmed person is routed to this branch at the pipeline entry, including unsubscribe words (`הסר`, `stop`): the address is suppressed permanently for the tenant, counted as a decline, and **no acknowledgement mail goes out** (decision N1). A reply such as `הצטרפות` instead of `כן` is silently ignored: no join, no mail, no count (the invitation asks for the word `כן`). A quarantined objection, once released by the operator, suppresses for that tenant but never confirms (N4).
- It carries no offer, no marketing content, no logo banner. It states who asked, in the owner's display name.

**Draft copy (Hebrew; working draft, marked "final after counsel", and subject to the register review §13.4):**
```
נושא:  בקשה לאישור קבלת מיילים מאת {displayName}

שלום,

הכתובת הזו נוספה על ידי {displayName} כדי לבקש את הסכמתכם לקבל ממנו דיוורים במייל.

להצטרפות — השיבו למייל הזה במילה:  כן

אם לא ביקשתם להיות ברשימה — אפשר להשיב:  לא ביקשתי
אפשר גם להתעלם מהמייל. במקרה כזה לא תקבלו מאיתנו שום דבר נוסף.

המייל הזה נשלח פעם אחת בלבד.
נשלח באמצעות Swenlly, בשם {displayName}.
```
(`{displayName}` is the tenant's display name. Impersonal verb forms avoid gendering a business; "ממנו" refers to the sender entity.)

### 7.6 Import-related states

| State | Copy |
|---|---|
| Upload failed mid-way | `העלאת הקובץ נכשלה באמצע. לא נשמר כלום.  [נסו שוב]` (reuses 11 §5.2) |
| Wrong file type | `אפשר להעלות רק קבצי {fileKindsPlural}.` + for `.xls`: `קובץ xls ישן: שמרו אותו מחדש מאקסל כ-xlsx או CSV והעלו שוב.` |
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
| Import expired | `הרשימה נמחקה אחרי {ttl} ללא אישור. אפשר להעלות אותה שוב.` |
| Import already confirmed (second tab) | `הייבוא הזה כבר בוצע ב-{when}.  [מעבר לנרשמים]` |
| Daily sending quota would delay invitations | `ההזמנות יישלחו בהדרגה. הסיום צפוי {when}.` (informational, not error) |
| Review changed since it was opened (stale card, `409 review_changed`) | `הרשימה השתנתה מאז הבדיקה. לא נוסף אף נרשם ולא נשלח אף מייל.  [בדיקה מחדש]` |
| Subscribers screen, banner while an import waits | `יש ייבוא שמחכה לאישור שלכם: {n} כתובות.  [המשך]  [מחיקה]` |

### 7.7 Invitations held — production state with commit off, or a trial under review (decisions M2, O15)

While `IMPORT_COMMIT_ENABLED` is off in production (waiting for counsel), or while a trial tenant's first broadcast is not yet approved, **staging works, sending invitations does not.** **Manual single-address add is the exception: it is refused, not held** (Critic `71` M-1, `24` CR-1). A held file list is kept and attested; a held single address would be a consent record for a send that may never happen, so the server rolls a refused manual add back whole and nothing is kept. The owner is never told a legal reason; the state is plain:

| Surface | Copy / behaviour |
|---|---|
| Review screen, primary button | Label `שמירת הרשימה ({n})` (tick + basis still required: the attestation is recorded now). Under it, instead of the "what happens" list: `הרשימה תישמר. ההזמנות יישלחו אחרי אישור. עד אז אף אחד מהם לא יקבל מייל.` |
| After the click (progress route, card D variant 2) | Title `הרשימה נשמרה`. Body: `{n} כתובות מוכנות · {m} לא נוספו. ההזמנות יישלחו אחרי אישור. עד אז אף אחד מהם לא יקבל מייל. הסטטוס יוצג כאן ובבית.` Actions `מעבר לנרשמים`, and `לכתיבת דיוור` disabled with the reason `ייפתח כשמישהו יאשר`. |
| Checklist step ① | **Done** (list ready). Subtext `{n} נשמרו · הזמנות יישלחו אחרי אישור`. |
| Subscribers screen | Banner: `יש רשימה שמורה של {n} כתובות. ההזמנות יישלחו אחרי אישור.` No `ממתין לאישור` countdown starts before an invitation is actually sent (the TTL runs from the paced send time). |
| Manual add dialog (§5.5 / 11 §2.2) | **Refused up front, nothing saved.** The preview answers `commitAvailable:false` with the reason, and the dialog shows only `הכתובת לא נוספה.` plus what unblocks it, with no tick, no basis and no save button: flag off `הוספת כתובת בודדת עדיין לא זמינה. אפשר להעלות קובץ או להדביק רשימה במקום.`; no billing account `עדיין אין חשבון חיוב פעיל. הוספה תתאפשר אחרי שהחשבון יוגדר.`; billing inactive `החשבון לא פעיל כרגע. הוספה תתאפשר אחרי שמצב החשבון יוסדר.`; trial under review `החשבון עדיין בבדיקה. הוספה תתאפשר לאחר אישור החשבון.`; over capacity `התוכנית שלכם מאפשרת עד {cap} נרשמים, ואין בה מקום לכתובת נוספת. אפשר לעבור לתוכנית גדולה יותר.` With commit off the dialog opens on this message and spends no preview. A 409 on the add itself (state changed in between) shows the same sentences. The button is `הוספת הכתובת` and never says save; no copy says `נשמרה` or that an invitation will be sent. **Product consequence:** in production, until counsel answers, an owner cannot add a single address at all; step ① is completed by a file or paste, or skipped. |
| Assistant | May say (past tense, no dates): `הרשימה נשמרה. ההזמנות יישלחו אחרי אישור. בינתיים אפשר להמשיך לקבוצות ולתבנית.` It must not promise a date or a reason. Hand-off card variant Import is unchanged. |
| Escape hatch | Step ① stays skippable via `דלגו — אתחיל בלי רשימה` / sharing the signup address (§2.5), so onboarding is never blocked on this state. |
| Plan capacity (decision O4) | If the list exceeds the plan's capacity (trial: 500), the review button is disabled with `התוכנית שלכם מאפשרת עד {cap} נרשמים. בקובץ יש {n}. אפשר להוציא שורות מהייבוא או לעבור לתוכנית גדולה יותר.  [לצפייה בתוכניות]`. |

**Retention of a held list (N6, decision from `20 §2.6`).** A reviewed list is kept 30 days (`readyTtlDays`; `{ready_expires_at}` is shown). Copy:
- Review result and card D variant 2: add `הרשימה שמורה עד {ready_expires_at}. אם ההזמנות לא יישלחו עד אז, היא תימחק.`
- Subscribers banner: `יש רשימה שמורה של {n} כתובות עד {ready_expires_at}. ההזמנות יישלחו אחרי אישור.`
- **Purge notice to the owner** (Home action strip and a notice in the assistant panel; raised by the purge job): `הרשימה השמורה ({n} כתובות) נמחקה כי ההזמנות לא נשלחו בתוך {days} ימים. לא נשלח אליהם דבר. אפשר להעלות את הרשימה שוב.  [העלאת רשימה]`. Checklist step ① then shows `פג תוקף` and reopens (§3 table).
- A trial tenant's list also waits on the operator's first-broadcast approval, which is per tenant, not per broadcast; the copy says only `אחרי אישור`. The operator is alerted when a list is ready and waiting.

### 7.8 Import halted — what the owner sees (decision B1)

Triggers (one rule, decision N2; the numbers live in `20 §2.7` and `§8`, not here): declines (`לא ביקשתי` or an unsubscribe word) plus complaints reach **at least 3 events and more than 0.3% of the import's sent invitations**, or hard bounces exceed **3%** once 30 invitations have been sent. A single reply never halts a small import. Sending stops for that import, the owner is notified, the operator is alerted. Rendered as a warning strip on the progress view, the import card (card D variant 3) and a Home action strip. **Warm, no individual is ever named, never red.**

| Reason | Title | Body |
|---|---|---|
| Declines / complaints | `שליחת ההזמנות נעצרה` | `חלק גדול מהאנשים בקובץ השיבו שהם לא ביקשו להיות ברשימה, ולכן עצרנו את ייבוא הזה, כדי להגן עליהם ועליכם. ההזמנות שכבר נשלחו נשארות, ולא יישלחו עוד. מי שהשיב "לא ביקשתי" לא ייפנו אליו שוב. הצוות שלנו קיבל התראה. לפני כל ייבוא נוסף — ודאו שהאנשים ביקשו לקבל מכם מיילים.` |
| Hard bounces | `שליחת ההזמנות נעצרה זמנית` | `שיעור גבוה של כתובות שחזרו. עצרנו את הייבוא הזה כדי להגן על יכולת השליחה שלכם. ההזמנות שכבר נשלחו נשארות, ולא יישלחו עוד. הצוות שלנו קיבל התראה.` |

Actions: `מעבר לנרשמים` only. No `resume` button (the operator decides). The assistant, if asked, says only: `הייבוא הזה נעצר. הפרטים בכרטיס.`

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
שם הקבוצה  [ ____________ ]     (1–40 תווים; UX decision, **[ARCH]** align `20` from 60)
                         [ ביטול ]  [ יצירה ]
```
Errors: `כבר יש קבוצה בשם הזה.` · `השם הזה שמור למערכת.` (the reserved words `כל הנרשמים` and `כולם` are matched as whole words, so `כללי` or `כלים` stay allowed; a group can never pass for the "everyone" option, including groups the assistant names. A file column value that hits a reserved word is flagged **in the review groups panel**: `השם הזה שמור — בחרו שם אחר`, and that group cannot be ticked until renamed) · `כתבו שם לקבוצה.` · `השם ארוך מדי (עד 40 תווים).`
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
- **≥1 owner-saved group exists →** the recipients area becomes a required choice, **with no preselected default**:
  ```
  למי לשלוח?
  ( ) כל הנרשמים הפעילים — 128
  ( ) קבוצה: [ בחרו קבוצה ▾ ]
  ```
  Dropdown rows: `קבוצה: ‎{name}‎ — {active} פעילים` (disabled when 0: `קבוצה: ‎{name}‎ — אין פעילים`); the `קבוצה:` prefix is always rendered.
  `שליחה` stays disabled until a choice is made: helper `בחרו למי לשלוח.`
  *Rationale for no default:* with groups, "send to everyone" becomes a mistake with real legal and social cost; one deliberate click is cheaper than one wrong send. When the draft was started from a group's page (`[כתיבת דיוור לקבוצה]`), that group is preselected and shown.
- **Server rule (M6):** the audience is an explicit server field (`all` | `group`). With ≥ 1 **owner-saved** group (an unsaved assistant group does not count) and no choice, the server refuses (`audience_unchosen`); an old tab or an assistant-created draft can never mean "everyone" by omission. Fallback copy if it ever arrives: `לא נבחר למי לשלוח. לא נשלח כלום.`
- **The send modal locks the draft (decision B4).** Pressing `שליחה` opens the confirmation modal and **locks the draft version** the modal rendered. The modal states it (fs-200, `--text-secondary`, above the buttons): `הטיוטה נעולה בזמן הבדיקה. העוזר לא יכול לשנות אותה עד שתסגרו את המסך הזה.` The confirm click carries the **digest** of exactly what the modal showed (subject, body, audience). If the digest no longer matches (edited in another tab, or any change), the send is refused: `התוכן השתנה מאז שפתחתם את המסך הזה. לא נשלח כלום.  [חזרה לטיוטה]`. An assistant turn that finishes while the modal is open cannot write to the draft; its message says `הטיוטה הייתה נעולה, ולכן לא שיניתי אותה.` (the app, not the model, appends the outcome line, §4.5). Closing the modal releases the lock.
- The send-confirmation modal (11 §2.4) changes its first row: `נמענים   קבוצת "לקוחות" — 80 נרשמים פעילים` and its `לא ייכללו` row is unchanged plus `{k} בקבוצה שעדיין ממתינים לאישור`.
- Group with 0 active at send time: `אין בקבוצה הזו נרשמים פעילים, ולכן אין למי לשלוח.`
- The broadcast report and list show the audience: `נשלח אל: קבוצת "לקוחות"`.
- Group deleted after draft saved: `הקבוצה שבחרתם נמחקה. בחרו למי לשלוח.`

---

### 8.6 A broadcast paused at send time: review again and send (gate fixes S-1, S-2, S-3; gates 76/77)
*As built in `apps/web`; every string below is `[new copy]` in `he.pausedBroadcast` / `he.composerFt2` / `he.groups`. One reader, `pauseView` in `lib/ft2.ts`, produces the label, the "can it continue" verdict and both counts for every screen that speaks about a pause.*
- **Where the owner sees it.** `/broadcasts`: the paused strip (`דיוור הושהה`) lists each paused row as subject, reason sentence, how many already received it, and, for a pause the owner can continue, a secondary button: `בדיקה ושליחה מחדש` (an audience pause) or `המשך שליחה אל {n} הנותרים` (an `owner_inactive` pause, see below). It opens `/broadcasts/new?draft=<id>`. Nothing is cancelled and nothing is re-created.
- **What can be continued (S-1, M-A).** The server says (`resumable`). Without that field the UI falls back to the four audience reasons only: `audience_changed`, `audience_empty`, `audience_group_unusable`, `audience_unchosen`. `owner_inactive` is continuable once the owner is active again; until then the row shows `אחרי שהחשבון יופעל אפשר להמשיך לשלוח אל {n} הנותרים. מי שכבר קיבל לא יקבל שוב.` and no button. `operator` and `unrecorded` are never continuable from here. The UI never infers a reason from a missing one.
- **`owner_inactive` continues the SAME list (M-A).** The recipients were materialised before the pause, so the composer opens with the audience picker disabled and the send modal hides it. Resuming goes through review and sends only to the people who are left; consent is re-checked at claim as before. No copy on a pause ever advises writing the broadcast again to the same people: that would mail those who already have it.
- **"Already received" is one number (P2-m4).** The same definition as the pause email: sent, delivered, bounced and complained (the server's `alreadyReceived`, or the sum of those four outcomes until it ships). `{n} אנשים כבר קיבלו אותו.` / `אדם אחד כבר קיבל אותו.`; `עוד לא נשלח כלום.` only when it is exactly 0. No reason sentence says "nothing was sent": a pause can come in the middle of a send.
- **Resume steps.** Composer opens on the paused draft: warn strip (`הדיוור הזה הושהה.` + reason + count + either `בחרו למי לשלוח אם צריך, בדקו שוב ואז שלחו. את הטקסט כבר בדקתם, והוא לא משתנה.` for an audience pause, or `הנמענים נשארים כפי שהיו, ומי שכבר קיבל לא יקבל שוב. בדקו שוב ואז המשיכו לשלוח.` for `owner_inactive`). Subject and body are read-only; for an audience pause only the audience can change (PATCH carries the audience alone). `שליחה` opens the normal send modal: fresh review, fresh `contentDigest`, lock, schedule.
- **A pause that cannot continue.** `אי אפשר להמשיך את הדיוור הזה מכאן. אם לא ברור למה, פנו אלינו.` and, only when someone already received it, ` אל תכתבו אותו מחדש לאותם נמענים: מי שכבר קיבל אותו יקבל אותו שוב.` `שליחה` stays disabled with that sentence as its reason.
- **Reason sentences.** `audience_changed` חברי הקבוצה השתנו אחרי שתזמנתם. · `audience_empty` אין בקבוצה נרשמים פעילים. · `audience_group_unusable` הקבוצה נמחקה, הועברה לארכיון או שלא נשמרה. · `audience_unchosen` לא נבחר למי לשלוח ברגע השליחה. · `owner_inactive` החשבון אינו פעיל ברגע השליחה. · `operator` הדיוור הופסק על ידי צוות Swenlly. · `unrecorded` and any code the screen does not know: הדיוור הזה הושהה, ואין לנו רישום של הסיבה. **Only `operator` ever names our team**, and only because staff really placed that hold.
- **Deleting a group that drafts target (S-3).** The delete confirmation adds `מספר הטיוטות שמכוונות לקבוצה הזאת: {n}. אחרי המחיקה הן לא יישלחו לאף אחד עד שתבחרו בהן למי לשלוח. הן לא יעברו לכל הנרשמים.` (count when the API supplies it; otherwise `טיוטות שמכוונות לקבוצה הזאת לא יעברו לכל הנרשמים. הן יחכו עד שתבחרו בהן למי לשלוח.`). After the delete the toast reports `draftsCleared` (`הקבוצה נמחקה. מספר הטיוטות שהיו מכוונות אליה: {n}…`). A draft whose group is gone has **no audience**: the composer shows `הקבוצה שבחרתם נמחקה. בחרו שוב למי לשלוח…` and the picker is required even if no group is left; never silently "all". A group a scheduled or sent broadcast used cannot be deleted: `דיוור שתוזמן או נשלח אל הקבוצה "{name}" משאיר אותה בהיסטוריה, ולכן אי אפשר למחוק אותה.` (a scheduled one is described as scheduled, not as sent).
- **Locked draft: the composer is read-only.** While a send lock is held the composer shows a warn strip (`הטיוטה נעולה, ואי אפשר לערוך אותה. כדי לערוך שוב, לחצו "ביטול נעילה".`) with `ביטול נעילה`. Subject, body and the audience picker are read-only and `הוספת קובץ` is disabled (`הטיוטה נעולה. כדי לערוך, לחצו "ביטול נעילה".`); the only way out is `ביטול נעילה`, which calls `DELETE /api/broadcasts/:id/send-lock` (idempotent 200) and makes the composer editable again. The send modal's own lock line (`הטיוטה נעולה בזמן הבדיקה. העוזר לא יכול לשנות אותה עד שתסגרו את המסך הזה.`) is shown **only when the assistant is enabled for the account**; before Phase 4 it is not rendered.
- **The `[פרסומת]` label in template copy (m-1).** The template editor's subject help reads `בדיוור שייכתב מהתבנית הזו יתווסף בתחילת הנושא הסימון [פרסומת].` and appears only while the account's label setting is on, so the sentence is true whenever it is shown. A template that already contains the label is refused with `הסימון [פרסומת] מתווסף אוטומטית לנושא של דיוור…`.
- **Sender-line guidance on every template editor (m-4).** `עוד לא הוגדרו פרטי השולח` shows on a new template and on an existing one, until the sender line is set.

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
  (Decision P2-2: a template never carries a file block. The API REFUSES a body with one (`400 template_has_file_block`, with the block count), so the frontend removes the blocks BEFORE saving and shows this notice naming what was removed. Nothing is ever dropped silently, by the client or the server.)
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
- Multiple verified addresses → a small popover `לשלוח אל: ( ) a@… ( ) b@…  [שליחה]`; the choice travels as a `verifiedAddressId`, never an address string (AI-4). From the assistant's card the same popover appears; the assistant cannot pick an address in chat. One → no choice, the address is named on the button's confirmation.
- **One test mechanism.** `/api/test-sends` (`sendOwnerTest`, this section) is the setup step ④ and the editor/composer/template/assistant test. The existing Home self-test (L2, `/api/self-test`) is a different, permanent thing: the owner mails *in* and watches the pipeline narrate. It stays, keeps its name (`שלחו לעצמכם מייל בדיקה` on Home), and does **not** complete step ④.
- **Always allowed, even with blocking lint** — it can only reach the owner and is how they see what the lint is warning about. The result card lists the lint state beside it.
- The test email's subject is prefixed `בדיקה: ` (not bracketed: brackets flip in mixed-direction subjects) and the body's first line reads `זו הודעת בדיקה — נשלחה רק אליכם.`
- After sending (inline, no modal):
  ```
  ┌ מהמערכת ──────────────────────────────────────┐
  │ נשלח מייל בדיקה אל ‎you@gmail.com‎ ב-14:32.    │
  │ אם הוא לא מופיע בתוך כמה דקות — בדקו בספאם.   │
  │ הגיע?   [ הגיע ]   [ לא הגיע ]                │
  └───────────────────────────────────────────────┘
  ```
  - `הגיע` → ✔ and completes setup step ④: it **stores** `test_confirmed_at`, through an owner-only route (the assistant cannot call it and a typed `הגיע` is ignored). We cannot know delivery — no tracking pixels, by design — so the owner's click is the evidence. A sent test that sat in spam is therefore never shown as ✔ until the owner says it arrived (§13 F4).
  - `לא הגיע` → `בדקו את תיקיית הספאם ואת הכתובת. אם אין — [שליחה שוב]. אם גם זה לא עוזר: הכתובת לא אומתה? [הכתובות שלי]`
- **States:** unverified address → button disabled with `כדי לשלוח בדיקה, אמתו קודם את הכתובת שלכם.  [שליחת קוד אימות]` · rate limit (5 per hour **and** 10 per day, decision R3, as in `20`) → `שלחתם כמה בדיקות. אפשר שוב בעוד {n} דקות.` / day limit: `הגעתם למספר הבדיקות להיום. אפשר שוב מחר.` · send failed → `מייל הבדיקה לא נשלח. לא יצא כלום.  [נסו שוב]` · empty content → `אין מה לשלוח — כתבו קודם את התוכן.`
- Setup step ④ with no template: the test sends a built-in neutral text (`זהו מייל בדיקה מ-Swenlly. כך ייראה דיוור שלכם: השם שלכם כשולח, ובתחתית — שורת ההסרה.`) so the owner still sees *their sender name and footer*, which is the real thing being verified.

---

## 10. Setup journey end-to-end (happy path, AI mode)

| # | Owner | System |
|---|---|---|
| 1 | Logs in (code) | `/start`; fixed intro + card A |
| 2 | Uploads a CSV | Card B narration → mapping (auto-detected) → owner confirms mapping |
| 3 | Presses `בדיקה ואישור` | `/subscribers/import/:id` review; owner reads, excludes nothing |
| 4 | Ticks, chooses the consent basis (and a note if "אחר"), presses `ייבוא 197 נרשמים` (in production while invitations are held: `שמירת הרשימה (197)`, §7.7) | Records PENDING + audit and starts paced invitations (or, held, saves the list); step ① ✔ (list ready) |
| 5 | Returns to chat (back arrow) | Card D live; assistant: `הבקשות יוצאות בהדרגה. נעבור לקבוצות? אפשר גם לדלג.` |
| 6 | Presses `דלגו` | ② dashed ring + `דולג` |
| 7 | Asks "תכתוב לי נוסח ברכה לחג" | Assistant drafts → card F (template draft, lint ✔) + card G (Undo) |
| 8 | `שמירה` (the owner's click; the assistant's draft alone does not complete ③) | ③ ✔ |
| 9 | `שליחת בדיקה אליי` → `הגיע` (stored owner event) | ④ ✔; toast `ההגדרה הושלמה…` |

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
| Assistant reply fails output validation (AI-3 fail-closed) | `לא הצלחנו להציג את התשובה. {outcome}  [נסו שוב]` (outcome line from the turn's event log, §4.5) |
| Assistant tool failed (e.g. group creation conflict) | The app maps the closed error code to fixed copy, e.g. `לא הצלחתי ליצור את הקבוצה — כבר יש קבוצה בשם הזה.` (past tense, neutral). Raw database or driver text is never shown, stored or sent to the model. |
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
- One primary action per card; every error names *what did and did not happen*, read from the record (`לא נוסף אף נרשם` for imports; the §4.5 outcome line for the assistant), before anything else — the same rule as 11 §5.2's `לא יצאה אף הודעה`.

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

**Status after fix round 1:** F1 resolved by founder F-A (one tick + a required basis per file, §7.3). F5 stands, and §7.7 adds the held state. F6 resolved by decision M1 (trial and first-24h cap at or above the setup cost, §4.5). F4 is implemented as a stored owner event (§9.5). F7 instrumentation stays a requirement (§15).

---

## 14. Questions for the founder (status after fix round 1)

Answered or decided (see `24`): **Q2** yes, and stronger: a required basis from a closed list (F-A). **Q4** upgrade prompt where an upgrade exists, otherwise "back tomorrow" (F-B, M1). **Q1** deferred to counsel; production keeps commit off (F-D, O15), and the owner sees the held state (§7.7). **Q3** adopted in full (M11): provider, country, 90 days, off-switch. **Q5, Q6, Q7** accepted (O12, O6, O13). Nothing in this document is waiting on the founder, except the open item at the end of §7.7 (how long a saved-but-held list is kept).

Original questions, kept for the record:

1. **Q1 (legal, blocks launch not build):** the exact first-contact text to *imported* addresses. The review screen currently says "מייל אחד שמבקש להשיב כן" and links to the verbatim text. If the advisor says it may not be an ad-like confirmation, the whole post-import promise (§7.3–7.4) changes.
2. **Q2:** do you approve the added required field "איך הם הסכימו?" next to the tick (F1)?
3. **Q3:** Amendment 13 notice for chat text — is the `מה העוזר רואה?` paragraph (§4.4) acceptable as the disclosure, or does the advisor want a click-through acknowledgement on first use?
4. **Q4:** cost cap: what happens at the cap — pure wait-until-tomorrow (as designed), or an upgrade prompt? And the first-24-hours exemption (F6)?
5. **Q5:** may unmapped columns (e.g. city, phone) be *discarded* at import (as designed, §7.2), or do you want to keep extra fields later for personalisation? Discarding is the safe default.
6. **Q6:** group membership as a **fixed set** (rules applied once, preview first) rather than live rules — OK? (§8.1)
7. **Q7:** the composer's group choice has **no default** when groups exist (§8.5). Accept the one extra click as the price of not mis-sending?

**Defaults I applied without asking (a senior designer's calls):** upload expiry 72 hours (decision M12; was 7 days) · test mail allowed even with blocking lint · no streaming of assistant replies · no template placeholders in v1 · groups/templates as sub-toggles rather than nav items · bubble bottom-left (inline-end) in RTL.

---

## 15. Hand-off notes

- **frontend-engineer:** every card is a pure view over a server record; none may hold state that only the chat knows. Test: with the assistant endpoint at 503, every card button works. Reuse `interpolate()` slots for all counts; add plural helpers. New `he.ts` namespaces: `assistant`, `setup`, `importFlow`, `groups`, `templates`, `testMail`. The review table must not appear in any request body sent to the assistant endpoint.
- **backend-engineer [BE]:** the setup state derived per §3 (stored: `last_mode`, `skipped_steps`, `dismissed_at`, `test_confirmed_at`, `templates.owner_saved_at`); import states per `20 §2.6` (UX copy is keyed on those, not on a parallel enum); idempotent confirm bound to the review digest; staged-list expiry job (`IMPORT_STAGED_TTL_HOURS`=72, file deleted right after parse); held-invitations state (§7.7) and halted state (§7.8); `import_invite` template and reply handling (§7.5); first-session mode and completion-by-mode instrumentation (F7, `43` Phase 5); AI allowance per plan with daily reset at 00:00 Asia/Jerusalem from the injected clock (§4.5); owner off-switch (§4.6); unmapped-column discard; rows carry `row_no` and a reason code from the closed set in §7.3; send-pace estimate (optional) for the progress card; group counts split active/pending; lint reused for template save; test-send rate limit 5/h and `owner-verified-addresses only`.
- **software-architect [ARCH]:** confirm (a) unmapped columns discarded, (b) retention of held uploads/pastes, (c) the stored conversation is the *placeholder-rewritten* text only, (d) the paste-tab input never shares an endpoint or log with the chat endpoint.
- **ui-visual-designer:** see C4/C5. The one thing that must feel great: **the first minute on `/start`** — a calm page, one sentence of welcome, one obvious card, and a `הגדרה ידנית` button the owner can always see.

---

## 13.3 Visual-spec conflicts C1–C12 (`23 §13`), accepted

This document follows `23` on all twelve. Accepting them here closes them; `23` stays as written.

| # | Accepted resolution (this doc updated where it said otherwise) |
|---|---|
| C1 | `ⓘ` becomes the text button `מה העוזר רואה?` (§4.2, §4.4, §5.4). |
| C2 | "Pill" is a name only: a 6px-radius labelled rectangle. |
| C3 | Skipped is a dashed ring + the word `דולג`, not `⤼` (§2.3, §10). |
| C4 | Send button 44px minimum inside the assistant. |
| C5 | Cards read `[primary][secondary]`; modals and the import footer keep `[secondary][primary]`. |
| C6 | Card C's 5-row preview appears only in containers ≥ 480px (so not in the 400px panel). |
| C7 | `הגיע` / `לא הגיע` are two equal secondary buttons. |
| C8 | Zero-count filter chips are not rendered (§7.3). |
| C9 | In the templates list, test and delete live in `⋯`. |
| C10 | Group-add Undo lasts 10s and pauses on hover/focus-within. |
| C11 | The placeholder chip shows the words with a border, no literal brackets. |
| C12 | The panel sits 8px above the still-visible pill. |

### 13.4 Hebrew register review (Minor 11, decision F-C)

All fixed UI copy in this document and the 7 `[new copy]` strings in `23` need a Haredi-register review before the Phase 5 design gate, not only the prompt and golden set. The `import_invite` draft (§7.5) and the existing-customers conditions (§7.3) are additionally "final after counsel". Copy here keeps plural "אתם", impersonal or past-tense assistant forms, no "בינה מלאכותית" beyond the disclosure, and no marketing tone in any system email.

---

## 16. Fix round 1 changelog (design-gate PASS-WITH-FIXES; decisions in `24`, critic in `docs/review/60`)

**Blockers**
- **B1** New purely transactional `import_invite` email, draft Hebrew copy, "final after counsel" (§7.5). Reply `כן` joins; `לא ביקשתי` or silence ends it; sent once ever; no clarification mail to imported people. Owner-facing: false-attestation, bounce and complaint halts with warm, individual-free copy (§7.8); `ביקשו לא להיות ברשימה` count in progress (§7.4); first wave of 100 stated; the rows folded into `הוסרו בעבר` (§7.3). Pacing numbers are the advisor's, as decided.
- **B2** One enum `paper_form | existing_customers | event_signup | other` (+ note, required for `other`), one required choice per file plus the single tick; `existing_customers` shows the three 30A(c) conditions as helper text; line `הסכמה בעל פה, בלי תיעוד בכתב, לא מספיקה`; no `verbal`, no per-row column (§7.3). The legacy manual-add "בעל פה" option (`11 §2.2`) is withdrawn for the same reason (**[ARCH/FE]** apply in the manual-add dialog). Visual spec §6.3 updated.
- **B4** Send modal locks the draft and shows it; confirm carries a content digest; mismatch refused (`התוכן השתנה…`); the assistant cannot change a locked draft and the app says so; the assistant never edits owner-saved templates, it makes a new draft copy (§5.2F, §6, §8.5). Explicit audience server rule (M6).
- B3 is architecture-only (no UX change).

**Majors**
- **M1** Cost-cap variants table: upgrade prompt when a higher plan exists or on trial; "back tomorrow" for top plan and platform cap; monthly cap; reset 00:00 Asia/Jerusalem from the injected clock; trial/first-24h cap at least the setup cost (§4.5).
- **M2** Held state (§7.7): `שמירת הרשימה`, "saved; invitations go out after approval", same for manual add, same copy for the trial-review refusal (which now applies at commit only); step ① completes on **list ready**; skippable (§2.3, §2.5); plan-capacity state. 
- **M3, M4, M5, M6(server), M10** architecture-side; UX effects: owner bubble waits for the gated text (§4.5); tool-error copy from fixed codes (§11.2).
- **M7** groups schema in Phase 1a: noted in §7.3.
- **M8** One setup-state definition (§3, §2.3): `הגיע` is a stored owner event (§9.5); ③ needs the owner's save; ① = list ready.
- **M9** Copy states only what is true: outcome line built from the turn's event log; `עצירה` calls cancel and shows `עוצרים…`; one running turn per conversation (second tab shows a read-only note); `לא בוצעה שום פעולה` removed from assistant copy (§4.5, §11.2, §12; visual §4.4).
- **M11** Owner off-switch in Settings → `העוזר` (§4.6); disclosure naming OpenAI, processing outside Israel, the provider's up-to-30-day retention and our 90 days in the first message, the notice and the settings (§2.4, §4.4).
- **M12** Upload deleted right after reading; parsed list kept `{ttl}` (72 h) from config; all "7 ימים" copy replaced (§2.6, §5.2C, §5.5, §7.1, §7.6; visual §5.2C).

**Minors (all applied unless noted)**
- 3: Home self-test (L2) and `sendOwnerTest` are distinct; only the latter drives step ④ (§9.5). 4: `verifiedAddressId`; 5/hour **and** 10/day; subject prefix `בדיקה: `, no brackets (§9.5).
- 5 one-line decisions: group name **40** and chat **2,000** (UX; architect aligns `20` from 60 and 4,000; **disagreement to confirm**), import state enums defer to `20 §2.6` (§15), read tool: group and template names are `OwnerAuthoredText` (§3), assistant cannot rename groups (removed from §6; card E rename is the owner's), join-rule select removed from card E (§5.2E), templates never carry a file block (§9.2; architect aligns `20 §4`).
- 6 XLSX copy follows the flag (`{fileKinds}`, §5.2A, §7.1, §7.6). 7 note kept with consent-record retention and warned off names (§7.3). 9 owner bubble (§4.5). 10 reserved group names + `קבוצה:` prefix (§8.3, §8.5). 11 register review (§13.4). 12 instrumentation in the hand-off (§15).
- 1, 2, 8: architecture/test items, not UX; no disagreement.
- Withdrawn as stated: F-A/F6/F1 flags are closed (§13.2 status line); §14 questions answered.

**Open for the founder / architect**
- **[Closed in round 2: 30 days, §7.7]** How long a saved-but-held list is kept while counsel has not answered (§7.7); the 72h limit cannot honestly apply to a reviewed list. UX copy uses `{hold}`.
- With commit off, does saving the list also record the consent attestation now (as designed here), or only at release? Designed as "now"; **[ARCH]** confirm.

---

## 17. Fix round 2 changelog (re-check `docs/review/61`; decisions in `24`)

- **N1** Imported-person replies, unsubscribe words included, never produce a mail; `הצטרפות` instead of `כן` is silently ignored; quarantined objections suppress on release but never confirm (§7.5).
- **N2** One halt rule: declines + complaints ≥ 3 and > 0.3% of sent invitations; hard bounces > 3% once 30 are sent. The earlier 2% text is removed; numbers live in `20 §2.7/§8` (§7.8).
- **N3** `כתובת אחת` is the one-row import dialog with the four-option basis enum and no verbal option; the e2e check is named (§5.2A). `11 §2.2` already carries the superseded note.
- **N5** `20 §5` quoted verbatim in §3; §2.3 reduced to copy. Withdrawn from my round-1 text: step ④ not skippable, step ① skippable only in some cases.
- **N6** Held-list retention copy (`{ready_expires_at}`, 30 days), owner purge notice, `פג תוקף` on step ①, and the operator alert for waiting trial lists (§2.3, §7.7). The round-1 open question is closed.
- **N13** The assistant cannot rename groups (UX is the stricter side; arch to drop the tool and grant). **N14** test sends 5/hour and 10/day (corrected from 20 by decision R3). **N15** neutral reason for any decline or platform block, no cross-tenant oracle (§7.3). **N17** reserved words matched as whole words; flagged at review (§8.3). **N18** revert button dropped. **N9** UX: the 409 carries the turn id; orphaned turns clear themselves (§4.5). **M6 drift** the explicit-audience rule counts owner-saved groups only (§8.5).
- N4, N7, N8, N10, N11, N12, N16, N19 (system side), N20 are architecture or test items: no UX change beyond the above; no disagreement.

## 18. Provider change changelog (founder decision F-E: OpenAI; binding wording in `22` addendum B.3)

- Every disclosure that named Anthropic and "ארה״ב" now names OpenAI and says the processing is outside Israel (§2.4 opening turn, §4.4 notice, §4.6 settings, M11 traceability). The three required elements remain: software not human, provider and where, retention plus the off-switch. New: the provider may keep the text "up to 30 days" (abuse prevention) until ZDR/MAM is approved and recorded; our own retention stays 90 days; recipient details are never sent.
- All new Hebrew is marked `[new copy]` for the Haredi-register review (§13.4). The marker is a review note, not UI text.
- **After ZDR/MAM approval** the 30-day clause is dropped, and only when `ASSISTANT_PROVIDER_ZDR=true` is set with a decisions-log entry (advisor B.3). Never claim "not retained" before then. The copy must be config-selected, not hard-coded.
- **Critic `71` fix round (changelog).** Manual add is refused up front when commit is unavailable (flag off, no billing account, billing inactive, trial under review, over capacity): no attestation step, no save button, copy says the address was not added and what unblocks it (§7.7, §5.2A, §5.5 one-address card). Pasted rows are numbered as pasted, blank lines counted, and a duplicate says `בשורה {k} של מה שהדבקתם`. All new Hebrew is `[new copy]`.

## 19. Phase 5 deltas - product-design (as-built API states)

**Owner:** ui-visual-designer (written for product-designer sign-off) · **Date:** 2026-12-19 · **Visual spec, tokens, a11y and the copy table:** `23 §15` (string IDs `P5-nn` below are rows of `23 §15.10`, all **[new copy - pending F-C register review]**). Voice rules §0.1/§0.2 apply unchanged; no new card types; no new vocabulary beyond the words in that table.

Phase 4 built the backend and exposed states that §2.6, §4.5, §5.5 and §11.2 did not cover. This section changes **flow and wording only where the as-built API forces it**; each change is marked and the conflicting text is named.

### 19.1 Diverted owner message (supersedes §5.5's chip and system line)

- **Flow.** The owner pastes or types an address/phone/ID. The server stores **no text** (only how many non-blank lines were not kept), never calls the model, and answers with the fixed assistant reply (§5.5's text, quoted by the API) and, if an address was found, the import card.
- **What the owner sees, in order:** their message as a **withheld marker** `אתם` -> `P5-01`, then the count line (`שורה אחת לא נשמרה.` / `שתי שורות לא נשמרו.` / `{n} שורות לא נשמרו.`, `P5-02`; omitted if the count is unknown); then the import card (when addresses were found); then the assistant's fixed reply. Phone/ID-only: marker, then `מספרי טלפון ומספרים מזהים לא נשמרים כאן…` (API string), no card.
- **Why the wording does not say "lines with contact details were removed":** the count is of all lines the owner sent, so that sentence would be untrue. The marker says what is certain: the message is not shown and not kept, because it held personal details.
- **Not an error:** no warning tint, no retry, no alert. The marker explains why nothing is shown; the assistant's reply tells the owner what to do.
- **Replaces** from §5.5: the inline chips `[התקבלו 3 כתובות]` and the app line `זיהינו 3 כתובות בהודעה שלכם…` (the API does not carry an address count; the card shows it). Edge cases in §5.5 (own address, >{max}, one address) are unchanged **except** that they now apply to the import card and its API answer, not to a chip.
- **Survives reload** identically (the marker is stored). The textarea is cleared the moment the server says the message was diverted.

### 19.2 Restarted conversation

- **Trigger.** A reply the safety check could not allow to be displayed (`egress_blocked`). The server archives the conversation and starts a new one on the next message.
- **What the owner sees now:** the log stays as it is (cards still work); below it a warning-tint row `P5-03` (`לא הצלחנו להציג את התשובה, ולכן נפתחה שיחה חדשה. אפשר להמשיך לכתוב כאן.`) and `P5-04` (`העוזר לא יזכור את מה שנכתב עד כאן. מה שהכנתם — קבוצות, תבניות, רשימות — נשאר.`), then a divider `התחילה שיחה חדשה` (`P5-05`). No retry button: the owner retypes in the new conversation.
- **After reload:** the old conversation is not shown (the server returns an empty conversation). Within the same tab the divider and `P5-04` show once on the empty log, until the owner's next message; after that the plain empty state of §11.1. **Open for the product-designer:** whether that one-shot reminder is wanted (it is my addition).
- Fits §11.2 "could not display the answer" (this is its only variant that ends the conversation).

### 19.3 A second turn already running (`409 turn_in_progress`)

Not an error. The app **joins** the running turn: it shows the other window's message, the thinking row and `עצירה`, disables send with the existing sentence `העוזר עונה כרגע בחלון אחר. אפשר להמשיך כשהוא יסיים.` and **keeps whatever the owner typed**. When the turn ends, send is enabled again and the line `P5-06` says the typed message is still there; **nothing is ever sent automatically.** The new-conversation action during a running turn is refused with `P5-07`.

### 19.4 Message length

Limit 2,000 characters (server value; `/config` should expose it, `23 §15.9` X3), counted as the server counts. A counter appears from 90% (`נותרו {n} תווים`; `נותר תו אחד` / `נותרו שני תווים` for the last two); over the limit: `חרגתם ב-{k} תווים` plus the existing sentence `ההודעה ארוכה מדי. קצרו אותה או חלקו לשתיים.`, and send is disabled with that as its reason. **Text is never cut and never cleared**, including after a server 400.

### 19.5 Turn lifecycle and the full code map

The app follows a turn by polling about once a second, even with the panel closed. Mid-turn, **cards appear as they are prepared**; "done by the assistant" cards and the checklist update from the stored result. `עצירה` is offered after 15 s (at once for a turn picked up from another window). Every terminal code now has a designed state (`23 §15.5` is the table). Additions to §4.5/§11.2:
- **Provider refusal:** `P5-12` (`העוזר לא יכול לענות על זה. אפשר לנסח אחרת, או להמשיך במסכים הרגילים.`), no retry button.
- **History too long:** handled as the restart of §15.2 of doc 23 (the server archives and writes its notice; no button; QA 93 M-1).
- **Last message unanswered** (after a reload, or an empty completed turn): `P5-14` + `נסו שוב`, which sends that message again.
- **Hourly message limit** (30 per hour; **supersedes** §4.5's "בעוד כמה שניות"): `P5-15`; send stays enabled.
- **Send failed:** `P5-16` + `נסו שוב`; the draft is untouched.
- **Cost caps:** daily/upgrade, top-plan, platform and trial copy as §4.5; **the monthly variant cannot be told apart from the daily one by the API** (open, `23 §15.9` X2).
- **Provider down:** since the API has no health flag, two consecutive provider failures within 5 minutes trigger the sticky note.
- **Outcome line:** built from the prepared things, with the nouns in `P5-10` (טיוטה / תבנית / קבוצה / ייבוא שמחכה לבדיקה); only-a-test-mail reads `נשלח מייל בדיקה אליכם. לנרשמים לא נשלח דבר.`

### 19.6 Switching mode (extends §2.6)

- `הגדרה ידנית` stays exactly as decided (P3-M1): permanent, secondary, text, every screen, never disabled. It now also **records the choice** (`PATCH /api/setup/mode`); the toast is §2.6's.
- **Way back:** on the Home checklist header, a secondary button `להמשיך עם העוזר` (`P5-17`), shown only in manual mode **and** only when the assistant is available and on. It records the choice, shows the toast `עברתם להגדרה עם העוזר. כל מה שהכנתם נשמר.` (`P5-21`) and opens the assistant panel with the stored conversation (the welcome-back line of §2.6). It does not navigate to `/start` (that screen is for the first session, §2.1).
- **Mode as words, not position:** under the checklist heading `אתם מגדירים ידנית.` / `אתם מגדירים עם העוזר.` (`P5-18`/`P5-19`). No sentence, no button, no hint of any of this when the assistant is unavailable or switched off: Home shows the plain manual checklist (§2.1).
- Failure to record the choice never blocks the owner: the panel opens or the page navigates anyway; `P5-20` appears quietly under the checklist header for the reverse button only.
- Clicking a checklist row follows the **effective** mode (§2.3); if the assistant is down at that moment the row works as its manual link.
- The panel header gets no mode control (it has four items already, §4.2).

### 19.7 Conflicts with earlier text (decisions needed; details in `23 §15.9`)

X1 card order vs the fixed reply's "הן בכרטיס שמעל" · X2 cap variants vs three codes · X3 `/config` lacks the length limit · X7 hourly vs "few seconds" · X9 §2.6 describes only the manual button. Questions: should backend swap the card/notice insert order (preferred), add `period` and `retryAfterSeconds`, and expose the limit? May the draft be kept in `sessionStorage` when it might hold a pasted address (my recommendation: clear it on any diverted answer)?
