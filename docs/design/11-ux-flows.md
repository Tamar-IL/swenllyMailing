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
   **[BE]** max 1/24h), `הסרה מהרשימה`, `מחיקה מוחלטת` (with the retention caveat in Concern 10).

#### Adding people manually

A `[הוספת נרשם]` button exists but is deliberately **single-address-only and consent-gated**:
the dialog requires the owner to state how consent was obtained
(`ביקש ממני בעל פה` / `נרשם בטופס נייר` / `אחר`), free-text evidence, and it creates the
subscriber as **PENDING** — the system then sends the normal confirmation and only a reply
"כן" activates. There is **no bulk CSV import in the MVP** (§8, and Concern 12).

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
| L-01 | Any embedded/remote image | חסימה | `יש בהודעה תמונה. · תוכנות הסינון מסירות תמונות — חלק מהנמענים יראו מלבן ריק. · הסירו את התמונה, או תארו את תוכנה במילים.` |
| L-02 | Message is >60% image area / has no meaningful text | חסימה | `ההודעה כמעט כולה תמונה. · בלי התמונה לא יישאר כלום לקרוא. · כתבו את התוכן כטקסט.` |
| L-03 | External link to a non-allowlisted domain | אזהרה | `יש קישור לאתר ‎example.co.il. · אצל נמענים עם אינטרנט מסונן הקישור פשוט לא ייפתח. · אם זה קובץ — העלו אותו לכאן והוסיפו אותו כקובץ; כך הוא יגיע לכולם.` |
| L-04 | Link whose visible text is not the URL (e.g. "לחצו כאן") | חסימה | `הקישור מוסתר מאחורי המילים "לחצו כאן". · אם הקישור לא נפתח, הנמען לא יידע לאן היה אמור להגיע. · הדביקו את הכתובת המלאה כטקסט גלוי.` |
| L-05 | Zoho public link present but no email-request line beside it | חסימה | `הוספתם קישור להורדה בלי דרך חלופית. · לנמענים עם מייל בלבד הקישור לא יעבוד. · השתמשו בכפתור "הוספת קובץ" — הוא מוסיף אוטומטית את שתי הדרכים.` |
| L-06 | Two or more file blocks in one broadcast | אזהרה | `יש שני קבצים באותו דיוור. · "השיבו להודעה" יכול להוביל רק לקובץ אחד. · השאירו קובץ אחד לדיוור, או הסבירו בטקסט לאיזו כתובת לפנות לכל קובץ.` (See Concern 5.) |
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
