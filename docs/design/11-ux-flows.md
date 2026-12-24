# UX Flows & Screen Specs — Swenlly System 1

**Gate:** Step 2 — Design · **Owner:** product-designer · **Date:** 2026-09-07
**Reads from:** `docs/01-prd-email-marketing.md` (authoritative), `docs/05-kickoff-brief.md`,
`docs/research/03`, `04`, `06`, `08`, `docs/lessons.md`.
**Hands to:** `ui-visual-designer` (type, color, spacing, components), `frontend-engineer`
(build), `backend-engineer` (the API shapes and behaviours this UI assumes are called out
inline as **[BE]**).

---

## 0. The design thesis

> **The product is not the automation. The product is the owner's belief that the automation
> happened.**

PRD §10 risk 3 names usability of invisible automation as the top design risk, and it is the
only risk on that list a designer can retire. Everything below is organised around one idea:
**nothing the system does may be invisible.** Every automated act produces (a) a plain-Hebrew
sentence in a feed, (b) a verbatim copy of the email we sent on the owner's behalf, and (c) a
place the owner can go to prove it to a third party.

Three constraints shape every decision:

1. **The recipient is behind a whitelist filter.** Images are stripped, most links do not
   resolve, tracking pixels never fire. Therefore: *plain text is the design system for
   email*, and **"Reply" is our only truly universal button** — it exists in every mail client,
   needs no domain, and cannot be stripped.
2. **The buyer is non-technical and Hebrew-first.** No English strings anywhere in the product
   UI. No jargon: not "DMARC", not "bounce", not "opt-in", not "token", not "webhook". Every
   technical fact must be re-expressed as a consequence the owner cares about.
3. **Consent is money.** ₪1,000 per message. Consent state must be impossible to misread —
   which means it is never encoded in colour alone, never abbreviated, and always accompanied
   by the evidence that backs it.

**Design principle that follows from #1 and is used everywhere below:**
> **Print, don't link.** Anything a recipient must act on is printed as literal text they can
> read, copy, or reply to. A hyperlink is only ever an *enhancement* layered on top of text
> that already works without it.

---

## 0.1 Alignment with the decision record

`docs/design/13-orchestrator-decisions.md` binds this design. Four of its rulings shape the
screens and the copy below, and are already reflected in them:

- **A2 — system mail gets a machine `Reply-To`.** The locked "`Reply-To` = owner" rule governs
  *broadcasts*; confirmation, welcome and file mail reply to `cust-<id>+confirm-<tok>@` /
  `+file-<tok>@`. Every template in §4 is written to that ruling.
- **A3 — allowlist-or-confirm for unknown file requesters is IN,** as the stricter reading, with
  a per-tenant `unknown_requester_policy` defaulting to `confirm`. §4.6 and §2.8 are its UI.
- **A9 — no HTTP link appears in any email we send.** This design goes one step further and
  treats a link as an enhancement even where one is technically possible (§4.0 rule 3).
- **F1 — reply-based unsubscribe is not implementable while `Reply-To` = owner.** The default
  being built is a link-free `mailto:` to `cust-<id>+unsub-<token>@`, a `List-Unsubscribe`
  header, and a one-click "mark as removed" in the dashboard. §4.8, §2.9C and §2.2 are designed
  to that default, **and** to the fact that recipients will hit Reply anyway (Concern 5).

Where this document and the decision record disagree, the decision record wins and this document
is wrong — tell me and I will fix it.

---

## 1. Information architecture & navigation

### 1.1 Shell

RTL app. Persistent **right-hand sidebar** (the RTL analogue of a left nav), collapsing to a
bottom tab bar under 768px. Six destinations, in this order (top = most used):

| # | Nav label (He) | Gloss | Purpose |
|---|---|---|---|
| 1 | **בית** | Home | "What happened?" — the activity feed + status. Landing screen. |
| 2 | **נרשמים** | Subscribers | The list, by consent status. |
| 3 | **דיוורים** | Broadcasts | Compose, and per-send delivery reports. |
| 4 | **קבצים** | Files | Upload → two buttons → who received it. |
| 5 | **יומן נכנס** | Inbound log | Everything that arrived at the tenant's addresses, incl. quarantine + the approval queue. Carries a badge count when action is needed. |
| 6 | **הגדרות** | Settings | Consent mode, sender identity, unsubscribe wording, addresses, notifications. |

**Global header (persistent, on every screen).** This is a deliberate IA choice, not chrome —
the owner's inbound address *is* their signup form, and it must never be more than zero clicks
away:

```
[ Swenlly ]        הכתובת שלך לקבלת הרשמות:  ‎cust-42+subscribe@swenlly.com  [העתקה]
                   ● המערכת מאזינה · בדיקה אחרונה לפני 2 דקות
```
- The address renders LTR inside an RTL line (see §7).
- `[העתקה]` (Copy) copies the address; a toast confirms: `הכתובת הועתקה`.
- The **heartbeat** (`המערכת מאזינה` / "the system is listening") with a last-checked
  timestamp is legibility mechanism L7 (§6). **[BE]** needs a cheap `GET /health/inbound`
  returning last successfully-processed inbound timestamp per tenant.

