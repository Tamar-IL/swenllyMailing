# Drive Connection UX — "Connect your own Google Drive" (opt-in tier)

**Gate:** Step 2 — Design · **Owner:** product-designer · **Date:** 2026-09-15
**Reads from:** `docs/design/13-orchestrator-decisions.md` Round 13 (binding — FD-1),
`docs/design/11-ux-flows.md` (voice, L1–L11, §4.0 mail rules, §5 states, §6 RTL, Settings §2.9,
Files §2.6), `docs/design/15-visual-system.md` (tokens, status vocabulary), `research/05 §Drive
sharing capabilities`, `research/06 §2/§4`, `research/07`, and the shipped
`Settings.tsx` / `Files.tsx` / `FileDetail.tsx`.
**Hands to:** `software-architect` (this doc assumes a `storage_accounts` row of
`kind='customer_drive'`, per `13-orchestrator-decisions.md` ADV4/FD-1 — reconcile against
`17-drive-connection-architecture.md` if/when it lands; where the two disagree, flag it, don't
silently pick one), `ui-visual-designer` (new components: the account chip, the drive-source
badge, the IT-admin paste block), `frontend-engineer`, `backend-engineer`, `appsec-engineer` +
`ai-red-team` (OAuth callback + token custody, per FD-1's own closing line).

Where this document and `11-ux-flows.md` / `13-orchestrator-decisions.md` disagree, those two
win and this document is wrong — tell me and I will fix it.

---

## 0. Framing

Round 13's decision is, in UX terms, the single riskiest thing this product has asked an owner
to do: **hand a third party a live, standing grant on their own Google account.** Everything
below exists to make that grant, and everything it changes, as legible as a reply-based "כן" —
because the design thesis (`11-ux-flows.md §0`) does not get a carve-out for OAuth. If anything
it is stricter here: a `כן` reply is a one-time, inspectable fact; an OAuth token is an
**invisible standing state** that can die silently (`AUTH_ERROR` from Google, an admin flipping
a switch, a revoked grant) and, if the product does not say so loudly, produces the exact
failure mode PRD §10 risk 3 exists to name — the owner believing something is still true after
it has quietly stopped being true.

**Three rules that shape every screen below:**

1. **Nothing about the connection is ever inferred from silence.** Connected / disconnected /
   dead is always stated in a full sentence, never left to a missing button or a blank field.
2. **The default (Swenlly's own Drive) is unharmed by this feature's existence.** A tenant who
   never opens this section sees nothing new anywhere else in the product. The badge described
   in §4 is gated on "has this tenant ever connected" for exactly this reason.
3. **A dead connection degrades to the thing that already works, never to a broken send.** The
   fallback is always "deliver from Swenlly's Drive," stated as a fact, not hidden as an
   implementation detail — this is what makes an OAuth failure a Tuesday instead of an incident.

---

## 1. Screens & states — master list

| # | Screen / state | New or changed | Section |
|---|---|---|---|
| 1 | Settings → `חיבור Google Drive`, not connected | New | §2 |
| 2 | Settings → `חיבור Google Drive`, connected | New | §3 |
| 3 | Settings → `חיבור Google Drive`, reconnect-needed | New | §3.3 |
| 4 | Disconnect confirmation dialog | New | §3.2 |
| 5 | Second-account (swap) confirmation dialog | New | §6.6 |
| 6 | OAuth return — success toast/banner | New | §2.3 |
| 7 | OAuth return — consent denied | New | §6.1 |
| 8 | OAuth return — partial consent (email scope declined) | New | §6.2 |
| 9 | OAuth return — popup/redirect blocked | New | §6.3 |
| 10 | Home action-strip card — connection died mid-broadcast | New | §6.4 |
| 11 | Home action-strip card — customer Drive storage full | New | §6.5 |
| 12 | OAuth return — Workspace admin blocked the app | New | §6.7, incl. the IT-admin paste block |
| 13 | Files list — drive-source badge | Changed | §4.1 |
| 14 | File detail — drive-source badge + unchanged two-button block | Changed | §4.2 |
| 15 | File audit trail — fallback-delivery note | Changed | §4.3 |
| 16 | §4.5-class mail — "shared privately" template, connected-owner variant | New copy | §5.2 |
| 17 | Settings — account-type honest note | New | §3.1, §3.4 |

---

## 2. The Settings entry — before connecting

**Location:** Settings (`הגדרות`), a new section between `הכתובות שלי` and `החשבון`
(`Settings.tsx` §2.9 section E) — call it **section F, `חיבור Google Drive`**. It is its own
section, not a checkbox inside E, because it is a standing grant on a third party's account and
deserves the weight of the consent-mode section, not the weight of a toggle.

**Not-connected state — the whole section, before any click:**

```
חיבור Google Drive                                              [ בקרוב אין תשלום נוסף ]  ← omit if untrue; do not invent a pricing badge

כרגע כל הקבצים שלכם נשלחים מהדרייב של Swenlly. אפשר לחבר את חשבון
ה-Google Drive האישי שלכם, וכל קובץ שתעלו מרגע החיבור יישותף ישירות
מהחשבון שלכם.

מה זה נותן לכם:
▪ הקבצים נשארים בבעלותכם, בדרייב שלכם — לא רק אצל Swenlly.
▪ מכסת השיתופים של גוגל היא שלכם, ולא משותפת עם לקוחות אחרים של Swenlly.

מה Swenlly תוכל לגעת בו, במילים של גוגל עצמה (המסך הבא, ולא אנחנו,
יציג את הניסוח המדויק — זו הצגה מקורבת שלו):
"צפייה, עריכה, יצירה ומחיקה רק בקבצים הספציפיים שתעלו דרך Swenlly."
זה אומר ש-Swenlly לא רואה, לא נוגעת ולא ניגשת לשום קובץ אחר בדרייב
שלכם — לא התמונות שלכם, לא המסמכים שלכם, שום דבר חוץ ממה שאתם
מעלים כאן.

מה שלא משתנה: הנמענים לא רואים שום הבדל — אותה הודעה, אותם שני
כפתורים. שום דבר לא נמחק מהדרייב של Swenlly; קבצים שכבר שותפו
ממשיכים לעבוד בדיוק כמו היום.

לחיצה על הכפתור תעביר אתכם למסך ההתחברות של Google. ייתכן שתתבקשו
להזין את הסיסמה שלכם, בדיוק כמו בכל כניסה לחשבון Google. אם החשבון
שלכם בעברית, גם המסך של גוגל יופיע בעברית.

                    [ התחברות עם Google ]
```

**English gloss:** *Right now, all your files are sent from Swenlly's Drive. You can connect
your own personal Google Drive account, and from the moment you connect, every file you upload
will be shared directly from your account. What this gives you: your files stay owned by you,
in your Drive — not only with Swenlly; Google's sharing quota is yours alone, not shared with
other Swenlly customers. What Swenlly will be able to touch, in Google's own words (the next
screen, not us, shows the exact wording — this is our approximate rendering of it): "View, edit,
create, and delete only the specific files you upload through Swenlly." That means Swenlly
cannot see, touch, or access any other file in your Drive — not your photos, not your documents,
nothing except what you upload here. What doesn't change: recipients see no difference at all —
same message, same two buttons. Nothing is deleted from Swenlly's Drive; files already shared
keep working exactly as today. Clicking the button takes you to Google's own sign-in screen. You
may be asked for your password, exactly like any Google sign-in. If your account is in Hebrew,
Google's screen will be in Hebrew too.*

**Design notes:**

1. **The exact-consent-screen caveat is load-bearing and deliberate.** I do not claim to quote
   Google's consent screen verbatim, because I cannot verify it from this environment and a
   wrong quote here is worse than an honest "approximately." **Live-credential item, same class
   as the ones in `13-orchestrator-decisions.md`:** before launch, an operator must run the real
   OAuth consent screen once and paste its actual Hebrew (or English, if Hebrew isn't offered
   for this scope) into this card verbatim. Until then this card should render the *approximate*
   sentence with the visible caveat line, never the polished sentence alone.
2. **`drive.file`-only is the whole trust argument** (FD-1's own constraint) and it is written as
   what it excludes ("לא רואה שום דבר אחר"), not as a scope name. The word "scope" and the string
   "drive.file" never appear in the product.
3. **The button copy, exactly:** `התחברות עם Google` — this is Google's own required Hebrew
   localization of "Sign in with Google" under their branding guidelines. **Engineering note, not
   a design option:** if Google's Identity Services renders its own branded button, use that
   asset and this exact label; do not hand-draw a lookalike button — Google's brand terms forbid
   it and a lookalike undermines the one thing this screen needs (that a Google sign-in really is
   happening).
4. **No configuration screen of our own between the button and Google's page**, per FD-1 ("no
   configuration for the customer beyond one click"). The explanation card above *is* the
   configuration screen — everything after the click is Google's UI.
5. **Full-page redirect, not a popup.** Recommendation to the architect: this audience's browsers
   (and filters) are exactly the population most likely to have third-party cookies restricted or
   popups blocked by default; a popup-based OAuth flow adds a failure mode (§6.3) that a
   full-page redirect avoids entirely. If a popup is chosen anyway for a technical reason, §6.3's
   fallback state is mandatory, not optional.
6. The `[ בקרוב אין תשלום נוסף ]` placeholder in the header is a reminder, not a real element —
   **do not ship a pricing claim that isn't decided.** If this tier is ever priced, this card is
   where that fact must appear; until then, omit the line entirely rather than imply "free
   forever."

---

## 3. Connected state

```
חיבור Google Drive                                    ● מחובר

מחוברים לחשבון:  🅖  ‎ישראל.כהן@gmail.com                [ ניתוק החיבור ]
חובר ב-12/09/2026, 10:14

מעכשיו כל קובץ שתעלו נשלח ומשותף מהחשבון הזה, לא מהדרייב של Swenlly.
קבצים שהעליתם לפני החיבור נשארים בדיוק איפה שהם — לא הועברו לשום מקום.

מכסת השיתופים: המכסה של גוגל היא שלכם, לא משותפת עם אף לקוח אחר של
Swenlly. אם קובץ יגיע למכסה, ניצור עותק חדש אוטומטית באותו האופן שקורה
היום — הנמענים לא ירגישו בכלום.

חשבון אישי (Gmail): נמענים בלי חשבון Google יוכלו לפתוח קובץ ששותף
אליהם אחרי הזנת קוד בן שש ספרות שגוגל שולחת אליהם. ← ראו §3.1 לחשבון עסקי.

[ ניתוק החיבור ]                                [ חיבור לחשבון Google אחר ]
```

**English gloss:** *Connected to: israel.cohen@gmail.com. Connected on 12/09/2026, 10:14. From
now on every file you upload is sent and shared from this account, not Swenlly's Drive. Files
you uploaded before connecting stay exactly where they are — nothing was moved. Sharing quota:
Google's quota is yours, not shared with any other Swenlly customer. If a file reaches the
quota, we'll create a new copy automatically, the same way it already works today — recipients
won't feel a thing. Personal account (Gmail): recipients without a Google account will be able
to open a shared file after entering a six-digit code Google sends them.*

**Design notes:**

1. **`חובר ב-{date}` is a fact, always absolute** (visual §1.4 rule), because "when did we start
   trusting my Drive with this" is exactly the kind of question a nervous owner asks later.
2. **Avatar is optional, per the task brief — I am recommending against it.** An avatar requires
   an extra scope (`userinfo.profile`) beyond `drive.file`, widening the very grant this feature's
   whole trust argument rests on minimizing. The email address alone, in `.ltr-machine` with a
   copy button (visual §1.5, §4.2), does the identification job. If product wants the avatar
   later, it's a scope-and-consent-screen change, not a free visual add.
3. **`ניתוק החיבור` is a secondary/destructive-adjacent button, not `--c-danger` solid** — per
   visual §4.1, disconnect is a reversible, safe action (it returns to the product's own default),
   so it gets the **Secondary** treatment, not **Destructive**. Reserve red for things that lose
   data; this loses nothing.
4. **Quota explanation reuses the exact mechanic and, deliberately, close to the exact wording**
   already shipped for the central-account share-cap rotation (`11-ux-flows.md` §2.1D
   `file.copy_rotated`, visual §4.17 informational states) — same idea, same owner-facing
   sentence shape, now scoped as "your quota" rather than "Google's quota" generically. No new UI
   pattern for the frontend to build; it is the same rotation card with one word changed.

### 3.1 The account-type note — exact placement and text

**The sentence (final wording, plain language, no jargon):**

> **`חשבון עסקי של Google (Workspace): ייתכן שמנהל המערכת אצלכם צריך לאשר מראש שיתוף עם אנשים
> שאין להם חשבון Google. אם זה לא מאושר, נשלח את הקובץ במקום זאת מהדרייב של Swenlly, כדי שאף אחד
> לא יישאר בלי קובץ.`**

**English gloss:** *Business Google account (Workspace): your organization's admin may need to
pre-approve sharing with people who don't have a Google account. If that isn't approved, we'll
send the file from Swenlly's Drive instead, so no one is left without the file.*

**Where it appears (three places, same sentence, different framing):**

1. **On the not-connected screen**, collapsed under a `[עוד פרטים לחשבון עסקי]` disclosure
   directly under the button — visible to anyone who wants it before they click, not forced on
   everyone.
2. **On the connected screen**, permanently visible, **only when the connected account is
   detected as a Workspace account** (see Concern 2 in §7 — detection is a backend question). A
   personal Gmail account instead shows the shorter sentence already in the §3 mockup above
   (`חשבון אישי (Gmail): נמענים בלי חשבון Google יוכלו לפתוח...`) — the same fact, stated as what
   *does* work rather than what might not, because for a personal account nothing is gated.
3. **As the specific edge-state banner** (§6.7) the moment a share actually fails for this
   reason — the general note above is a heads-up; the edge state is the honest report of it
   having happened.

### 3.2 Disconnect

Confirmation dialog (plain confirm, not the high-friction consent-mode pattern — this is a
safe, reversible action, not a legal-liability one):

```
ניתוק החיבור לגוגל דרייב?

קבצים שכבר שותפו מהחשבון הזה ימשיכו לעבוד בדיוק כמו היום — שום גישה
לא תיחסם.

קבצים חדשים שתעלו מעכשיו יישלחו וישותפו מהדרייב של Swenlly, כמו לפני
החיבור.

              [ ביטול ]              [ ניתוק החיבור ]
```

**English gloss:** *Disconnect the Google Drive connection? Files already shared from this
account will keep working exactly as today — no access is revoked. New files you upload from now
on will be sent and shared from Swenlly's Drive, as before you connected.*

**[BE] note carried from FD-1:** disconnect must revoke the stored token (crown-jewel handling —
never merely stop using it) and must not touch a single existing `permissions.create` grant on
Google's side. The two are independent operations; the dialog's second sentence is a promise the
backend must keep literally.

### 3.3 Reconnect — the token is dead

Triggered whenever the stored token fails (revoked, expired, org-policy change) — detected at the
next attempted use, not polled speculatively (no reason to spend a Google API call for a UI
state). Renders as **both** a permanent Settings state and a Home action-strip card, because a
dead connection is exactly the kind of thing L7 (heartbeat) and L8 (explicit quiet) exist for.

**Settings — section F, reconnect-needed state:**

```
חיבור Google Drive                                    ⊘ החיבור הופסק

Google הפסיקה את החיבור לחשבון ‎ישראל.כהן@gmail.com.
הקבצים שלכם עדיין מגיעים — מהדרייב של Swenlly — עד שתתחברו מחדש.
שום קובץ לא הפסיק להישלח.

                    [ חיבור מחדש ]              [ ניתוק סופי ]
```

**English gloss (this is the required honest sentence, verbatim):** *Google stopped the
connection; your files are still delivered — from Swenlly's Drive — until you reconnect. No file
has stopped being sent.*

**Design notes:**

1. **The honest sentence is the whole point of this screen and must not be softened.** Do not
   write "there's a small problem with the connection" or any euphemism — the owner needs the
   two facts in order: (a) Google, not us, ended it, and it wasn't something the owner did wrong;
   (b) nothing broke because of it.
2. **`⊘` glyph, not `△` or `✖`.** This is a distinct state from BOUNCED/QUARANTINED in the
   existing status vocabulary (visual §2.4) and should not borrow their glyphs or colours —
   reusing `△` would visually claim this is the same *kind* of event as a bounced subscriber,
   which it is not. New glyph, `--c-warning` colour family (it degrades gracefully, it is not a
   failure of the product).
3. **`[ ניתוק סופי ]`** exists because a dead token is still an unrevoked grant sitting on the
   owner's Google account; offering the same clean disconnect here (not just "reconnect") matters
   for an owner who has decided they don't want the feature anymore and found out about it via a
   failure rather than choosing it. Same confirmation copy as §3.2, dead-token variant: drop the
   "ימשיכו לעבוד" line's tense to past-continuing since it's already true.
4. **Home action-strip card** (per `11-ux-flows.md` §2.1B's table, one row added):

   | Condition | Card text | Action |
   |---|---|---|
   | Drive token dead | `Google הפסיקה את החיבור לדרייב שלכם. הקבצים ממשיכים להישלח — מהדרייב של Swenlly.` | `חיבור מחדש` |

---

## 4. Files screen / file detail

### 4.1 Files list — the drive-source badge

**Rule: the badge renders only for a tenant that has connected a Drive account at least once,
ever — including a tenant currently disconnected.** A tenant who has never touched this feature
sees no new UI anywhere in Files. This is the single most important rule in this section: it is
what keeps the feature's existence invisible to the ~majority who don't use it, per §0 rule 2.

For a tenant that qualifies, add one small badge after the filename, in the existing table:

```
שם הקובץ                                    גודל   הועלה ב-   נשלח ל-  [פעולות]
מערכת שעות תשפ"ז.pdf  [מהדרייב שלכם]        2.4MB  05/09/2026  31
שיעור.mp3             [מדרייב Swenlly]      48MB   03/09/2026  12
```

**Badge spec:** a small neutral chip, deliberately **not** the status-chip component
(visual §4.3) — this carries no legal or consent weight, so it must not borrow that component's
visual authority. `18px` tall, `--bg-sunken`, `--border-subtle`, `--text-secondary`, `--fs-100`
(12px), a 12px generic "drive/folder" glyph at the inline-start, radius `--radius-sm`. Two values
only, closed set:

- `מהדרייב שלכם` — the file lives in the connected customer Drive.
- `מדרייב Swenlly` — the file lives in the platform's Drive (shown, again, only once the tenant
  has ever connected — otherwise this is the silent, unremarked default and gets no badge at all).

No third badge for "attachment-lane files" — a file that only ever goes out as an attachment has
no Drive home to badge.

### 4.2 File detail — badge + the two-button block (unchanged)

The badge from §4.1 repeats next to the filename in the `ScreenHeader`. **Everything else in
`FileDetail.tsx`'s Region 1 (`buildPasteBlock`/`<PasteBlock>`) is unchanged, on purpose:** the
paste block's audience labels already say `למי שיש אינטרנט מסונן` / `למי שיש מייל בלבד`, never a
vendor name (`11-ux-flows.md §3.2`'s own note to `backend-engineer`), which is exactly the
abstraction that makes "which Drive backs this file" a fact that lives only in the badge and the
lane's internal resolution — never in copy a recipient or a broadcast composer sees. This is the
same `DeliveryLane` discipline ADV3 already established for NetFree/Rimon/Netspark; a customer
Drive is simply a new *lane instance*, not a new sentence anywhere.

**Region 2 (`איך זה יגיע לנמענים`) is also unchanged** for the same reason: it describes the
*recipient's* situation, not the vendor. What the recipient actually experiences is described
fully in §5 below, because that's where it does change (the sender identity on Google's own mail).

### 4.3 File audit trail — the fallback-delivery note

One new value in the existing `הערה` (note) column vocabulary (`11-ux-flows.md §2.7`,
`FileDetail.tsx`'s `copyNote` pattern), alongside the existing `עותק 2` rotation note:

| Trigger | Note text |
|---|---|
| A file request was fulfilled via the central Drive lane because the tenant's own connection was dead/paused at that moment | `נשלח מדרייב Swenlly (החיבור היה מושהה)` |

**English gloss:** *Sent from Swenlly's Drive (the connection was paused).*

This is decision-record FD-1's "never a silent failure" clause made into a ledger row, exactly
the way `file.copy_rotated` already turns an invisible Google-side mechanic into a sentence
(`11-ux-flows.md §2.1D`). **[BE]:** this requires the lane-resolution result to record *which*
storage account actually served the request, not only that it succeeded — a value that must be
wired from lane resolution through to the ledger write, per `CLAUDE.md` §3's "implemented is not
wired" rule; a fallback that happens correctly but isn't recorded is invisible to the one place
(the audit trail) an owner would go to check.

The same value also drives the Home feed sentence at send time, reusing the existing
`file.shared` template with a variant clause:

> `‎moshe@gmail.com ביקש את "שיעור.mp3". שיתפנו איתו בגוגל דרייב — מהדרייב של Swenlly, כי החיבור
> שלכם היה מושהה באותו הרגע.`

---

## 5. Recipient side

### 5.1 What changes, concretely

Nothing in **our** message changes (§4.2). What changes is the **second, foreign email** — the
one L11 already exists to pre-narrate (`11-ux-flows.md §4.5`, §3.3): Google's own share
notification. Today it arrives "from" Swenlly's central Drive account. Once the owner connects,
it arrives **from the owner's own Google account** — a different sender name and address than
anything the recipient has seen from this product before.

This matters because L11's entire job is "before Google's own share mail arrives, we have
already described it, in order" — and today's pre-narration (§4.5's mail) does not name a
sender at all, because there was only ever one possible sender. Now there are two, and the
product must say which one a given recipient will see, or the pre-narration itself becomes a
small honesty gap.

### 5.2 Updated pre-narration copy — connected-owner variant

This is a **variant of the existing §4.5 template**, selected at send time by which lane actually
served the request (the same signal §4.3's audit note reads). The unconnected/default variant is
`11-ux-flows.md §4.5`, unchanged. The new variant:

**Subject:** `הקובץ שביקשתם: {fileName}` (unchanged)

```
שלום,

הקובץ שביקשתם גדול מדי לשליחה כקובץ מצורף, ולכן {ownerName} שיתפ/ה
אותו איתכם באופן פרטי, ישירות מחשבון ה-Google Drive שלו/שלה:
{fileName} ({fileSize})

מה קורה עכשיו:

1. בדקות הקרובות תגיע לתיבה הזו הודעה מגוגל, בשם ‎{ownerDriveEmail}‎,
   בנושא שיתוף הקובץ.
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

**English gloss (delta from the base template only):** *…so {ownerName} shared it with you
privately, directly from their own Google Drive account: … In the next few minutes, a message
from Google, sent as {ownerDriveEmail}, about the shared file will arrive in this mailbox…*

**Design notes:**

1. **`{ownerDriveEmail}` is printed explicitly and in full**, not just "מ{ownerName}" — because
   the recipient is about to see an unfamiliar address in their inbox from Google, and the one
   thing that defeats phishing-hesitation here is telling them the *exact* string to expect, in
   `.ltr-machine`, RLM-prefixed per §4.0 rule 8. A recipient who has to pattern-match "some Gmail
   address" against a vague "from the owner" sentence is exactly where L11 breaks down.
2. **This is the one place in the whole product where a customer's personal email address is
   deliberately surfaced to a third party (their own recipient) as a normal, expected fact** —
   worth flagging to appsec/trust-safety as a considered exposure, not an oversight: the owner
   already consented to sharing being visibly "from" them (that is the entire point of the
   feature — files under their own name, in their own Drive), and Google's own notification would
   show this address regardless of what our email says. Pre-narrating it does not create the
   exposure; it prevents it from being a surprise.
3. **Same fallback-and-retry logic as the base template** (`שוב` re-triggers delivery; if the
   connection died between send and open, `שוב` naturally lands in the central lane, per §4.3).
4. **[BE]:** the lane resolution must expose `ownerDriveEmail` to the template layer alongside
   its existing `label`/`url` shape (`11-ux-flows.md §3.3`'s note to `backend-engineer`) — a third
   field, not a new abstraction; the platform-lane variant simply has this field unset and the
   template branch above does not render.

### 5.3 Filtered-internet recipient — unchanged

The Zoho public-link path is untouched by this feature entirely — FD-1 scopes the customer-Drive
tier to the **private-share lane** (over the attachment limit, no Google account). A filtered-
internet recipient with the public Zoho link sees no difference of any kind, connected or not.
State this plainly if asked; it is a reason this feature is cheap to ship.

---

## 6. Failure and edge states

Following `11-ux-flows.md §5.2`'s pattern — cause, blast radius, remedy, every time.

### 6.1 Consent denied (owner clicks "Cancel" on Google's screen)

```
לא התחברתם ל-Google. שום דבר לא השתנה — קבצים ימשיכו להישלח מהדרייב
של Swenlly, בדיוק כמו היום. [ניסיון נוסף]
```
*We received your request... — no, this is the owner-facing UI, not mail.* **Blast radius:**
none — this is a no-op, and the copy says so explicitly rather than showing a bare error. Renders
on the Settings section itself (the redirect returns there), replacing nothing else.

### 6.2 Partial consent (owner approves Drive access but declines the email-identity scope)

Only relevant if the OAuth request asks for a second, separable scope to read the account email
(recommendation in §3 note 2 was to avoid this entirely — if the architect nonetheless adds it,
design for the denial):

```
התחברתם ל-Google, אבל לא אישרתם לנו לראות את כתובת המייל שלכם.
זה בסדר — הקבצים כן יישלחו מהחשבון הזה. פשוט לא נוכל להציג כאן
לאיזו כתובת הם מחוברים.

מחוברים לחשבון Google (כתובת לא ידועה לנו)         [ ניתוק החיבור ]
```
**Blast radius:** cosmetic only — the connected-state screen loses the email line, everything
functional still works. **Remedy:** none needed; a `[חיבור מחדש]` implicitly re-asks both scopes
if the owner wants the email shown later.

### 6.3 Popup or redirect blocked by the browser

```
ההתחברות ל-Google נחסמה על ידי הדפדפן. [פתיחה שוב]

אם זה חוזר על עצמו: בדקו שהדפדפן לא חוסם חלונות קופצים לאתר הזה,
או נסו מדפדפן אחר.
```
**Remedy is concrete and actionable**, not "try again" alone — names the actual cause
(popup-blocking) a non-technical owner can act on. As noted in §2 note 5, a full-page-redirect
implementation removes this state's most common trigger entirely; keep the copy in reserve for
whatever residual case remains (a corporate/filter proxy interfering with the redirect chain).

### 6.4 Token revoked mid-broadcast

A broadcast in flight (F6's paced-send reality — a send can span hours or days) that relies on
the customer's Drive lane, where the token dies partway through:

```
Home action-strip card:
החיבור לגוגל דרייב שלכם הופסק באמצע השליחה. הקבצים שנותרו נשלחים
מהדרייב של Swenlly, כדי שאף אחד לא יישאר בלי קובץ.  [חיבור מחדש]
```
**Blast radius, stated honestly:** zero recipients lose the file; some recipients received it
from a different Drive than others in the same broadcast, invisibly to them (per §4.2, the
sentence they see never names a vendor). The **owner-facing** honesty is the audit trail
(§4.3) — a mixed broadcast shows a per-recipient `הערה` explaining exactly which ones fell back
and why, which is more truthful than a single blast-wide banner claiming everything used one
lane. **[BE]:** this is a live-per-request fallback decision (already required by FD-1's
"graceful fallback... never a silent failure"), not a batch-level flag.

### 6.5 Quota exhausted on the customer's own Drive

This is **storage** exhaustion (the customer's actual Drive is full), a different failure from
the share-cap velocity trigger already handled by copy-rotation (§3, `research/07`'s ~350 number)
— that one is Google throttling *shares of one file*; this one is Google refusing *any new file*
because there is no space left to write it.

```
הקובץ לא הועלה לדרייב שלכם — אין שם מקום פנוי. הקובץ הועלה לדרייב
של Swenlly במקום, וההעלאה הצליחה כרגיל. הנמענים לא מרגישים בכלום.

לפינוי מקום: היכנסו לחשבון ה-Google Drive שלכם ומחקו קבצים ישנים,
או שדרגו את האחסון אצל גוגל.
```
**Blast radius:** none to the recipient (fallback absorbs it); the owner's *next* upload will
hit the same wall until they act, so this is a persistent Home action-strip card, not a one-time
toast, until Drive quota-checking (`[BE]`, live at upload time) reports space again.

### 6.6 Connecting a second Google account (swap)

```
לחבר חשבון Google אחר?

זה יחליף את החשבון המחובר כרגע (‎ישראל.כהן@gmail.com). קבצים שכבר
שותפו מהחשבון הקודם ימשיכו לעבוד. קבצים חדשים יישותפו מהחשבון החדש.

              [ ביטול ]              [ המשך להתחברות ]
```
Same "existing shares keep working, new files use the new home" invariant as disconnect (§3.2) —
a swap is modeled as disconnect-then-connect from the owner's point of view, and the copy should
not pretend it's a different kind of operation.

### 6.7 Workspace admin blocking third-party apps

Google returns from the OAuth redirect having refused the grant at the organization level (the
owner never even reaches a consent screen, or reaches one that only offers to contact the admin).

```
מנהל ה-Google Workspace של הארגון שלכם חסם חיבור של אפליקציות
חיצוניות כמו Swenlly. הקבצים ימשיכו להישלח מהדרייב של Swenlly, בדיוק
כמו היום — אין כאן שום דבר שדורש טיפול דחוף.

אם תרצו לחבר את הדרייב העסקי שלכם, יש לבקש מהמנהל אצלכם לאשר את
Swenlly. אפשר להעביר לו את הפרטים הבאים:                [ העתקת הפרטים ]

┌──────────────────────────────────────────────────────┐
│ בקשה לאישור אפליקציה ב-Google Workspace                │
│                                                        │
│ שם האפליקציה: Swenlly                                   │
│ ההרשאה המבוקשת: גישה רק לקבצים שהמשתמש מעלה דרך        │
│                  Swenlly (Google Drive — drive.file)   │
│ לאישור: מסוף הניהול של Google Workspace ← אבטחה ←       │
│         בקרת גישה של API ← אפליקציות מורשות של צד שלישי │
└──────────────────────────────────────────────────────┘
```

**English gloss:** *Your organization's Google Workspace admin has blocked third-party apps like
Swenlly from connecting. Files will keep being sent from Swenlly's Drive, exactly as today —
nothing here needs urgent attention. If you'd like to connect your business Drive, ask your
admin to approve Swenlly. You can forward them the following: [app name, scope requested, where
to approve it in the admin console].*

**Design rationale:** this reuses the product's own established pattern — the invitation block
(§4.10 of the flows doc) is "a ready-made block the owner pastes somewhere else because they are
the messenger to a person the product cannot reach directly." An admin-approval block is the same
shape aimed at a different intermediary. **This is the one new component this feature needs from
`ui-visual-designer`** beyond the drive-badge chip — everything else reuses existing primitives.
**[BE]/architect:** the exact admin-console path (`Security → API controls → …`) must be verified
against Google's current console before shipping; console paths move, and a wrong path here
actively wastes a non-technical owner's one shot at getting their IT person to act.

---

## 7. Hebrew / RTL specifics for this feature

Everything in `11-ux-flows.md §6` and `15-visual-system.md §1.5/§3.4` applies unchanged. Specific
to this feature:

1. **The connected Google email is a machine string** — `.ltr-machine` + copy button, every time
   it appears (settings header, the reconnect card, the mail templates' `{ownerDriveEmail}`,
   RLM-prefixed on its own line in plain text per §4.0 rule 8). It is the single most-repeated new
   LTR-in-RTL string this feature introduces and the one most likely to be hand-typed wrong by an
   owner reading it off a screen to someone over the phone — the copy button is not optional
   here.
2. **The drive-source badge's Hebrew (`מהדרייב שלכם` / `מדרייב Swenlly`) never truncates.** Per
   visual §4.3's chip rule ("the word is never omitted... if the column is too narrow, the column
   is too narrow"), the Files table's filename column must reserve room for the badge at all
   breakpoints, including the stacked-list mobile layout (visual §4.9), where it renders beneath
   the filename like a status chip does today.
3. **The IT-admin paste block (§6.7)** is the one piece of copy in this document aimed at a
   reader who is *not* the Haredi business owner and may not be Hebrew-first at all (an IT admin
   at a Workspace org could be anyone). It is still rendered RTL by default (it lives in our
   Hebrew UI) but every machine value inside it (`Swenlly`, `drive.file`, the console path) is
   `.ltr-machine`-isolated exactly like any other technical string in an otherwise-Hebrew block,
   per the `quote-verbatim` pattern's own reasoning (visual §4.7) — a mixed-script technical
   block needs `unicode-bidi: plaintext` on its container so the admin can copy-paste it into an
   English admin console without a stray RLM character riding along.
4. **Avatar (if ever added):** per visual §3.4's mirroring rule, an avatar image is a **never-
   mirror** element, same class as a logo or brand mark.

---

## 8. Concerns for the founder

**1 — The consent-screen quote in §2 is my best-effort translation, not a verified one, and it
must not ship as-is.** I do not have access to Google's live OAuth consent screen from this
environment. The visible "approximate wording, verify before launch" caveat in the not-connected
card is the honest hedge; the actual fix is a live-credential item, same class as the ones
already tracked in `13-orchestrator-decisions.md`'s live-credential list — add this one to that
list: *the exact Hebrew (or fallback English) string Google's consent screen shows for the
`drive.file` scope, captured from a real OAuth flow.*

**2 — Personal-vs-Workspace detection is a backend/architecture decision I am designing around,
not making.** §3.1's account-type note assumes we can tell the two apart automatically (the
common technique is the `hd` claim on the OAuth ID token, present only for a Workspace-hosted
account). If that detection turns out to be unreliable or absent, §3.1's three placements need a
fallback: ask the owner directly, once, at connect time ("האם זה חשבון Gmail אישי או חשבון
Google Workspace של העסק?") rather than silently defaulting to the wrong sentence. I would rather
ask one extra question than tell a Workspace owner the personal-account sentence and have their
first real share silently fail for the reason §6.7 exists.

**3 — "Files uploaded before connecting stay where they are" is a design decision I am making
without an architecture doc to confirm it against.** No `17-drive-connection-architecture.md`
existed when I started this doc (task brief flagged this as possible). I chose **no migration on
connect or disconnect** because migrating existing files would (a) be an invisible, irreversible
bulk operation on Google's infrastructure the moment an owner clicks one button, which is the
opposite of everything §0 asks for, and (b) silently change file identifiers Google Drive shares
depend on — the exact failure `13-orchestrator-decisions.md` ADV4 was written to prevent ("provider
ids never used as durable file identity" — a migration would violate that at the moment of
migration, not just in theory). **If the architect's parallel document assumes migration, that is
a real disagreement to resolve before build, not a detail to reconcile after.**

**4 — The share-cap rotation and the storage-quota-exhausted state (§6.5) are two different
failure modes that will look identical to an owner if the copy isn't precise, and I want that
distinction protected through implementation.** One is "too many people, make a copy" (invisible,
already-shipped, no owner action needed). The other is "no room at all, ask Google for space or
delete something" (needs the owner to act). Conflating them in a shared error-handling code path
would produce a `[BE]` bug that reads to QA as "handled" while giving the owner the wrong of the
two remedies.

**5 — I recommend against ever adding the account avatar or display name beyond the email
address**, not just as the default (§3 note 2) but as a standing recommendation: every scope this
feature asks for beyond `drive.file` is a fact on the OAuth consent screen the owner has to
evaluate, and "why does a mail-marketing tool want my profile photo" is a reasonable objection to
a screen this product needs the owner to trust on sight. The email address alone answers "whose
Drive is this" completely.

**6 — This entire feature should not ship past the design gate without the architect's document
existing and reconciled against this one, and without appsec/red-team's pass on the OAuth
callback and token storage**, exactly as FD-1's own closing sentence already says. I am
flagging it here anyway because Concern 3 above is a concrete, non-hypothetical case where the
two docs could disagree in a way that changes what gets built.

---

## 9. Handoff notes

**To `software-architect`:** §0 rule 2 (badge/UI gated on "ever connected"), §3.3's token-dead
detection point (at use, not polled), §4.3's per-request lane-served field wired to the ledger,
§6.4's per-recipient (not per-broadcast) fallback granularity, and Concern 3's no-migration
decision are the load-bearing assumptions this doc makes about the data model. Flag any of them
that don't hold.

**To `ui-visual-designer`:** one new chip (§4.1, the drive-source badge — deliberately not the
status-chip component), one new card pattern (§3.3's reconnect state, new glyph `⊘`, `--c-warning`
family), and one new paste-block variant (§6.7's IT-admin block, same `.paste-block` styling as
the file two-button block, visual §5.1).

**To `frontend-engineer`:** every `[BE]` marker above is an API/data expectation, load-bearing
ones are §4.3 (lane-served field on the ledger row and feed event), §5.2 (`ownerDriveEmail` on
the lane resolution result), and §6.5's live quota check at upload time.

**To `appsec-engineer` / `ai-red-team`:** the OAuth callback and token custody per FD-1's own
closing line; Concern 3's file-identity-stability question is exactly the kind of thing that
should be a fail-closed interlock (per `CLAUDE.md` §3) if the architecture doc doesn't already
guarantee it, not a note.

**To `qa-engineer`:** the two failure modes in Concern 4 must have distinct test fixtures (do not
let one fake stand in for both); §5.2's mail template needs the same "view as `text/plain` only,
confirm fully actionable" pass as every other transactional template (`11-ux-flows.md`'s
handoff to QA); §4.1's badge-gating rule ("never shown to a tenant that hasn't connected") is a
one-line regression test worth having on its own, because it is the rule most likely to be
"cleaned up" away by a future contributor who doesn't know why it's there.