**Not in the nav:** analytics (doesn't exist here), automations, templates, segments. An empty
nav slot is better than a slot that leads to a stub.

### 1.2 What the owner sees first on login

**Home**, and Home's first screen-full is state-dependent:

- **Day 0 (no address verified, no subscribers):** the three-step **התחלה** checklist (§2.1.A).
- **Day 1–N with activity:** the activity feed, newest first.
- **Day 1–N with *no* activity:** the explicit-quiet card (§6, L8) — never an empty page.
- **Anything needing a decision** (quarantine anomaly, approval queue, hard bounces, failed
  send) pins to the top as an **action strip** above the feed.

### 1.3 Login — deliberately not a magic link

**Screen: כניסה.** Email address → we mail a **6-digit numeric code** → owner types it in.

Rationale: the owner is plausibly *also* behind a filter, and `swenlly.com` is not whitelisted
(`docs/lessons.md`, `research/08`). A magic *link* is exactly the artefact this market cannot
click. A 6-digit code travels in the plain-text body and is typed into whatever browser the
owner can reach. See **Concern 1** — this is a hedge, not a fix.

Code email is specified in §4.9.

---

## 2. Screen-by-screen specifications

Layout is described as ordered regions, top → bottom, RTL. Widths are relative
(`full` / `2/3` / `1/3`) so `ui-visual-designer` owns the grid.

Every spec ends with **AC:** — the acceptance criteria from PRD §7 that the screen is
responsible for making visible or verifiable.

---

### 2.1 Home — בית

The single most important screen in the product. It answers one question in one glance:
*"is the thing working, and did anything happen?"*

#### A. Region 1 (first-run only): התחלה — 3 steps

A card with three rows, each with its own live state. It removes itself permanently once all
three are complete (with an "everything is set up" toast, not a lingering banner).

```
התחלה — שלושה צעדים (2 מתוך 3 הושלמו)

✔  1. הכתובת שלכם מוכנה
       ‎cust-42+subscribe@swenlly.com                       [העתקה]
       כל מי שישלח מייל לכתובת הזו יקבל בקשת אישור, ורק אחרי שיאשר — יצטרף לרשימה.

✔  2. בדקו בעצמכם שזה עובד
       שלחו עכשיו מייל ריק מהטלפון שלכם לכתובת הזו.
       ← קיבלנו את המייל שלכם ב-14:32:07. ראו מה קרה ▾

○  3. שלחו את הדיוור הראשון
       [ כתיבת דיוור ]
```

**Step 2 is the centrepiece legibility mechanism** (L2 in §6). While the owner is on this
screen the card polls **[BE]** (`GET /inbound/recent?since=`) every 2s and, the moment their
test mail lands, replaces the waiting state with a live **pipeline trace** written as Hebrew
sentences, timestamped to the second:

```
14:32:07  קיבלנו מייל מהכתובת ‎you@gmail.com
14:32:07  אימתנו שהמייל באמת נשלח מהכתובת הזו ✔
14:32:08  זיהינו: בקשת הצטרפות
14:32:09  שלחנו בקשת אישור לכתובת ‎you@gmail.com   [הצגת המייל שנשלח]
          ← עכשיו השיבו "כן" למייל שקיבלתם, ותראו כאן את השלב הבא.
```

This turns an abstract promise into a five-second lived experience. It is also the mental
model the owner will carry for every later event, because the feed (Region 3) uses the exact
same sentence forms.

Waiting state (before the mail arrives): `מחכים למייל שלכם…` with an animated ellipsis and,
after 90 seconds, a help line: `לא הגיע? ודאו שהעתקתם את הכתובת במלואה, ונסו שוב.`

#### B. Region 2: action strip (conditional, one card per condition)

Only rendered when true. Ordered by severity. Each card = one sentence + one action.

| Condition | Card text (He) | Action |
|---|---|---|
| Quarantined inbound in last 24h | `נחסמו 3 הודעות שנראו מזויפות. לא בוצעה שום פעולה בעקבותיהן.` | `הצגה ביומן הנכנס` |
| Approval queue non-empty | `2 בקשות לקבלת קובץ ממתינות לאישור שלכם.` | `מעבר לאישורים` |
| Hard bounces since last visit | `4 כתובות הפסיקו לקבל דואר והוסרו אוטומטית מהרשימה.` | `הצגת הכתובות` |
| Broadcast partially failed | `בדיוור "עדכון חודש אלול" 12 הודעות לא נמסרו.` | `הצגת הדוח` |
| Rate limit tripped | `כתובת אחת שלחה יותר מדי בקשות ונחסמה זמנית.` | `הצגה ביומן הנכנס` |

**AC:** AC-D1, AC-I4, AC-B5.

#### C. Region 3: four counters (`full`, one row, four tiles)

Numbers only, each a link to a filtered view. Each tile has a **label**, a **number**, and a
**one-line human meaning** — never a bare metric.

```
[ 128 ]  נרשמים פעילים        מקבלים את הדיוורים שלכם
[   6 ]  ממתינים לאישור       קיבלו בקשת אישור ועדיין לא השיבו "כן". לא יקבלו דיוור.
[   4 ]  דיוורים שנשלחו       ב-30 הימים האחרונים
[  31 ]  קבצים שנשלחו         לפי בקשה במייל, ב-30 הימים האחרונים
```

The "ממתינים" tile's subtitle is doing legal work: it states AC-S4 as a promise in the UI.

Under the tiles, permanently: a **consent-mode chip** —
`מצב הרשמה: אישור כפול (מומלץ)` linking to Settings. This satisfies AC-S6's "shown in the
dashboard" requirement in the place the owner actually looks.

#### D. Region 4: the activity feed (`2/3`)

Reverse-chronological, infinite scroll, grouped by day with Hebrew day headers
(`היום`, `אתמול`, `יום שלישי, 2 בספטמבר`). Each entry is **one Hebrew sentence** with a
timestamp, an icon, and — where the system sent something — a `[הצגת המייל שנשלח]` disclosure
that expands the *verbatim* message body (L3 in §6).

Sentence templates (**[BE]**: the feed API returns a typed event, the client renders the
sentence — do not send pre-rendered prose from the server):

| Event | Sentence |
|---|---|
| `subscribe.requested` | `‎david@gmail.com ביקש להצטרף. שלחנו בקשת אישור.` |
| `subscribe.confirmed` | `‎david@gmail.com אישר והצטרף לרשימה. שלחנו מייל ברוכים הבאים.` |
| `subscribe.expired` | `בקשת ההצטרפות של ‎david@gmail.com פגה אחרי 7 ימים ללא אישור. לא נוסף לרשימה.` |
| `unsubscribe` | `‎sara@walla.co.il ביקשה להסיר את עצמה. הסרנו מיד ושלחנו אישור.` |
| `broadcast.sent` | `הדיוור "עדכון חודש אלול" נשלח ל-128 נרשמים.` |
| `broadcast.settled` | `הדיוור "עדכון חודש אלול": 124 נמסרו, 3 חזרו, 1 סומן כספאם.` |
| `file.attached` | `‎moshe@gmail.com ביקש את "מערכת שעות.pdf". שלחנו אליו כקובץ מצורף.` |
| `file.shared` | `‎moshe@gmail.com ביקש את "שיעור.mp3". שיתפנו איתו בגוגל דרייב.` |
| `file.confirm_sent` | `כתובת שאיננו מכירים ביקשה את "שיעור.mp3". שלחנו בקשת אישור לפני שליחה.` |
| `file.quarantined` | `בקשה לקובץ נחסמה: לא הצלחנו לאמת שהמייל נשלח באמת מהכתובת שהוצגה.` |
| `file.rate_limited` | `בקשה לקובץ נחסמה: יותר מדי בקשות מאותה כתובת בשעה האחרונה.` |
| `file.copy_rotated` | `"שיעור.mp3" הגיע למכסת השיתופים של גוגל. יצרנו עותק חדש אוטומטית — הנמענים לא הרגישו בכלום.` |

That last row matters: PRD §8's auto-duplication is exactly the kind of invisible machinery
that erodes trust when it surfaces as a mystery. Naming it in plain Hebrew converts a scary
event into evidence of competence.

Filter chips above the feed: `הכול · הרשמות · דיוורים · קבצים · חסימות`.

#### E. Region 5: side rail (`1/3`)

- **הכתובות שלי** — the tenant's addresses, each with `[העתקה]`:
  `cust-42+subscribe@swenlly.com` (הרשמות), `cust-42@swenlly.com` (כללי).
- **קטע להדבקה** — the ready-made Hebrew invitation block the owner pastes into WhatsApp, a
  flyer, or a footer (this is the replacement for the signup form; copy in §4.10), with
  `[העתקת הקטע]`.
- **מה נשלח בשמכם** — link to a read-only archive of every automated email the system sent for
  this tenant (L3).

**AC:** AC-D1, AC-D2, AC-S6, AC-B5, AC-I4, AC-F7 (entry point).

#### F. Empty / quiet state

If there has been no event for ≥24h, the feed area shows the **explicit-quiet card** instead
of blank space:

```
לא הגיע דבר ב-3 הימים האחרונים.
זה לא אומר שמשהו לא בסדר — המערכת מאזינה כל הזמן.
בדיקה אחרונה: היום, 09:14.

רוצים לוודא? [ שלחו לעצמכם מייל בדיקה ]
```
`שלחו לעצמכם מייל בדיקה` re-opens the Step-2 self-test at any time — **the self-test is a
permanent feature, not onboarding scaffolding.**

---

### 2.2 Subscribers — נרשמים

#### Layout

1. **Header:** `נרשמים` + consent-mode chip + `[ייצוא CSV]`.
2. **Status tabs with counts** (these *are* the filter; there is no separate status column
   filter): `פעילים (128) · ממתינים לאישור (6) · הוסרו (11) · לא ניתן להשיג (4) · הכול (149)`.
3. **Search** by address or name. **[BE]** substring match, tenant-scoped.
4. **Table.**

| Column (He) | Content | Notes |
|---|---|---|
| כתובת | `david@gmail.com` | LTR-isolated (§7). Primary click target. |
| שם | From display-name if we had one, else `—` | Never invent; see Concern 11. |
| מצב | Status chip | Word + shape + colour, never colour alone. |
| איך הצטרף | `שלח מייל להרשמה` / `הוסף ידנית` | Provenance, always shown. |
| מתי אושר | `03/09/2026, 14:32` | `—` for pending. |
| הודעה אחרונה | `נמסרה · 01/09` / `חזרה · 28/08` | Last delivery outcome. |

**Status chips** (final vocabulary — the frontend must not invent variants):

| State | Chip (He) | Meaning line shown on hover/detail |
|---|---|---|
| ACTIVE | `פעיל` | `אישר הצטרפות ומקבל דיוורים.` |
| PENDING | `ממתין לאישור` | `קיבל בקשת אישור ועדיין לא השיב "כן". לא יקבל דיוורים.` |
| UNSUBSCRIBED | `הוסר לבקשתו` | `ביקש להסיר את עצמו. לא יקבל דיוורים.` |
| BOUNCED/SUPPRESSED | `לא ניתן להשיג` | `הדואר חזר. הוסר אוטומטית כדי לא לפגוע במסירה.` |

The pending row additionally shows a small inline countdown: `יימחק בעוד 4 ימים אם לא יאשר` —
making AC-S5's TTL a visible promise rather than silent data loss.

5. **Row actions** (kebab): `הצגת פרטים`, `שליחת בקשת אישור שוב` (pending only, rate-limited,
   **[BE]** max 1/24h), **`סמן כמוסר — ביקש/ה להסיר`**, `מחיקה מוחלטת` (with the retention
   caveat in Concern 10).
   `סמן כמוסר` is decision-record **F1**'s third leg and is more important than it looks: when a
   recipient replies "הסר" to a broadcast, that reply lands in the *owner's* mailbox, and this
   is the control that turns it into an actual unsubscribe. It must therefore be **one click
   from the subscribers list, not buried in the detail screen**, and it must be reachable by
   pasting an address into the search box. Confirmation dialog:
   `להסיר את ‎david@gmail.com מהרשימה? הוא לא יקבל עוד דיוורים. נשלח אליו אישור הסרה.` — and it
   does send §4.3, so the recipient sees their request was honoured.

#### Adding people manually

A `[הוספת נרשם]` button exists but is deliberately **single-address-only and consent-gated**.

> **Superseded by FT-2 (2026-12-13; `docs/design/20-ft2-architecture.md` §2.7 and §11 A,
> decisions B2/N3 in `docs/design/24-ft2-orchestrator-decisions.md`).** Manual add is a
> **one-row import**. The dialog offers exactly the founder's four consent bases:
> `paper_form` / `existing_customers` / `event_signup` / `other` (a note is required for
> `other`), with the line "הסכמה בעל פה בלי תיעוד בכתב לא מספיקה". **There is no verbal
> option** (Amendment 40 §30A(b) requires consent in writing) and no free-text evidence field.
> The address is saved as a reviewed list (`ready`). The invitation is the `import_invite`
> email, never "the normal confirmation", and it is sent only when the owner commits. Commit
> is behind `IMPORT_COMMIT_ENABLED`, which is off in production until counsel answers. Only a
> reply "כן" from the person's own verified address activates them. Hebrew labels for the four
> options are in UX `21 §7.3`.

The original MVP text (kept for history): the dialog required the owner to state how consent
was obtained, with free-text evidence, and created the subscriber as PENDING. ~~`ביקש ממני בעל
פה`~~ is removed. There was **no bulk CSV import in the MVP** (§8, and Concern 12); FT-2 adds it.

#### Empty states

- No subscribers at all: `עוד אין נרשמים.` + the invitation block + `[שלחו לעצמכם מייל בדיקה]`.
- Tab empty (e.g. no pending): `אין כרגע נרשמים שממתינים לאישור.` — plain, no illustration
  needed; a positive fact.

**AC:** AC-S1, AC-S2, AC-S5, AC-S6, AC-D1, AC-D2, AC-B5 (suppression visible).

---

### 2.3 Subscriber detail — the consent record as *proof*

Route `/subscribers/:id`. This screen has one job beyond information: it must be printable and
hand-able to a lawyer.

**Region 1 — identity header:** address (LTR), name-or-dash, status chip, and the single line
`הצטרף ב-03/09/2026 · אישר ב-03/09/2026`.

**Region 2 — `תעודת הסכמה` (Consent record).** A bordered card, visually distinct (this is the
evidence object, not a data panel), containing **exactly the AC-S3 fields**, labelled in
Hebrew, each with the raw material quoted verbatim in a monospace LTR-safe block:

```
תעודת הסכמה
──────────────────────────────────────────────
כתובת השולח            ‎david@gmail.com
מצב ההרשמה בעת ההצטרפות  אישור כפול (double opt-in)

הבקשה
  התקבלה               03/09/2026, 14:32:07 (שעון ישראל)
  נשלחה מהכתובת         ‎david@gmail.com
  אימות זהות השולח      עבר ✔  (המייל אומת כנשלח באמת מהדומיין gmail.com)
  נוסח הבקשה כפי שהתקבל:
  ┌────────────────────────────────────────┐
  │ נושא: הצטרפות                            │
  │ אשמח להצטרף לרשימת התפוצה. תודה!         │
  └────────────────────────────────────────┘

האישור
  התקבל                03/09/2026, 14:35:41 (שעון ישראל)
  נוסח האישור כפי שהתקבל:
  ┌────────────────────────────────────────┐
  │ כן                                      │
  └────────────────────────────────────────┘

מזהה פנימי             cr_01J9X8...        [העתקה]
──────────────────────────────────────────────
[ הדפסה / שמירה כ-PDF ]        [ שליחת עותק למייל שלי ]
```

Design notes:
- `אימות זהות השולח: עבר ✔` is the entire user-facing surface of DMARC. The word "DMARC"
  appears **only** in a `[?]` tooltip: `בדקנו מול הדומיין ששלח את המייל שהמייל אכן נשלח משם ולא זויף.`
- **Print stylesheet is a requirement, not a nicety** (`@media print`: hide nav, black on
  white, include the tenant name, the retrieval timestamp, and a footer
  `הופק מ-Swenlly בתאריך …`).
- `שליחת עותק למייל שלי` exists because the owner may be viewing this on a device where saving
  a PDF is awkward, and email is the transport they trust.

**Region 3 — `היסטוריה`:** the per-subscriber timeline (same sentence forms as the Home feed),
including every broadcast sent to them and its per-recipient outcome
(`נמסרה` / `חזרה` / `סומנה כספאם`), and any file they requested.

**Region 4 — actions:** `הסרה מהרשימה` (writes an unsubscribe event and sends §4.3),
`שליחת בקשת אישור שוב` (pending only), `מחיקת נתונים`.

**AC:** AC-S3 (primary), AC-S2, AC-S5, AC-B3, AC-B5, AC-D2.

---

### 2.4 Broadcast composer — כתיבת דיוור

Three-pane on desktop, stacked on mobile: **compose (`1/2`) · preview (`1/2`) · lint rail
(pinned bottom bar, always visible)**.

#### Pane A — compose

1. **`נמענים`** (recipients), read-only, first thing on the screen:
   `128 נרשמים פעילים` and, directly under it, in secondary text:
   `6 ממתינים לאישור לא ייכללו.`
   This is AC-S4 rendered as UI. There is **no control here** — a broadcast in the MVP always
   goes to all active subscribers of this tenant, by construction (AC-B1). Segmentation is
   out (§8), and the absence of a recipient picker is the strongest possible guarantee.
2. **`נושא ההודעה`** (subject). If commercial-labelling is on (Settings, §2.9), the field is
   prefixed with a locked, non-editable chip: `[פרסומת]` + the owner's typed subject, with the
   helper line `החוק מחייב לסמן הודעות פרסומיות. הסימון יופיע בתחילת הנושא.` (See Concern 4.)
3. **`תוכן`** — a deliberately poor rich-text editor. Supported: paragraphs, bold, bullet list,
   heading, horizontal rule, and **two insert blocks**. Not supported and not present in the
   toolbar: images, tables, colours, fonts, columns, buttons, HTML. The absence of the image
   button is the cheapest filter-safety control we have.
4. **`[+ הוספת קובץ]`** — inserts the two-button block (§3) for a file already uploaded, or
   opens the uploader inline.
5. **`[+ הוספת קישור]`** — inserts a link and *forces* the URL to be printed as visible text
   (see lint L-04).
6. **Footer preview** — locked, rendered but not editable in the composer, showing the exact
   sender-identity + unsubscribe footer from Settings (§4.8). A `[עריכת החתימה בהגדרות]` link.

#### Pane B — preview, with an audience toggle

Two tabs, because we have two recipient realities and the owner must see both:

```
[ כפי שזה ייראה למי שיש לו אינטרנט מסונן ]   [ כפי שזה ייראה למי שיש לו מייל בלבד ]
```
Both previews render **images stripped and links unstyled/plain**, on a white background, in
the actual mail-client-ish typography. A third small tab: `טקסט בלבד` showing the real
`text/plain` part we will send — because that part is what a hardened client shows, and it must
be complete on its own (§4.0).

#### Pane C — the filter-safety lint (AC-B4)

A permanently visible bar: `בדיקת התאמה לסינון: 1 חסימה · 2 אזהרות  [הצגה]`. Expanding shows a
list. **Two severities only:**
- **חסימה** (blocking) — the `שליחה` button is disabled until resolved.
- **אזהרה** (warning) — send is allowed after an explicit acknowledgement checkbox.

Every lint item has three parts: **what**, **why it matters here**, **what to do**. Full rule
set for the frontend:

| ID | Trigger | Severity | Text (He) — what · why · fix |
|---|---|---|---|
| L-01 | Only the logo | לידיעה | `הלוגו שלכם בראש ההודעה. · אצל מי שהתמונות חסומות יופיע שם העסק במקומו. · אין צורך לעשות דבר.` |
| L-01 | Our own picture, sent inside the message with its words (doc 26 §9) | אזהרה | `יש בהודעה תמונות. · אצל חלק מהנמענים תוכנת הסינון תסיר אותן, ובמקומן יופיע התיאור שכתבתם. · בדקו בתצוגה "כשהתמונות חסומות" שההודעה ברורה גם כך.` |
| L-01 | The same, when the connected mail provider cannot carry pictures | חסימה | `יש בהודעה תמונות. · שירות הדואר שמחובר למערכת עדיין לא יודע לשלוח תמונות בתוך ההודעה. · הסירו אותן כדי לשלוח עכשיו, או פנו אלינו.` |
| L-01 | Any other image: remote, `data:`, a CSS background, or in hand-written HTML | חסימה | `יש בהודעה תמונה. · תוכנות הסינון מסירות תמונות — חלק מהנמענים יראו מלבן ריק. · הסירו את התמונה, או תארו את תוכנה במילים.` |
| L-02 | Message is >60% image area / has no meaningful text | חסימה | `ההודעה כמעט כולה תמונה. · בלי התמונה לא יישאר כלום לקרוא. · כתבו את התוכן כטקסט.` |
| L-03 | External link to a non-allowlisted domain | אזהרה | `יש קישור לאתר ‎example.co.il. · אצל נמענים עם אינטרנט מסונן הקישור פשוט לא ייפתח. · אם זה קובץ — העלו אותו לכאן והוסיפו אותו כקובץ; כך הוא יגיע לכולם.` |
| L-04 | Link whose visible text is not the URL (e.g. "לחצו כאן") | חסימה | `הקישור מוסתר מאחורי המילים "לחצו כאן". · אם הקישור לא נפתח, הנמען לא יידע לאן היה אמור להגיע. · הדביקו את הכתובת המלאה כטקסט גלוי.` |
| L-05 | Zoho public link present but no email-request line beside it | חסימה | `הוספתם קישור להורדה בלי דרך חלופית. · לנמענים עם מייל בלבד הקישור לא יעבוד. · השתמשו בכפתור "הוספת קובץ" — הוא מוסיף אוטומטית את שתי הדרכים.` |
| L-06 | Two or more file blocks in one broadcast | אזהרה | `יש שני קבצים באותו דיוור. · לכל קובץ יש כתובת בקשה משלו, וקל להתבלבל ביניהן. · השאירו קובץ אחד לדיוור, או הסבירו בטקסט לאיזו כתובת לפנות לכל קובץ.` (See Concern 5.) |
| L-07 | Attachment > 20MB | חסימה | `הקובץ המצורף גדול מדי (24MB). · הרבה שרתי דואר ותוכנות סינון יחסמו אותו. · העלו אותו כקובץ במערכת — נשלח אותו בדרך שעוברת.` |
| L-08 | Subject empty, or > 70 chars | אזהרה | `הנושא ארוך מדי / חסר. · בטלפון רואים רק את ההתחלה. · קצרו ל-6–8 מילים.` |
| L-09 | Commercial labelling on but subject prefix removed by paste | חסימה | `חסר הסימון "פרסומת" בנושא.` |
| L-10 | Footer/unsubscribe wording missing (only possible via Settings misconfig) | חסימה | `חסרה הוראת הסרה בתחתית ההודעה. · אסור לשלוח דיוור בלי דרך להסיר. · השלימו בהגדרות.` |
| L-11 | Any tracking pixel / remote 1×1 (defensive; we never add one) | חסימה | `יש בהודעה רכיב מעקב. · הוא לא יעבוד אצל הנמענים ורק יפגע במסירה. · הסירו.` |

**[BE]** the lint runs client-side for instant feedback **and** server-side at send time; the
server is authoritative and refuses a send that fails a blocking rule.

#### Send confirmation (`שליחה`)

A modal, not an inline button — the last irreversible step gets a full stop. It restates the
five facts an owner needs and nothing else:

```
לשלוח את "עדכון חודש אלול"?

נמענים            128 נרשמים פעילים
לא ייכללו         6 ממתינים לאישור, 11 שהוסרו, 4 שלא ניתן להשיג
נשלח בשם          ישראל כהן
תשובות יגיעו אל    ‎israel@gmail.com
הסרה              כל נמען יוכל להשיב "הסר" ויוסר מיד

בדיקת סינון       ✔ עברה

              [ ביטול ]        [ שליחה ]
```

After confirming: the composer closes and the broadcast page shows a **60-second cancel
window** with a visible countdown — `הדיוור יישלח בעוד 47 שניות. [ביטול שליחה]`. **[BE]**
enqueue with a 60s delay; cancel is a hard stop before the first message leaves. This is the
single highest-value safety affordance in the product for a ₪1,000/message regime.

**AC:** AC-B4 (primary), AC-B1, AC-B3, AC-S4, AC-F1 (via the insert block).

---

### 2.5 Broadcasts list & per-broadcast report — דיוורים

#### List

Table: `נושא · נשלח ב- · נמענים · נמסרו · חזרו · תלונות · [סטטוס]`.
Status vocabulary: `טיוטה`, `בשליחה (64 מתוך 128)`, `נשלח`, `בוטל`, `נכשל`.

**Paced sending is a first-class state, not an error** (decision-record **F6**: on Brevo's free
tier a 1,000-person broadcast is a four-day operation). A broadcast in flight shows, on both the
list and the report, an honest progress line with an ETA:
`נשלחו 300 מתוך 1,000. השליחה נמשכת מחר ב-08:00 ותסתיים בערך ב-11/09.` A silent multi-day send
with a spinner would manufacture exactly the distrust this whole design exists to prevent. **[BE]**
the report needs `sent`, `total`, `next_window_at`, `estimated_completion_at`.
`[+ דיוור חדש]` top-left (RTL: top-right of the content area is the title, action sits at the
inline-start edge — the visual designer owns exact placement; the rule is: primary action is
reachable without scrolling).

#### Per-broadcast report `/broadcasts/:id`

1. **Headline sentence, not a chart:**
   `הדיוור נשלח ל-128 נרשמים. 124 הגיעו ליעדם.`
2. **Four outcome tiles** with plain-Hebrew labels and an explanation line each:

| Tile | Label (He) | Sub-line |
|---|---|---|
| 124 | `נמסרו` | `שרת הדואר של הנמען קיבל את ההודעה.` |
| 3 | `חזרו` | `הכתובת לא קיימת או התיבה מלאה. הוסרו אוטומטית מהרשימה.` |
| 1 | `סומנו כספאם` | `הנמען סימן את ההודעה כספאם. הסרנו אותו כדי לשמור על המסירה של כולם.` |
| 0 | `ממתינות` | `עדיין בדרך.` |

**We do not show opens or clicks, and we say so** — a one-line note under the tiles:
`אין כאן "נפתחו" ו"הוקלקו". תוכנות הסינון חוסמות את המדידה הזו, ולכן היא הייתה משקרת לכם.`
Naming the absence is a trust move; a silent gap reads as a missing feature.

3. **`מה הנמענים קיבלו`** — the exact rendered message + a `טקסט בלבד` tab.
4. **`מי לא קיבל`** — the per-recipient failure list with a plain reason per row, and the note
   `כתובות שחזרו הוסרו אוטומטית מהרשימה כדי שהדיוורים הבאים ימשיכו להגיע לשאר.` (AC-B5's
   suppression, made visible — otherwise the owner sees their list shrink and distrusts us.)
5. **`אימות שליחה`** — a collapsed technical strip for the sceptic/support:
   `נשלח מהדומיין swenlly.com · חתימות SPF/DKIM/DMARC תקינות ✔`. Plain label, technical detail
   in the disclosure. (AC-B2's evidence.)
6. **`הסרות בעקבות הדיוור הזה`** — count + list.

**Empty state (no broadcasts yet):** `עוד לא שלחתם דיוור. [כתיבת הדיוור הראשון]` plus a line
of reassurance: `הדיוור יגיע רק ל-128 הנרשמים שאישרו.`

**AC:** AC-B5 (primary), AC-B2, AC-B3, AC-D1.

---

### 2.6 Files — קבצים (upload → the two buttons)

#### List

Table: `שם הקובץ · גודל · הועלה ב- · נשלח ל-N אנשים · [פעולות]`.
Row click → file detail. `[+ העלאת קובץ]` primary.

#### Upload

Drag-and-drop + file picker. During upload, a **three-step progress narration** (not a bare
bar), because two of the three steps involve third parties that can fail:

```
1. מעלים את הקובץ…                     ✔
2. מכינים קישור לנמענים עם אינטרנט מסונן…  ✔
3. מכינים כתובת לבקשה במייל…            ✔
הקובץ מוכן.
```

If step 2 fails (Zoho API down): the file still saves and the screen shows
`הקובץ נשמר, אבל הקישור לנמענים עם אינטרנט מסונן עדיין לא מוכן. אנחנו מנסים שוב. [נסו שוב עכשיו]`
— with the email-request button already usable. **Partial success is shown as partial, never
as failure and never as success.**

#### File detail `/files/:id` — where the two buttons live

**Region 1 — the block, ready to paste.** The primary object on the screen is the exact text
that will appear in the broadcast, rendered as it will look, with one dominant action:

```
הקטע להוספה לדיוור                       [ הוספה לדיוור חדש ]   [ העתקת הקטע ]

┌──────────────────────────────────────────────────────────┐
│ הקובץ: מערכת שעות תשפ"ז.pdf (2.4 MB)                      │
│                                                          │
│ ▪ למי שיש אינטרנט מסונן (נטפרי / רימון / נטספארק):        │
│   ‎https://workdrive.zoho.com/external/9a3f...            │
│                                                          │
│ ▪ למי שיש מייל בלבד:                                     │
│   שלחו מייל ריק לכתובת הזו, והקובץ יישלח אליכם:            │
│   ‎cust-42+file-a7f3k9@swenlly.com                        │
└──────────────────────────────────────────────────────────┘
```

Under it, the two components separately copyable for owners who want to hand-place them:
`[העתקת הקישור]` · `[העתקת כתובת הבקשה]`.

**Region 2 — `איך זה יגיע לנמענים`** (what each audience experiences) — two short columns,
written for the owner so they can *explain it to their own customers on the phone*. Text in §3.2.

**Region 3 — `מי קיבל את הקובץ`** — the audit trail (§2.7), embedded here as the file's own tab.

**Region 4 — settings for this file (minimal in MVP):** `שם להצגה`, `[השבתת הבקשות במייל]`
(kills the token; requests then receive §4.7's "no longer available" reply), `[מחיקת הקובץ]`
with the warning `מי שכבר קיבל את הקובץ בדרייב יאבד אליו גישה.`

**Empty state:** `עוד לא העליתם קבצים.` + one explanatory sentence:
`כל קובץ שתעלו יקבל שתי דרכי קבלה — אחת לנמענים עם אינטרנט מסונן ואחת לנמענים עם מייל בלבד.`

**AC:** AC-F1 (primary), AC-F4 (surfaced in Region 2), AC-F7 (Region 3).

---

### 2.7 File audit trail — "מי קיבל את הקובץ הזה" (AC-F7)

Reachable two ways: as a tab on the file, and as a global `יומן קבצים` filterable across files.
This screen is the answer to a question an owner will actually ask under pressure
("did this reach only the people I meant?"), so it is written as a ledger, not a log.

**Header line:** `הקובץ "מערכת שעות תשפ"ז.pdf" נשלח ל-31 כתובות. 2 בקשות נדחו.`

**Table** — one row per *decision* (not per attempt), newest first:

| Column (He) | Content | Notes |
|---|---|---|
| מתי | `05/09/2026, 09:14` | Asia/Jerusalem, always. |
| מי ביקש | `moshe@gmail.com` | LTR-isolated. |
| אימות זהות | `עבר ✔` / `נכשל ✖` | The DMARC result, in owner language. |
| מה עשינו | see vocabulary below | The decision. |
| הערה | free text | e.g. `עותק 2` for a rotated Drive copy. |

**Decision vocabulary (closed set):**
- `נשלח כקובץ מצורף`
- `שותף בגוגל דרייב` (+ hover: `שותף רק עם הכתובת הזו.`)
- `נשלחה בקשת אישור — ממתין` (unknown requester, §4.6)
- `אושר ונשלח` (after the requester replied כן)
- `נדחה — לא אומתה זהות השולח`
- `נדחה — יותר מדי בקשות מהכתובת הזו`
- `נדחה — הבקשה אינה בתוקף`

**Filter chips:** `הכול · נשלחו · ממתינים לאישור · נדחו`.
**Actions:** `[ייצוא CSV]`; per-row `[ביטול גישה]` for Drive shares (revoke), which writes its
own audit row — revocation is itself a decision and must appear in the ledger.

**A standing explanatory strip at the top of the table** (collapsible, remembered):
`כל קובץ נשלח תמיד ורק לכתובת שממנה הגיעה הבקשה. גם אם מישהו ינסה להתחזות למישהו אחר — הקובץ
יישלח לכתובת שביקשה, לא לכתובת שהוצגה.` — this is AC-F3's security property stated as a
*benefit*, which is what turns a defensive control into a selling point.

**Empty state:** `עדיין לא ביקשו את הקובץ הזה. אחרי שתשלחו דיוור עם הקובץ, כל בקשה תופיע כאן.`

**AC:** AC-F7 (primary), AC-F2, AC-F3, AC-F5 (the `עותק 2` note), AC-D2.

---

### 2.8 Inbound log, quarantine & the approval queue — יומן נכנס

This screen exists because AC-I2/AC-I4 require blocked things to be *visible*, and because an
owner who cannot see the blocked mail will assume the system is losing their subscribers.

**Three tabs:**
1. **`הכול`** — every inbound message that resolved to this tenant, with what we did.
2. **`ממתין לאישור שלכם` (badge)** — the manual-approval queue: file requests that resolved
   only from body text (per `research/06 §3.3`, low-trust classification never auto-shares).
3. **`נחסמו`** — quarantine.

**Row shape (all tabs):** `מתי · מכתובת (כפי שהוצגה) · לכתובת שלנו · מה ביקשו · מה עשינו`.

**The quarantine tab leads with an explanation card** (collapsible, default open on first
visit):

```
למה הודעות נחסמות?
כל אחד יכול לכתוב במייל שהוא מישהו אחר. לפני כל פעולה אנחנו בודקים מול הדומיין ששלח
את ההודעה שהיא באמת נשלחה משם. אם הבדיקה לא עוברת — לא מבצעים כלום: לא מוסיפים לרשימה
ולא שולחים קבצים. ההודעה נשמרת כאן בלבד.
```

**Critical interaction rule (security-load-bearing):**
> A row quarantined for **failed sender verification has no approve action**. None. The only
> actions are `מחיקה` and `דיווח לתמיכה`. Offering "I know this address, let it through"
> would hand the owner a one-click way to defeat AC-I2 under social pressure.

**Amended, Round 11, RT3-03** (`docs/design/13-orchestrator-decisions.md`): the rule above stays
true of the cheap, silent control it was written about — there is still no one-click "trust this
address" toggle on this screen, and there never will be. What it forbids is a *different thing*
from what shipped in fix round 6A: **release**, a separate, individually-audited *operator
override* (`domain/inbound/release.ts`), reachable per row (and, for a bring-up backlog, in a
capped bulk form) behind a confirmation that states in words what it overrides (the sender-
verification check, for this one message) and what it does not (rate limits, sender binding, the
confirm step for an unknown file requester, the file token). Every release is recorded — actor,
timestamp — and shown as an override everywhere it leaves a trace: this row, and, when the release
produced or touched a consent record, the certificate itself (§2.3) renders the override *instead
of* the verified badge, never byte-identical to a genuine DMARC pass. `דחייה` (dismiss) replaces
the never-built `מחיקה`/`דיווח לתמיכה` pair as the quiet, no-action disposition. The distinction
that makes this consistent with the original rule, not a quiet retreat from it: a toggle is cheap,
reusable, and invisible once flipped; a release is expensive (one deliberate click per message, or
a capped, explicitly-reviewed batch), individually audited, and permanently visible as an
exception — it could never be mistaken by a future reader for "this address is now trusted."

An allowlist *is* offered, but only on **tab 2** (identity verified, intent low-confidence):
`אני מכיר את הכתובת הזו — לאשר ולשלוח [ ]` plus the optional
`ולזכור אותה לפעמים הבאות`. **[BE]** the allowlist is per-tenant; active subscribers are
implicitly allowlisted, so the confirm step (§4.6) is rare for legitimate audiences.

**Rate-limit rows** read: `הכתובת ‎x@y.com שלחה 14 בקשות ב-10 דקות. חסמנו זמנית עד 10:30.`

**Empty states:** `לא נחסמה שום הודעה. זה המצב הרצוי.` / `אין בקשות שממתינות לאישור שלכם.`

**AC:** AC-I1, AC-I2, AC-I4 (primary), AC-I3 (webhook rejections are counted here as
`הודעות שנדחו בכניסה` in a footnote counter — they never produce user-visible rows because
they never resolved to a tenant), AC-D1.

---

### 2.9 Settings — הגדרות

Five sections, one page, anchored side-nav. Every change writes to the audit log with actor +
timestamp.

#### A. `זהות השולח` (sender identity) — AC-B2, AC-B3

| Field | Behaviour |
|---|---|
| `השם שיוצג לנמענים` | Free text. Live preview: `מאת: ישראל כהן <israel@swenlly.com>` |
| `כתובת לתשובות` | The owner's real email. Helper: `תשובות של נמענים יגיעו לכאן.` Requires an emailed verification code before it takes effect. |
| `פרטי הזיהוי שיופיעו בתחתית כל דיוור` | Name of business/org + a contact detail. **Required** — a broadcast cannot be sent without it (L-10). Helper cites why: `החוק מחייב שכל דיוור פרסומי יזהה את השולח ויכלול דרך יצירת קשר.` |
| `סימון הודעות פרסומיות` | Toggle, **on by default**. `יוסיף "פרסומת" בתחילת הנושא של כל דיוור.` With a note that non-profits sending non-commercial content may differ, and a link to support. (Concern 4.) |
| `דומיין משלכם` | Disabled card, labelled `בקרוב` — do not ship a dead control; show it only as a roadmap statement or omit entirely (visual designer's call). |

**Live preview panel** showing the rendered footer exactly as recipients will see it (§4.8).

#### B. `אופן ההרשמה` (consent mode) — AC-S6, the legally loaded screen

A radio group, with the recommended option pre-selected and visually dominant:

```
◉ אישור כפול — מומלץ
   מי שמבקש להצטרף מקבל מייל ומתבקש להשיב "כן". רק אחרי התשובה הוא נוסף לרשימה.
   זו ההגנה המשפטית הטובה ביותר: יש לכם הוכחה כתובה שהאדם ביקש להצטרף.

○ אישור יחיד
   מי שמבקש להצטרף נוסף מיד לרשימה ומקבל מייל שמודיע לו על כך ומאפשר להסיר את עצמו.
   מהיר יותר, אבל ההוכחה שלכם חלשה יותר.
```

Switching **to** single opt-in opens a confirmation dialog that is intentionally high-friction:

```
מעבר לאישור יחיד

בישראל אסור לשלוח דיוור פרסומי בלי הסכמה מראש. על הודעה שנשלחה בלי הסכמה אפשר
לתבוע עד 1,000 ש"ח — לכל הודעה, גם בלי להוכיח נזק.

באישור כפול יש לכם תשובה כתובה של הנמען. באישור יחיד — אין.

[ ] אני מבין/ה שהאחריות המשפטית על אופן ההרשמה היא שלי.

              [ ביטול ]        [ מעבר לאישור יחיד ]
```

Plus, always visible under the radio group:
`מצב נוכחי: אישור כפול · שונה לאחרונה: מעולם לא` (or `שונה ב-05/09/2026 על ידי ישראל כהן`).
Switching mode **never retroactively activates existing PENDING subscribers** — stated inline:
`השינוי חל על הרשמות חדשות בלבד. 6 הממתינים הנוכחיים ימשיכו לחכות לאישור.`

The same chip appears on Home and Subscribers, satisfying AC-S6's "shown in the dashboard".

#### C. `נוסח ההסרה` (unsubscribe wording) — AC-B3

- `כתובת ההסרה`: read-only, shown for the owner's understanding —
  `cust-42+unsub-<אישי לכל נמען>@swenlly.com`, with the helper
  `לכל נמען יש כתובת הסרה משלו. מייל ריק אליה מסיר אותו מיד, אוטומטית.`
- `מילות ההסרה שאנחנו מזהים`: read-only list — `הסר`, `הסרה`, `להסיר`, `הסירו`, `unsubscribe`,
  `stop`. Helper, written honestly per decision-record F1:
  `אם נמען משיב לדיוור, התשובה מגיעה אליכם ולא אלינו. נזהה את המילים האלה כשהן מגיעות לכתובות
  שלנו, ובכל מקרה תוכלו להסיר נמען בלחיצה אחת מתוך המערכת.`
- `נוסח שורת ההסרה בדיוור`: editable text with a **locked mandatory core** (the unsubscribe
  address and the immediacy sentence). The owner may add wording around it; they may not remove
  or reword the instruction itself. Default text in §4.8.
- Preview of the whole rendered footer, plain-text tab included.

#### D. `התראות` (notifications)

- `סיכום יומי במייל` — **on by default**. `מייל אחד ביום שמסכם מה קרה: מי הצטרף, מה נשלח, מה נחסם.`
  (§4.11. See Concern 9 — this is beyond PRD scope and I am recommending it.)
- `התראה מיידית על חסימה חריגה` — on by default.
- Delivery address defaults to the owner's reply-to address.

#### E. `הכתובות שלי` + `החשבון`

Read-only list of the tenant's inbound addresses with copy buttons and a one-line purpose each;
account email, plan, `[ייצוא כל הנתונים]`, `[מחיקת החשבון]`.

**AC:** AC-S6 (primary), AC-B2, AC-B3, AC-D2.

---

## 3. The two-button pattern — exact specification

### 3.1 What the owner copies (the canonical block)

Inserted by `[+ הוספת קובץ]`. This is the literal `text/plain` form; the HTML part is the same
content with only a horizontal rule and bold labels added — **no anchor styling, no buttons, no
background colour.** The word "button" is our internal name; on the wire these are two lines of
text, because a real button is an image or a styled link and both die in the filter.

```
──────────────────────────────
הקובץ: מערכת שעות תשפ"ז.pdf (2.4 MB)

▪ למי שיש אינטרנט מסונן (נטפרי / רימון / נטספארק):
  https://workdrive.zoho.com/external/9a3f7c21e8

▪ למי שיש מייל בלבד:
  שלחו מייל ריק לכתובת הזו, והקובץ יישלח אליכם:
  cust-42+file-a7f3k9@swenlly.com
──────────────────────────────
```

**Five rules the frontend and the email builder must honour:**

1. **The Zoho URL is printed in full, as visible text.** Never `[לחצו כאן]`. If the filter
   rewrites or strips the anchor, the human-readable URL survives and can be typed. (L-04.)
2. *(Replaced 2026-12-24: `Reply-To` of a broadcast is the owner's own mailbox, a locked decision, so a reply never fetched the
   file. The block now asks for an empty mail to the request address.)* Was: **"השיבו להודעה הזו" is the primary email-only affordance,** because Reply is the one
   control that exists in every client and needs no domain. **[BE]** when a broadcast contains
   exactly one file block, the message's `Reply-To` is set to
   `cust-<id>+file-<token>@swenlly.com` (`research/06 §3.2`).
3. **The request address is printed as text as well as being a `mailto:`.** A `mailto:` may be
   stripped or unclickable; the address itself is always usable.
4. **Audience labels describe the person's situation, never the technology.**
   `למי שיש אינטרנט מסונן` / `למי שיש מייל בלבד` — not "Zoho", not "Drive", not "public link".
5. **Order is fixed:** filtered-internet first (larger audience, one-step path), email-only
   second (two-step path). Both always present; L-05 blocks a send that has only one.

### 3.2 What each recipient actually experiences

**Filtered-internet recipient (NetFree/Rimon/Netspark):**
Reads the broadcast in their inbox as plain text. Sees the full Zoho URL. Their client makes it
clickable (or they copy it into the browser). The Zoho page opens because that domain passes
the whitelist — this is the one link in the product that is *proven* to load
(`research/04`). They view/download. **Zero emails, one step.** Failure mode to design for:
if the link does not open, the same block already tells them the alternative — reply to the
message and receive the file by mail. **The block is self-healing across audiences.**

**Email-only recipient (Google services only):**
Reads the broadcast. Ignores the URL (they know it won't open). Hits **Reply** — an empty reply
is enough, they do not need to type anything — or sends a blank mail to the printed address.
Within seconds they receive either (a) the file attached (≤20MB), or (b) a Hebrew message
telling them a private Drive share is on its way plus how to open it with a 6-digit code and no
Google account (§4.5). **Two emails, and the second one is written to be readable with every
image stripped.**

**Unknown/first-time requester (either audience):** receives the confirm-to-receive mail (§4.6)
and must reply `כן`. Active subscribers never see this step (they are implicitly allowlisted),
so the friction lands only on strangers — which is exactly where `research/03 §2.2–2.3` wants
it. See **Concern 2**.

### 3.3 What the owner is told about the pattern (Region 2 of the file screen)

```
איך הקובץ יגיע לנמענים

למי שיש אינטרנט מסונן          למי שיש מייל בלבד
לוחץ על הקישור ורואה את הקובץ.  משיב להודעה, ותוך רגע מקבל את הקובץ במייל —
בלי שום מייל נוסף.              כקובץ מצורף, או כשיתוף פרטי בגוגל דרייב אם
                               הוא גדול. אין צורך בחשבון גוגל.

בכל מקרה, הקובץ נשלח רק לכתובת שממנה הגיעה הבקשה.
```

> **Note for `backend-engineer` (per `docs/lessons.md`, Advisor 2026-09-07):** the block above
> is *rendered* from a `DeliveryLane` result object. The template must ask the lane for
> "a public-link line" and receive a URL plus its human label; it must never contain the string
> "Zoho" or a hard-coded `workdrive.zoho.com`. If the lane changes, only the lane changes — and
> the recipient-facing Hebrew (`למי שיש אינטרנט מסונן`) stays correct by construction, because
> it names the *audience*, not the vendor.

---

## 4. Transactional email copy (Hebrew, plain-text-first)

### 4.0 Rules every one of these messages obeys

1. **`multipart/alternative`, and the `text/plain` part is the real message.** The HTML part
   may only add a horizontal rule and bold labels. No message may ever say "view in browser"
   or depend on HTML to make sense.
2. **Zero images. Zero tracking pixels. Zero web fonts. Zero CSS backgrounds.** Line length
   ≤ 72 chars in the plain part.
3. **Links are enhancements only.** Every message must remain fully actionable with no link
   resolving. The only place a link is unavoidable is §4.5 (Google's own Drive notification)
   — flagged there with its fallback.
4. **The action is always a reply, and the reply word is always on its own line.**
5. **The subject line says what happened, not what we want.**
6. **Every message ends with the owner's identity block** (name + contact) so a recipient never
   receives an unexplained mail from a domain they don't know. The Swenlly line is a single
   quiet last line.
7. **Dates are Hebrew-locale numeric with Israel time** (`03/09/2026, 14:32`), never ISO.
8. **RTL hygiene:** any line that begins with an LTR token (an email address, a URL) is
   prefixed with U+200F RIGHT-TO-LEFT MARK in the plain-text part so it does not visually
   jump. See §7.4.
9. **`From` = the owner's name, `Reply-To` = the address that makes the reply do the right
   thing** (owner's email for broadcasts and the welcome; the platform's intent address for
   anything whose reply is a command).
10. **Never address the recipient by a name we inferred from a display name.** Open with
    `שלום,` (see Concern 11).

Placeholders: `{ownerName}`, `{ownerContact}`, `{recipientEmail}`, `{fileName}`, `{fileSize}`,
`{date}`, `{time}`.

---

### 4.1 Subscribe confirmation (double opt-in) — asks for the reply "כן"

**Trigger:** PRD Flow A step 4. **Reply-To:** `cust-<id>+confirm-<nonce>@` so a bare reply is
unambiguous. **Sends to:** the requester.

**Subject:** `אישור הצטרפות לרשימת התפוצה של {ownerName}`

```
שלום,

קיבלנו מהכתובת הזו בקשה להצטרף לרשימת התפוצה של {ownerName}.

כדי לאשר, השיבו להודעה הזו במילה:

כן

זה הכול. אין צורך ללחוץ על שום קישור ואין צורך להירשם לשום דבר.

אם לא ביקשתם להצטרף — אל תעשו כלום. בלי אישור מכם לא תקבלו שום הודעה,
והבקשה תימחק מעצמה בתוך 7 ימים.

הבקשה התקבלה ב-{date} בשעה {time}.

--
{ownerName}
{ownerContact}
ההודעה נשלחה באמצעות Swenlly
```

**English gloss:** *We received a request from this address to join {ownerName}'s mailing list.
To confirm, reply to this message with the word "כן" (yes). That's all — no link to click, no
account to create. If you did not ask to join, do nothing: without your confirmation you will
receive nothing, and the request deletes itself within 7 days. Request received {date} {time}.*

**Legibility notes:** the word `כן` sits alone on its own line at maximum visual weight even in
plain text; the "do nothing" paragraph is what makes a forged sign-up harmless *and* makes the
message non-threatening; the 7-day sentence renders AC-S5 to the recipient.

---

### 4.2 Welcome (after "כן")

**Trigger:** PRD Flow A step 6. **Reply-To:** owner's email.

**Subject:** `ההצטרפות אושרה — {ownerName}`

```
שלום,

ההצטרפות שלכם אושרה ב-{date} בשעה {time}.
מעכשיו תקבלו לכתובת הזו את ההודעות של {ownerName}.

{ownerWelcomeText}

להסרה בכל רגע: בתחתית כל הודעה שתקבלו מופיעה כתובת להסרה.
מייל ריק אליה מסיר אתכם מיד. אין צורך בשום קישור.

--
{ownerName}
{ownerContact}
ההודעה נשלחה באמצעות Swenlly
```

**English gloss:** *Your subscription was confirmed on {date} at {time}. From now on you'll
receive {ownerName}'s messages at this address. {owner's own welcome text}. To unsubscribe at
any time, reply to any message from us with the word "הסר" (remove). Removal is immediate and
requires no link.*

`{ownerWelcomeText}` is an optional owner-editable plain-text paragraph (Settings), capped at
~400 chars, linted by the same rules as a broadcast.

---

### 4.3 Unsubscribe acknowledgement

**Trigger:** any inbound reply containing an unsubscribe keyword, on **any** of the tenant's
addresses (see Concern 5). **Reply-To:** owner's email.

**Subject:** `הוסרתם מרשימת התפוצה של {ownerName}`

```
שלום,

קיבלנו את בקשתכם. הוסרתם מרשימת התפוצה של {ownerName}
ב-{date} בשעה {time}. לא יישלחו אליכם עוד הודעות.

אם זו הייתה טעות ותרצו לחזור, השיבו להודעה הזו במילה "הצטרפות".

--
{ownerName}
{ownerContact}
ההודעה נשלחה באמצעות Swenlly
```

**English gloss:** *We received your request. You were removed from {ownerName}'s mailing list
on {date} at {time}. No further messages will be sent to you. If this was a mistake and you'd
like to return, reply with the word "הצטרפות" (join).*

**Rule:** this is the **only** message ever sent after an unsubscribe, it is sent **once**, and
it is never followed by anything else. A second "are you sure?" message would itself be an
unlawful send.

---

### 4.4 File request fulfilled — attachment lane (at or under the configured attachment limit)

**Trigger:** PRD Flow C step 3a, for a file at or under `ATTACHMENT_MAX_BYTES`
(decision record A6: config, default 15 MB — the UI must never print a hard-coded "20MB").
**Reply-To:** the same `+file-<token>` address, so "שוב" (again) works.

**Subject:** `הקובץ שביקשתם: {fileName}`

```
שלום,

מצורף להודעה הזו הקובץ שביקשתם:
{fileName} ({fileSize})

הקובץ נשלח רק לכתובת הזו, שממנה הגיעה הבקשה.

לא רואים את הקובץ המצורף? ייתכן שתוכנת הסינון או שרת הדואר הסירו אותו.
השיבו להודעה הזו במילה "שוב", ונשלח אותו שוב בדרך אחרת.

--
{ownerName}
{ownerContact}
ההודעה נשלחה באמצעות Swenlly
```

**English gloss:** *Attached to this message is the file you requested: {fileName}
({fileSize}). The file was sent only to this address — the one the request came from. Don't see
the attachment? Your filter or mail server may have stripped it. Reply with the word "שוב"
(again) and we'll send it another way.*

**Note:** the "שוב" fallback is a real behaviour, not politeness — **[BE]** on "שוב" the
system re-delivers via the Drive-share lane instead of the attachment lane. This is the
recipient-side recovery path for a stripped attachment, and it costs one template.

---

### 4.5 File request fulfilled — private Drive share lane (over the attachment limit)

**Trigger:** PRD Flow C step 3b. **This is the one flow with an unavoidable link** — Google's
own share notification. Our message's job is to make that second, foreign email *expected* and
*legible in advance*.

**Subject:** `הקובץ שביקשתם: {fileName}`

```
שלום,

הקובץ שביקשתם גדול מדי לשליחה כקובץ מצורף, ולכן שיתפנו אותו איתכם
באופן פרטי בגוגל דרייב:
{fileName} ({fileSize})

מה קורה עכשיו:

1. בדקות הקרובות תגיע לתיבה הזו הודעה מגוגל בנושא שיתוף הקובץ.
2. פתחו אותה ולחצו על כפתור פתיחת הקובץ שבתוכה.
3. אם תתבקשו לאמת את הכתובת — גוגל ישלח לכאן קוד בן שש ספרות.
   הזינו אותו, וזהו.

אין צורך בחשבון גוגל ואין צורך להירשם לשום דבר.

הקובץ שותף אך ורק עם הכתובת {recipientEmail}. מכתובת אחרת לא ניתן לפתוח אותו.

לא הגיעה הודעה מגוגל תוך עשר דקות? בדקו בתיקיית הספאם,
ואם אינה שם — השיבו להודעה הזו במילה "שוב".

--
{ownerName}
{ownerContact}
ההודעה נשלחה באמצעות Swenlly
```

**English gloss:** *The file you requested is too large to attach, so we shared it with you
privately on Google Drive: {fileName} ({fileSize}). What happens now: (1) within a few minutes
a message from Google about the shared file will arrive in this mailbox; (2) open it and press
the open-file button inside; (3) if asked to verify your address, Google will send a six-digit
code here — enter it and you're done. No Google account and no sign-up needed. The file was
shared only with {recipientEmail}; it cannot be opened from any other address. No message from
Google within ten minutes? Check spam, and if it's not there, reply "שוב".*

**Where a link is unavoidable, and the fallback:**
- The link lives inside **Google's own notification**, on `drive.google.com` — a domain the
  email-only audience can open **by definition** (`research/04`: "Google services only"). We
  never mint the link ourselves and never paste it into our message.
- Fallbacks, in order: (1) our message pre-explains the Google message so it isn't mistaken for
  phishing; (2) the six-digit code path is described *before* they hit it, because an
  unexplained OTP screen is where non-technical users abandon; (3) `שוב` re-triggers delivery;
  (4) if the file is under the attachment ceiling on retry, **[BE]** falls back to the
  attachment lane; (5) the owner sees `ממתין` in the audit trail and can phone them.

---

### 4.6 Unknown requester — confirm to receive

**Trigger:** a DMARC-verified file request from an address that is **not** an active subscriber
and **not** on the tenant allowlist (`research/03 §2.2–2.3`, `research/06 §4`).
`research/03` specifies a confirmation **link**; a link cannot be used here (it will not
resolve for this audience), so the confirmation is a **reply**, which preserves the security
property exactly — an attacker who forged the `From` does not control that mailbox and cannot
send the reply. See Concern 3.

**Reply-To:** `cust-<id>+file-<token>+confirm-<nonce>@`.

**Subject:** `אישור לקבלת הקובץ {fileName}`

```
שלום,

התקבלה מהכתובת הזו בקשה לקבל את הקובץ "{fileName}" מ{ownerName}.

זו הפעם הראשונה שאנחנו מקבלים בקשה מהכתובת הזו, ולכן לפני שאנחנו שולחים
את הקובץ אנחנו מבקשים אישור אחד קצר.

כדי לקבל את הקובץ, השיבו להודעה הזו במילה:

כן

אם לא ביקשתם את הקובץ — אל תעשו כלום. בלי אישור לא יישלח דבר,
והבקשה תימחק מעצמה בתוך 24 שעות.

הבקשה התקבלה ב-{date} בשעה {time}.

--
{ownerName}
{ownerContact}
ההודעה נשלחה באמצעות Swenlly
```

**English gloss:** *A request was received from this address for the file "{fileName}" from
{ownerName}. This is the first request we've had from this address, so before sending we ask
for one short confirmation. To receive the file, reply with the word "כן". If you didn't
request it, do nothing — nothing will be sent without confirmation, and the request deletes
itself within 24 hours.*

**Design note:** the phrase `זו הפעם הראשונה` prevents the message reading as an accusation and
sets the expectation that this happens once. **[BE]** on confirmation, the address is added to
the tenant allowlist so the step never repeats for that person.

---

### 4.7 Rejected request

**A hard rule first:** when a message **fails sender verification (DMARC)** we send
**nothing at all**. Replying would mail a stranger whose address was forged — we would become
the attacker's delivery mechanism (backscatter), and it would leak the existence of the file.
Quarantine is silent to the outside world and loud only on the owner's dashboard (§2.8).

This message is therefore sent **only to a verified sender whose request we refused**:

**Subject:** `לא הצלחנו לשלוח את הקובץ`

```
שלום,

קיבלנו את בקשתכם ב-{date} בשעה {time}, אבל לא הצלחנו לשלוח את הקובץ.

הסיבה: {reason}

מה אפשר לעשות: {remedy}

--
{ownerName}
{ownerContact}
ההודעה נשלחה באמצעות Swenlly
```

| Case | `{reason}` | `{remedy}` |
|---|---|---|
| Unknown / expired / disabled token | `כתובת הבקשה כבר אינה בתוקף.` | `בקשו מ{ownerName} את ההודעה המעודכנת עם הקובץ.` |
| File deleted by owner | `הקובץ כבר אינו זמין.` | `אפשר לפנות ישירות ל{ownerName} בכתובת {ownerContact}.` |
| Rate limited | `התקבלו יותר מדי בקשות מהכתובת הזו בשעה האחרונה.` | `נסו שוב בעוד שעה. אם זו טעות, פנו ל{ownerName}.` |
| Confirmation expired (§4.6 unanswered) | `בקשת האישור פגה אחרי 24 שעות.` | `שלחו את הבקשה שוב, והפעם השיבו "כן" להודעת האישור.` |

**English gloss:** *We received your request on {date} at {time} but could not send the file.
Reason: {reason}. What you can do: {remedy}.*

**Rate-limit note:** the rejection mail itself is rate-limited to **one per sender per hour**
so a flood cannot turn us into an amplifier.

---

### 4.8 Broadcast footer (in every broadcast) — AC-B3

Built to decision-record **F1**: because a broadcast's `Reply-To` is the owner's own mailbox, a
"הסר" reply lands somewhere we do not read. The footer therefore leads with an address the
system *does* read, printed as plain text, and treats a reply as a supported second path.

```

--
{ownerName} · {ownerContact}
ההודעה נשלחה אליכם כי אישרתם הצטרפות לרשימת התפוצה ב-{consentDate}.

להסרה מהרשימה, שלחו מייל ריק לכתובת:
cust-42+unsub-9f2a1c@swenlly.com
ההסרה מיידית ואוטומטית. אין צורך לכתוב דבר בגוף ההודעה.

אפשר גם פשוט להשיב להודעה הזו במילה "הסר" ו{ownerName} יסיר אתכם.
```

**English gloss:** *{owner} · {contact}. This message was sent to you because you confirmed
joining the mailing list on {consentDate}. To unsubscribe, send a blank email to
[per-recipient unsubscribe address] — removal is immediate and automatic, nothing needs to be
written in the body. You can also simply reply to this message with the word "הסר" and
{owner} will remove you.*

Design notes:
1. **The token is per-recipient**, so an unsubscribe needs no matching and cannot be
   ambiguous; **[BE]** it must also be single-purpose (an unsubscribe token can do nothing
   else) and must work on an empty body.
2. **"שלחו מייל ריק"** is the same mechanic as the invitation block (§4.10) and Button B — one
   verb the recipient learns once. `mailto:` is added in the HTML part as an enhancement; the
   printed address is the real control.
3. **The reply path is printed anyway, and honestly.** Recipients *will* hit Reply — it is the
   most obvious act available and no amount of copy prevents it. Rather than pretend otherwise,
   the footer says truthfully that the owner will handle it, and the dashboard gives the owner a
   one-click `סמן כמוסר` on any such reply (§2.2 row action, F1's third leg). Silently losing
   an unsubscribe request is the single worst outcome available to this product.
4. **`List-Unsubscribe` + `List-Unsubscribe-Post` headers** are set on every broadcast (F1).
   They cost nothing, are invisible to filtered recipients, and materially help reputation with
   Gmail — which is where most of this audience is.
5. The consent date **inside every message** is a deliberate anti-complaint device: a recipient
   who doesn't remember signing up is told exactly when they did, which converts a spam
   complaint into a shrug or a clean unsubscribe.
6. `{ownerContact}` and the removal instruction are mandatory (lint L-10, and Concern 4).
7. Under single opt-in the first line changes to
   `ההודעה נשלחה אליכם כי ביקשתם להצטרף לרשימת התפוצה ב-{requestDate}.`

### 4.9 Owner login code

**Subject:** `קוד הכניסה שלכם: {code}`

```
שלום,

קוד הכניסה שלכם ל-Swenlly:

{code}

הקוד תקף ל-10 דקות. אם לא ביקשתם להיכנס, התעלמו מההודעה.
```
**English gloss:** *Your Swenlly login code: {code}. Valid for 10 minutes. If you didn't
request it, ignore this message.*
The code is repeated **in the subject** so it is readable from the notification without opening
the message — the fastest possible path on a restricted device.

---

### 4.10 The invitation block (not an email — what the owner pastes anywhere)

Available from Home with `[העתקת הקטע]`. Works on a flyer, in a WhatsApp message, in a printed
newsletter, in someone else's email signature — everywhere a signup form cannot go:

```
רוצים לקבל את העדכונים של {ownerName} למייל?
שלחו מייל ריק לכתובת:
cust-42+subscribe@swenlly.com
תקבלו הודעת אישור — השיבו לה "כן" וזהו.
```
**English gloss:** *Want {ownerName}'s updates by email? Send a blank email to
[address]. You'll get a confirmation message — reply "כן" to it and you're done.*

The phrase `מייל ריק` (a blank email) is load-bearing: it removes the "what do I write?"
hesitation that kills inbound-subscribe flows.

---

### 4.11 Owner daily digest (recommended addition — see Concern 9)

**Subject:** `Swenlly · סיכום יומי: 3 נרשמים חדשים, דיוור אחד`

```
שלום {ownerName},

מה קרה אתמול ({date}):

הצטרפו לרשימה          3 (סה"כ 128 נרשמים פעילים)
ממתינים לאישור          6
בקשות לקבלת קובץ        11 — כולן טופלו
הודעות שנחסמו           1
דיוורים שנשלחו          "עדכון חודש אלול" — 124 מתוך 128 נמסרו

המערכת פעלה כרגיל לאורך כל היום.

לצפייה בפרטים: swenlly.com/home
```
**English gloss:** *What happened yesterday: 3 joined (128 active total), 6 awaiting
confirmation, 11 file requests — all handled, 1 message blocked, 1 broadcast sent with 124/128
delivered. The system ran normally all day.*

This mail is the legibility mechanism that still works **when the owner cannot open the
dashboard at all** (Concern 1). The last line is a link and is deliberately the *only*
non-essential element — the digest is complete without it. The sentence
`המערכת פעלה כרגיל לאורך כל היום` is the point of the whole message.

---

## 5. Empty states & error states (catalogue)

### 5.1 Empty states — every one names the next action

| Screen | Text (He) | Action |
|---|---|---|
| Home, no activity ever | `עוד לא קרה כלום — וזה בסדר. שתפו את כתובת ההרשמה שלכם, או שלחו לעצמכם מייל בדיקה כדי לראות איך זה עובד.` | `[העתקת הקטע להזמנה]` `[שליחת מייל בדיקה]` |
| Home, quiet ≥24h | `לא הגיע דבר ב-{n} הימים האחרונים. המערכת מאזינה. בדיקה אחרונה: {time}.` | `[שליחת מייל בדיקה]` |
| Subscribers, none | `עוד אין נרשמים.` | invitation block |
| Subscribers, pending tab empty | `אין נרשמים שממתינים לאישור.` | — |
| Broadcasts, none | `עוד לא שלחתם דיוור. הוא יגיע רק ל-{n} הנרשמים שאישרו.` | `[כתיבת דיוור]` |
| Files, none | `עוד לא העליתם קבצים. כל קובץ יקבל שתי דרכי קבלה — אחת לנמענים עם אינטרנט מסונן ואחת לנמענים עם מייל בלבד.` | `[העלאת קובץ]` |
| File audit trail, none | `עדיין לא ביקשו את הקובץ הזה.` | `[הוספה לדיוור]` |
| Inbound, quarantine empty | `לא נחסמה שום הודעה. זה המצב הרצוי.` | — |
| Approval queue empty | `אין בקשות שממתינות לאישור שלכם.` | — |
| Search, no results | `לא נמצאה כתובת שמתאימה ל"{q}".` | `[ניקוי החיפוש]` |

**Rule:** an empty state never uses the word "אין נתונים" and never shows a chart frame with
nothing in it. It states a fact, explains whether the fact is good or bad, and offers one move.

### 5.2 Error states — every one names cause, blast radius, and remedy

| Situation | What the owner sees | Notes |
|---|---|---|
| Upload failed | `העלאת הקובץ נכשלה באמצע. לא נשמר כלום. [נסו שוב]` | Never leave a half-file in the list. |
| Public-link creation failed | `הקובץ נשמר, אבל הקישור לנמענים עם אינטרנט מסונן עדיין לא מוכן. אנחנו מנסים שוב אוטומטית. הבקשה במייל כבר עובדת.` | Partial success stated as partial. **[BE]** retry with backoff; L-05 blocks a broadcast that would ship half a block. |
| Send failed entirely | `הדיוור לא נשלח. לא יצאה אף הודעה. [נסו שוב]` + reason in plain Hebrew | The words `לא יצאה אף הודעה` are the important ones — ambiguity here is a legal-anxiety event. |
| Send partially failed | `הדיוור נשלח ל-96 מתוך 128. 32 הודעות לא יצאו ואנחנו מנסים שוב.` | Exact numbers, always. |
| Sending quota exhausted | `הגעתם למכסת השליחה היומית. הדיוור ימשיך אוטומטית מחר ב-08:00, או [שדרגו עכשיו].` | Never silently truncate a send. |
| Drive share-cap rotation happening | `הקובץ הגיע למכסת השיתופים של גוגל. יצרנו עותק חדש — הנמענים לא מרגישים בכלום.` | Informational, not an error. (AC-F5.) |
| Drive share-cap rotation failed | `לא הצלחנו ליצור עותק חדש של הקובץ. בקשות חדשות ממתינות ולא נכשלו. אנחנו מטפלים.` | Requests must queue, not error out at the recipient. |
| Reply-to address unverified | `כתובת התשובות שלכם עדיין לא אומתה. תשובות של נמענים לא יגיעו אליכם. [שליחת קוד אימות]` | Blocks nothing, warns loudly. |
| Consent record missing/incomplete | `לא נמצאה תעודת הסכמה מלאה לנרשם הזה.` + `[הסרה מהרשימה]` | If proof is missing, the UI's only suggestion is removal — never "send anyway". |
| A single recipient hard-bounced | Row shows `לא ניתן להשיג` + `הוסר אוטומטית` | Explained, never silent. |
| Session expired | `הכניסה פגה. [כניסה מחדש]` | Draft broadcasts autosave every 5s; never lose composed text. |
| Network offline | Sticky bar `אין חיבור לאינטרנט. השינויים יישמרו כשהחיבור יחזור.` | Composer keeps working locally. |

### 5.3 The "did it work?" moments — the legibility system (top risk, PRD §10.3)

Nine mechanisms, in priority order. **These are the design's actual deliverable**; the screens
are just where they live.

| # | Mechanism | Where | What it defeats |
|---|---|---|---|
| **L1** | **Named events, in Hebrew sentences.** Every automated act becomes one sentence with a timestamp and a subject — never a status code, never a row of raw data. | Home feed, subscriber timeline, audit trail | "Something happened but I don't know what." |
| **L2** | **The self-test loop.** The owner mails their own address and watches the pipeline narrate itself second by second. Permanent, not onboarding-only. | Home §2.1.A, quiet-state card | "I have to take your word for it." — this converts belief into a five-second experience, and it is the single highest-leverage thing in this document. |
| **L3** | **Verbatim echo.** Every email we send in the owner's name is stored and viewable exactly as the recipient saw it, with `[שליחת עותק אליי]`. | Feed disclosures, `מה נשלח בשמכם` archive | "What did you send people in my name?" |
| **L4** | **Two-step ledger made physical.** `ממתינים לאישור` is a first-class counter with its own tab, its own TTL countdown, and the standing sentence `לא יקבלו דיוור`. | Home tiles, Subscribers tabs | The single most expensive misunderstanding in the product (thinking a pending person is a subscriber). |
| **L5** | **Consent as a printable certificate**, quoting the raw inbound text. | Subscriber detail §2.3 | "Prove it." — to the owner, and to a lawyer. |
| **L6** | **Outcomes in consequences, not metrics.** `נמסרו / חזרו / סומנו כספאם`, each with a sentence explaining what it means for the owner. Plus an explicit statement that opens and clicks do not exist here and why. | Broadcast report | Metric theatre, and the "where are my open rates?" support ticket. |
| **L7** | **Heartbeat.** `המערכת מאזינה · בדיקה אחרונה לפני 2 דקות`, on every screen. | Global header | Silence being read as failure. |
| **L8** | **Explicit quiet.** When nothing happened, we say nothing happened and that this is normal — and offer the self-test. | Home | The blank-screen panic that follows a slow week. |
| **L9** | **The cancel window.** 60 seconds of visible countdown after `שליחה`. | Broadcast send | Irreversibility anxiety in a ₪1,000/message regime. |

Two supporting mechanisms that carry the same load on the **recipient** side (because the risk
statement is about recipients too):
- **L10 — "Reply" as the universal verb.** Every recipient action in the entire product is
  "reply with one word" (`כן` / `הסר` / `שוב` / `הצטרפות`). One mechanic, four verbs, zero
  links. A recipient who learns it once knows the whole product.
- **L11 — Pre-narration of foreign steps.** Before Google's own share mail arrives, we have
  already described it, in order, including the six-digit code (§4.5). The unexplained third
  party is where email-only recipients drop out.

---

## 6. Hebrew / RTL specifics the frontend must honour

### 6.1 Direction
- `<html dir="rtl" lang="he">`. Direction is a document property, not a per-component flag.
- **CSS logical properties only**: `margin-inline-start`, `padding-inline-end`, `inset-inline`,
  `border-inline-start`, `text-align: start/end`. No `left`/`right` in layout CSS. A grep for
  `margin-left|padding-right|left:|right:` in layout rules is a legitimate CI check.
- **Mirror:** navigation, progress direction, back/forward arrows, chevrons, drawer side,
  breadcrumb separators, table column order.
- **Do not mirror:** logos, checkmarks, the clock icon, media controls, external-brand marks,
  and anything showing an LTR string.
- Scrollbars, drag handles, and resize affordances follow the inline axis automatically when
  logical properties are used — do not hand-flip them.

### 6.2 Type & hierarchy (constraints for `ui-visual-designer`)
- A real Hebrew face is required (Assistant / Rubik / Heebo class). System-font stacks fall
  back to something ugly for Hebrew on Windows — specify Hebrew faces explicitly.
- **Hebrew has no uppercase and effectively no italic.** Hierarchy must come from **weight,
  size, and colour only**. Any design that leans on `text-transform: uppercase` or italic
  emphasis is not portable here and must be rejected at visual-design review.
- Slightly taller line-height than a Latin equivalent (~1.6 body) — Hebrew letters are
  x-height-dominant with no ascender/descender rhythm to carry tight leading.
- Never letter-space Hebrew.

### 6.3 Numbers, dates, currency
- Digits are Western (0–9) and **always read LTR even inside RTL text** — the browser's bidi
  algorithm handles this; do not "fix" it.
- Dates: `DD/MM/YYYY`, 24-hour `HH:MM`, **always Asia/Jerusalem**, and the timezone is stated
  explicitly in evidentiary contexts (`(שעון ישראל)` in the consent record and audit trail),
  because those are the two screens whose timestamps may be read by a third party.
- Relative time (`לפני 2 דקות`) is allowed in the feed and header; **absolute time is
  mandatory** in the consent record, audit trail, and broadcast report. Where relative is
  shown, absolute is available on hover/tap.
- Currency: `₪1,000` — symbol before the number.
- Counts in Hebrew need gendered/number-agreement care: `נרשם אחד` vs `2 נרשמים`; the string
  layer must support a `one`/`two`/`many` plural form, not `n + " נרשמים"`.

### 6.4 Mixed LTR content (the bug factory)
Email addresses, URLs, file tokens, message-IDs, and file names like `shiur-01.mp3` are LTR
strings inside RTL sentences. Unisolated, they render with trailing punctuation jumping to the
wrong side (`.david@gmail.com` instead of `david@gmail.com.`) — which in this product means an
owner copies a broken address out of the UI.

**Rules:**
1. Wrap **every** machine string in `<bdi>` (or `dir="ltr" style="unicode-bidi: isolate"`).
   This applies to: subscriber addresses, tenant addresses, file tokens, URLs, filenames,
   message IDs, and the OTP code.
2. User-supplied text of unknown direction (a display name, a raw inbound message body, an
   owner-written subject) gets `dir="auto"`.
3. In `<pre>`/quoted raw-message blocks use `unicode-bidi: plaintext` so each line resolves its
   own direction — a quoted inbound mail may mix an English header block with a Hebrew body.
4. **Never** build a sentence by concatenating a translated fragment with an LTR value at the
   string level. Use a placeholder template and let the renderer isolate the value.
5. **Copy buttons are mandatory** anywhere an address or token appears. Do not make a
   non-technical RTL user select an LTR substring with a mouse — selection across a bidi
   boundary is genuinely hard and produces silently wrong results.
6. In **plain-text email**, `<bdi>` does not exist: prefix any line that begins with an LTR
   token with U+200F (RLM), and put such tokens on their own line wherever possible. All
   templates in §4 are already written that way.
7. Test corpus for QA: an address with a `+` and digits, a Hebrew filename with a `"` (e.g.
   `תשפ"ז`), a filename with mixed Hebrew/Latin, a subject ending in an LTR token, a
   right-to-left name inside a `From` display name, and an inbound body that is entirely
   English.

### 6.5 Input
- All text inputs default to `dir="auto"`; the email-address input is forced `dir="ltr"` with
  `inputmode="email"` and `text-align: start` (so an empty field's caret sits on the left,
  where an address begins).
- Mobile keyboards: `autocapitalize="off"`, `autocorrect="off"`, `spellcheck="false"` on
  address and token fields. Hebrew autocorrect mangling an email address is a real support cost.

---

## 7. Deliberately left out of the MVP

| Left out | Why |
|---|---|
| **Bulk CSV import of subscribers** | The single fastest route to ₪1,000-per-message liability, and it would let a customer convert a scraped list into "our" sends. Manual add exists, is one-at-a-time, requires stated consent evidence, and still runs the full confirmation loop. Revisit only with a per-address consent-evidence column and a signed attestation. |
| **Segments, tags, filters beyond consent status** | PRD §3 non-goal. With one list and one audience per tenant at this stage, a segment builder adds a way to send to the wrong people and buys nothing. |
| **Scheduling a broadcast for later** | Tempting and cheap, but it breaks L9 (the cancel window) and adds a "did it send?" question at exactly the moment the owner isn't watching. Ship after the delivery story is boring. |
| **Templates / drag-and-drop editor** | Actively harmful here: every template ships images and styled buttons, which are precisely what the filter destroys. The poor editor is the feature. |
| **Open/click analytics** | PRD §3 non-goal — physically broken under filters. We state the absence rather than hiding it (L6). |
| **A/B testing, drips, autoresponders beyond the four transactional mails** | PRD §3 non-goal. |
| **Team seats, roles, permissions** | PRD §3 non-goal. Single owner per tenant. |
| **Per-file expiry, download limits, custom per-file messages** | These belong to System 2 (`docs/02-prd-file-sharing.md`). Building them here would fork the product surface. |
| **The Swenlly-branded embed page for files** | Blocked on `swenlly.com` whitelisting (`research/08`, `docs/lessons.md`). Designing screens for it now would bake in an unavailable path. |
| **In-app notifications / a notification centre** | The owner may not be able to reach the app (Concern 1). Notifications go to email, where this audience actually lives. |
| **Dark mode** | Nothing about the audience asks for it, and it doubles the visual-design surface at the design gate. Defer. |
| **A mobile app** | The dashboard is responsive; a native app adds a store-review dependency and, in this market, an app-store the buyer may not have. |
| **Subscriber-facing preference centre** | It would be a hosted page — the one thing that does not load. The reply keywords *are* the preference centre. |
| **Owner-visible DMARC/SPF/technical panels** | Deliberately reduced to one collapsed line per broadcast (`אימות שליחה`). Exposing it further would train the owner to worry about things they cannot fix. |

---

## 8. Concerns for the founder

These are places where I believe the PRD, or a document it inherits, is wrong or incomplete. I
have designed around none of them silently.

**1 — The owner may not be able to open the dashboard at all. (Severity: highest.)**
`docs/lessons.md` and `research/08` establish that `swenlly.com` is not whitelisted by
NetFree/Rimon/Netspark, and the PRD treats that as an *embed-page* problem. It is not: it is a
**product-access** problem. The buyer is a Haredi business owner who plausibly runs the same
filter as their audience — and the entire owner-facing product, including AC-D1's dashboard,
lives on that unwhitelisted domain. If this is true for even a third of buyers, the dashboard
is not the primary interface for them, whatever we design.
*What I did:* login by 6-digit code rather than a magic link (§1.3), and a daily digest email
that carries the core legibility payload without the dashboard (§4.11).
*What I need from you:* (a) whitelisting the dashboard domain should be a **P0 business task
alongside the P0 spikes in the kickoff brief**, not a post-MVP embed dependency; (b) a decision
on whether "email-only owner mode" (manage by replying to the digest) is a real roadmap item.
This is the one concern I would not ship without an answer to.
*Status:* the orchestrator carries the same question as **F5** and rates it the highest-value
unknown; the architect agrees. Three of us independently landed on it from different directions,
which is usually the signal that it is the real risk. Design's contribution is that it is
**cheaply hedgeable today** — code login, and a digest that carries the legibility payload — so
the answer does not have to block the build, only the launch.

**2 — Allowlist-or-confirm for unknown file requesters: already resolved, and I am building to
it. (Now an FYI, not a question.)** `research/03 §2.2–2.3` and `research/06 §4` require it; PRD
§5 Flow C omits it. Decision record **A3** resolved this the strict way — per-tenant
`unknown_requester_policy`, default `confirm`. My design implements exactly that: the
confirm-to-receive mail (§4.6), the approval queue (§2.8), and active subscribers implicitly
allowlisted so legitimate recipients almost never meet the extra step.
*The one thing still missing is a gate:* no acceptance criterion tests it, so QA has nothing to
check. Suggest **AC-F8**: *a file request from an address that is neither an active subscriber
nor allowlisted produces a confirmation request and no file; the file is sent only after a
confirming reply, and both states appear in the audit trail.*

**3 — The confirmation *artefact* changes from a link to a reply, everywhere.**
`research/03 §2.3` specifies a "click to receive" confirmation link. That artefact cannot exist
in this market, and decision record **A9** already rules that no HTTP link appears in any mail
we send. I have replaced it with a confirmation **reply** (§4.6), which preserves the security
property intact — a spoofer does not control the victim's mailbox and therefore cannot send the
reply — and matches the double-opt-in reply the PRD already chose. It needs an explicit
trust-safety sign-off so it is recorded as an **equivalent control**, not an erosion, and so a
later reviewer reading `03 §2.3` does not file it as a regression.

**4 — Israeli spam law's *labelling* and *sender-identification* duties are missing from the
PRD and its ACs.** The PRD covers consent thoroughly and stops there. Amendment 40 also
governs the *content* of a commercial message — marking it as advertising, identifying the
sender with contact details, and stating the opt-out method. I have designed all three
(`פרסומת` subject prefix toggle, mandatory identity line, mandatory removal line — §2.9A,
§4.8, lint L-09/L-10), but they carry no acceptance criterion, so no gate will check them.
Suggest **AC-B6** covering label + identity + opt-out wording, and a lawyer's read of the exact
Hebrew before launch. I am a designer citing a legal requirement second-hand; do not treat my
wording as counsel-approved.

**5 — Unsubscribe: F1's default works, but only if one more rule is added.** Decision record
**F1** keeps `Reply-To` = owner and compensates with a per-recipient `+unsub-<token>@` address, a
`List-Unsubscribe` header, and a dashboard one-click. I have designed all three (§4.8, §2.2).
Two things I want on the record:
- **[BE] required rule:** unsubscribe keywords must be honoured on **every** inbound address
  belonging to the tenant, not only the unsub address. A recipient who replies "הסר" to a
  *confirmation* mail or a *file* mail is replying to an address we own and read — failing to
  act on it there would be both rude and, plausibly, unlawful. Cheap to add, easy to forget.
- **A design opinion, not a request:** recipients will hit Reply no matter what the footer says.
  F1's dashboard one-click is therefore not a nicety, it is the primary path in practice, which
  is why I put it in the subscribers *list* (one click, no drill-down) rather than the detail
  screen. If usage shows owners are not using it, the honest fix is to relax the `Reply-To` lock
  for broadcasts, which F1 already names as the alternative.
- Lint **L-06** covers the related collision: two file blocks in one broadcast cannot both own
  the reply.

**6 — AC-S2 as written ("replying 'כן' … any other reply leaves them PENDING") will read as
broken software.** Real replies are `כן!`, `כן תודה`, `כן, בשמחה`, `אישור`, `מאשר`, `אני מאשר`,
`ok`, or `כן` buried above a quoted original. Strict equality silently strands consenting
people in PENDING, the owner sees a stuck counter, and the top design risk fires.
*Requested:* normalise before matching (trim quoted text and signature, strip punctuation and
niqqud, case-fold Latin, accept a short allowlist of affirmations), and — when a reply arrives
on a confirmation address and is **not** recognised — send one plain-Hebrew clarification
(`לא הצלחנו לקרוא את התשובה. כדי לאשר, השיבו במילה "כן" בלבד.`), once, rate-limited. Both the
normalisation list and the clarification mail need to be in the AC or QA will certify the
brittle version.

**7 — The attachment lane is a knowing relaxation of `research/03 §7`, and the UI should say so
where it matters.** `03 §7` says don't ship a permanent, unrevocable attachment; AC-F4 mandates
attachments under the size threshold (decision record **A6**: `ATTACHMENT_MAX_BYTES`, default
15 MB). The product call is almost certainly right — it is what the incumbent sells and the only
thing that works for a recipient with no Google account at all. Two consequences I have designed
to, which want confirming:
- The file audit trail offers `ביטול גישה` **only on Drive-share rows**, because an attachment
  genuinely cannot be recalled. An owner who thinks they revoked a file they in fact emailed as
  an attachment is a trust failure waiting to happen.
- Nothing in the UI ever prints "20MB": the threshold is read from config (A6), and the
  recipient-facing copy in §4.4/§4.5 never states a number at all.
Please record the attachment lane as a *decision* in the lessons ledger rather than leaving it as
an undiscussed inconsistency with `03 §7`.

**8 — Single opt-in is a self-serve legal footgun.** AC-S6 requires the toggle. I have made it
as safe as design can (recommended option dominant, ₪1,000 stated, an "I accept legal
responsibility" checkbox, an audit record of who switched and when, no retroactive activation).
My recommendation is stronger: **make it a support-assisted change rather than a self-serve
switch for the MVP.** A one-click path to the largest liability in the product does not need to
exist in month one. Your call; the toggle is designed either way.

**9 — I added the owner daily digest (§4.11), which is not in the PRD.** Rationale: it is the
top-risk mitigation that survives Concern 1, it reuses the send infrastructure entirely, and
email is the one channel this audience is proven to read. It is one template plus a nightly
job. If you want the MVP held to exactly the PRD's scope, cut it — but then Concern 1 has no
mitigation at all.

**10 — Deletion vs. proof of consent still has no UI answer.** Decision record **A4/F4** settled
the *retention* half (consent-bearing messages kept, default 7 years; all other raw inbound on a
short TTL). It does not settle what happens when a subscriber asks to be **deleted**: the UI
currently offers `מחיקת נתונים` with no defined result, and the two duties pull against each
other — deletion one way, the record that defends a ₪1,000 claim the other.
*Proposed rule for approval:* deletion removes PII and message bodies but retains a **redacted
consent stub** (hashed address, timestamps, consent mode, no raw text) for the retention period,
and the UI says exactly that before the owner confirms:
`הנתונים האישיים יימחקו. תישמר רשומה מצומצמת ללא פרטים מזהים, כהוכחה שההסכמה ניתנה.`
This needs the advisor and counsel, not a designer.

**11 — Do not personalise with a name we did not verify.** The only name we ever have comes
from the `From` display name, which is frequently a nickname, a phone-contact string, or empty,
and is attacker-controllable. Every template opens with `שלום,` for that reason. If the founder
wants `שלום ישראל,`, we need a name the subscriber gave us, which means asking for it in the
confirmation exchange — a real added step. I recommend not doing it in the MVP.

**12 — The onboarding self-test needs a real sandbox path.** L2 is the highest-value mechanism
in this document, and it depends on the owner's own address being able to run through the live
pipeline (including DMARC verification) and on the resulting subscriber being cleanly
identifiable as a test. **[BE]** needs a `is_test` flag on subscribers created from the owner's
own verified address, excluded from broadcast counts and from the sendable list, and a
`[ניקוי הבדיקה]` action. Small, but if it is not planned it will be hacked in at the end.

---

## 9. Handoff notes

**To `ui-visual-designer`:** the fixed constraints are §6.2 (Hebrew type: no uppercase, no
italic, real Hebrew face, taller leading), the status-chip vocabulary in §2.2 (word + shape +
colour, never colour alone — several statuses are legally meaningful and some owners will print
these screens in greyscale), the two lint severities and only two, and the print stylesheet for
the consent record (§2.3). The visual system should feel closer to a **bank statement than a
marketing SaaS**: this product's job is to be believed.

**To `frontend-engineer`:** every `[BE]` marker above is an API expectation. The load-bearing
ones: the inbound-heartbeat endpoint (§1.1), the typed event feed with client-side sentence
rendering (§2.1D), a server-authoritative lint at send time (§2.4), the 60-second cancellable
send queue (§2.4), unsubscribe keywords honoured on all tenant addresses (Concern 5),
confirmation-reply normalisation (Concern 6), and the `is_test` subscriber flag (Concern 12).

**To `qa-engineer`:** §6.4's bidi test corpus, the "images stripped + no link resolves"
rendering pass on all seven transactional templates (view every §4 message as `text/plain` only
and confirm it is fully actionable), the DMARC-fail case asserting **zero** outbound mail
(§4.7), and the pending-subscriber exclusion visible in the send-confirmation modal (§2.4).
