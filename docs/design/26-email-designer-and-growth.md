# 26 - Email designer and growth features

What was added so that Swenlly covers the features owners expect from a mail platform, without weakening
anything the filtered-mail product rests on. Comparison and backlog: `docs/product/45-mailerlite-gap.md`.

## 1. Designed messages

A message is either plain text (as before) or a **design**: typed blocks, never HTML (`domain/design/model.ts`).
`bodyText` of a designed message is derived by the server; the HTML is rendered per recipient at send time by
`domain/design/render.ts` from the same blocks, so text and HTML cannot disagree. Pictures: section 9.

- Blocks: hero, heading, text, list, button, callout, product, coupon, event, columns (2-3), quote, divider, spacer, file, picture, pictureText,
  and four made of rows: prices (list or menu), details (label and value), steps (up to 12), stats (up to 4 numbers).
- Looks: hero `dark|light|frame|side`, heading `rule`, button shape `pill|wide`, divider `short|dots`, and `band: tint` on any block
  (neighbours that have it share one soft section). An ordinary look is left out of the block, so older designs keep their digest.
- Theme: 14 palettes, optional `accent` (`#rrggbb`, darkened until readable), font `modern|classic`, `masthead`, `preheader`.
- Limits: 60 blocks, 30 list items, text 5000, short fields 200, button label 60.
- Inline marks in long text fields: `**bold**`, `__underline__`, `^^italic^^`, `==accent==`. URLs are linked automatically and stay visible.
- Merge fields: `{שם}` and `{שם|fallback}`, `{שם פרטי|fallback}`, in subject and text. No fallback = warning L-13.
- A `reply` button opens a mail to the owner. It works for readers with no browser. A `link` button prints its address under it.
- `showTo` shows a block to people in / not in one group (dynamic content). A message made only of such blocks is refused (L-14).
- A file block carries only `fileId`; the server writes name, size and request address. Not allowed in templates.

API (all session, writes owner only):

| Route | Notes |
|---|---|
| `POST /api/broadcasts` `{subject, design?, bodyText?, subjectB?, audienceKind?, audienceGroupId?}` | design or bodyText required |
| `PATCH /api/broadcasts/:id` | same fields; `design: null` turns it into plain text keeping the derived words; `bodyText` on a designed draft is `409 draft_is_designed` |
| `GET /api/broadcasts/:id/preview?name=&group=<id>\|none` | `text/html` for an iframe, 404 when not designed |
| `GET /api/templates/:id/preview`, `GET /api/design-gallery/preview?key=` | same document |
| `GET /api/design-gallery` | the ready designs as a list: name, topic, subject, search words, no design |
| `GET /api/design-gallery/item?key=` | one of them with its design, also in the owner's brand when there is one |
| `POST /api/design/preview` `{subject, design}` → `{id, bodyText}`, `GET /api/design/preview?id=` | a template on screen before it is saved. Checked like a saved one, kept in this process's memory for half an hour for the person who sent it, stored nowhere. A second web process does not share it |
| `POST /api/design/from-text` `{subject, bodyText, palette?}` | `{design}`; deterministic, no model, stores nothing |
| `POST/PATCH /api/templates` | accept `design` |
| Errors 400 | `design_invalid {path, problem}`, `design_file_not_found`, `design_file_unavailable`, `design_group_not_found`, `design_too_long`, `template_has_file_block`, `template_has_condition` |

The preview answers carry their own CSP (sandbox, no script, no network, framed by this origin only). Frame them with
`<iframe sandbox="" src=…>`. They are the real renderer's output, footer included.

## 2. Sending

- `POST /api/broadcasts/:id/schedule` accepts `at` (ISO, not past, up to a year). A chosen time is kept to the minute; the cancel window is only a minimum, counted from the click.
- A message scheduled ahead is counted against the plan again when it leaves (migration 0354). If the plan no longer covers it, it pauses with
  `plan_limit` and the owner is told. It can be reviewed and scheduled again.
- `subjectB`: half the recipients get each subject. The report has `variants`. We report facts per half and do not pick a winner.
- Shabbat and festivals: broadcasts and automations wait (`BROADCAST_REST_PAUSE`, `lib/restTimes.ts`). `review.restUntil` and
  `heldUntil` say until when. It is a scheduling window, wider than any published time, and never worded as a ruling.
- `POST /api/broadcasts/:id/duplicate` and `/resend-missed` return a new draft `{broadcast, droppedFiles, droppedConditions, groupId?}`.
  `resend-missed` makes a smart group of people the message was never sent to (`409 broadcast_not_sent` unless sent or cancelled).

## 3. Smart groups

`POST /api/group-rules/preview {rule, sample?, groupId?}` returns `{matching}`, and with `sample: true` a few of the people; `POST /api/groups/:id/rule {rule|null}`; `POST /api/groups/:id/refresh`.
A rule is up to 8 conditions, match all, any or none; or up to 5 such sets, themselves matched all or any (`{match, conditions:
[{kind: 'set', match, conditions}]}`). The kinds are listed in `domain/groups/conditions.ts`, each a fact we hold: opens and clicks
are never asked about. A "not" holds for a person who has no value. `GET /api/group-rules/options` names what a condition can point at,
and what a saved one points at after it is gone. A refusal says where: `field: 'conditions.0.conditions.2'`. Members are ordinary rows refreshed when the owner opens the group or the send
review, and frozen while a scheduled send points at the group, so what is reviewed is what is mailed (decision O6 holds).
Groups are locked in one order everywhere: the automations a rule asks about, then the group and every smart group its rule reads, by id, in one
statement (`lockGroups`; several at once through `refreshSmartGroups`). What is asked by address is asked once for everybody. `file` and
`file_count` are files we sent on request, `mailed` and `mail_count` are campaigns and automation mail, `bounce_count` counts messages, and
`wrote` and `activity` leave out mail a program wrote (`inbound_messages.automated`, set when it arrives).
Errors: `rule_invalid`, `rule_too_long`, `rule_too_many_sets`, `rule_group_is_smart`, `automation_in_rule` (deleting an automation a rule asks about), `group_has_members` (a hand-picked list is never replaced), `group_used_in_rule`, `group_is_smart`,
`group_triggers_automation` (once an automation that greets the group has been turned on, a new rule would mail people who were there all along).

## 4. Automations

### 4.1 The model, and why it changed

Until migration 0385 an automation was **stateless**: one sweep asked, for every message, "whose trigger fell N minutes ago and who has not
had this message". That is small and hard to break, but it cannot answer the questions a flow with conditions asks.

| Question | Stateless sweep | A row per person ("run") |
|---|---|---|
| "If they asked for the file" | Re-asked every minute, so a person can take the yes path today and the no path tomorrow | Asked once, at its time; the answer is stored |
| Add to a group, tell the owner | No memory that it was done, so done again each minute, or never | A log row per person and step: once |
| "Stop when they ask for the file" | Only while the event is still true at the next look | The person's run is closed, with the reason and the place |
| Numbers per step: waiting, left and why | Cannot be computed | A count over the runs |
| Cost per minute | Every trigger event in the window, for every step | Only runs whose next step is due |
| Risk | None new | State can drift from the edited flow, so it is recomputed at every activation |

We took the row per person, and kept what made the old one safe: a message is still a broadcast row with its own gates, the unique key on
`broadcast_recipients` is still what makes "at most once" true, and times still count **from the trigger**, not from the previous step.
Counting from the trigger is also what makes branches simple: the yes and no paths rejoin by themselves, because the steps after them have
times of their own.

**Branching, at first one level.** (Now two: section 4.6.) A condition has a yes path and a no path; a path held messages and actions, not another condition. Conditions can
follow one another on the main line. Deeper trees would add no new kind of send, but an owner approving the flow must be able to read all of
it: with one level there are at most two versions between any two points, and the whole flow fits a plain list on a phone.

### 4.2 Data

`automation_steps` (kind `message | check | add_to_group | remove_from_group | notify_owner`; for a message the id IS the broadcast id),
`automation_exits`, `automation_runs` (one person going through once; `next_step_id`, `next_due_at`), `automation_run_steps` (what happened to a
person at a step). `broadcasts.step_position / delay_minutes / step_since` moved to `automation_steps` (0386 copies them, then drops them).
`broadcast_recipients.occurrence` is 0, the year for a yearly automation, or the number of the go when the owner chose "again".

### 4.3 The sweep (`domain/automations/sweep.ts`), once a minute

For each active automation, under a row lock that a second worker skips (`FOR NO KEY UPDATE SKIP LOCKED`):
1. Refresh the smart groups the flow reads.
2. **Leave**: not active any more, left the trigger group, or an exit rule holds. Messages of theirs still waiting to go out are dropped too.
3. **Enter**: one run per trigger event after the activation. Up to 5,000 people per step per minute; the rest in the next minute.
4. **Move**: steps in order. A condition stores its answer. A message puts the person in the ordinary send queue, within the plan. An action runs once.
5. **Finish**: nothing next and nothing waiting to go out.

The send job repeats step 2 at the start of every batch and again for each person as their turn comes, so a message held over Shabbat, or a long batch, is checked when it leaves.

- Who a step is for is part of the selection itself (`readyFor` in `sweep.ts`): not late, and not in the flow before the step was added. Marking the others is
  bookkeeping, one batch at a time, and nothing depends on it having finished.
- A message or action more than 7 days late is dropped; a condition is always answered, because the steps after it need the answer.
- A step added while paused applies only to people who enter after it was added.
- **People halfway through when 0386 runs** need no conversion: the first sweep opens their runs from the same events, and a message they
  already have is marked as such, never sent again.
- Someone who leaves the list, or the trigger group, stops there. If they come back they go again, but never get the same message twice. At most 5 rounds.
  A message that was still in the queue when they left (`automation_left`) never went out, so it goes back in the queue when they return.
- `file_requests.created_at` comes from the database clock, so the file triggers read `resolved_at` (when the file was granted, injected clock).

### 4.4 Conditions, exits, actions, triggers

- **Conditions**: asked for a file (one, or any), is in a group, got a message (a mailing that went out, or an earlier message of this flow).
- **Exits** (up to 5): asked for a file since entering; is in a group. Leaving the list is always an exit, and so is leaving the trigger group.
- **Actions**: only plain groups can be changed. While a scheduled mailing holds a group still, the change waits for it, so the owner's reviewed
  list does not move. The owner notice gathers people: at most one mail an hour per step, never on Shabbat or a festival.
- **Loops**: turning on is refused when a change of group could lead, through other active automations or smart groups, back to this one.
  The limit of 5 rounds stands behind that check.
- **Triggers**: subscribed, joined a group, asked for a file, asked for any file, a fixed date (everyone who is on the list at that moment), and a
  yearly date. A fixed date is the one trigger that mails people who are already on the list, so the review says how many. It must be in the future.
- **Yearly date** starts from one of the owner's date fields, at 09:00 Israel time on the day; 29 February is 28 February in a plain year. The field cannot
  be deleted while an automation starts from it.
- **Again** (0387, `automations.repeat_months`): once per person is the default. With N, somebody who comes back (rejoins the group or the list, asks again)
  goes through again if their last go is over and at least N months, counted in days, passed since it began. Each go has its own `occurrence` (0, 1, 2),
  so the unique key still holds each message to once per go. A group by date ("birthday this week") takes at most 11 months, and fewer when its
  rule spans many days (`maxRepeatMonths`): somebody can begin on the last of those days, and next year the group opens on the first. Refused on saving and on activation. `repeat_since` keeps the choice from reaching back to returns from before it was approved.
  A return that comes too early is not kept for later. For a group filled by a date the screen warns when "once" is chosen, and suggests half a year:
  the week can open days earlier next year, and "12 months" would then miss it.

### 4.5 API

`GET/POST /api/automations` (`GET` also returns `dateFields`), `GET/PATCH/DELETE /api/automations/:id` (`PATCH` takes `name`, `trigger`, `exits`, `repeatMonths`),
`POST …/steps {kind?, delayMinutes, parentId?, path?, …}`, `PATCH/DELETE …/steps/:stepId`, `POST …/activate {reviewDigest, acknowledgeWarnings}`,
`POST …/pause`, `POST …/duplicate`, `POST …/steps/:stepId/duplicate`, `GET …/trial?subscriberId=&startAt=&yes=&no=`.

`steps` is one flat list in the order things happen; a step inside a path has `parentId` and `path`. Per step: `sent`, `waiting` (in the send
queue), `upcoming` (it is their next step), `left` (stopped just before it, by reason), `skipped`, and `answers` for a condition.
The digest covers the trigger, the exits, the choice to go again, every step with its time, place, condition and action, the content of every message, and the rule of
every smart group the flow reads, a group that only a block of a message is shown to included.
Activation answers `flow_refused {problems}` for a step that points at something gone, a loop, a date that has passed, or a choice of months too long for a group by date (`repeat_too_long {max}`); `trigger_busy` while a scheduled send
holds its smart group still. `GET /api/automations/:id` also returns why nothing goes out (`sendingStopped`), the waiting mailing that holds its smart group (`heldBy`),
and the names of others that are on with the same start (`alsoOn`), which the dialog that turns it on says in one line. Everything is edited while OFF (`409 automation_active`). Messages that reached people cannot be deleted, and
one that is on its way to somebody cannot be removed yet (`409 automation_still_sending`). Once
activated, the trigger is fixed (`409 automation_trigger_fixed`).

**The trial** walks the flow for one person, or for a made-up one whose answers the owner picks, and returns each step with its date, moved past Shabbat and
festivals. It is a `GET`, runs the same ordering and the same conditions as the sweep, and writes nothing. A condition on a smart group is asked for the day it
comes, with the messages the flow itself will have sent by then counted in (`wouldFit`), so the trial also says when our own mail has moved the person out.

**Who a message reaches when switched on again.** People whose message fell due in the last 7 days, pause included, and who have not received it.
The screen says so: a different sentence before the first activation (`onlyNew`) and after it (`onlyRecent`). Groups named by a part's `showTo` are refreshed
in the same sweep, except while a waiting or paused mailing uses the group. The welcome recipe starts on day 3, because the confirmation mail already welcomes.

### 4.6 More starts and steps, conditions two deep, and the map

**Starts.** The rule of each is one query in `EVENTS` (`sweep.ts`); a person enters once for each real event.

| Start | The event | Ends by itself when |
| --- | --- | --- |
| `left_group` | a row of `group_departures`, written by a trigger on `group_members` whoever took them out | they are back in the group (`came_back`) |
| `field_set` | the field got another value (`updated_at` moves only with the value), any or a given one | a given value is no longer there (`field_changed`) |
| `form_confirmed` | a confirmed request of that form, a test excluded; people already on the list too | never |
| `date_offset` | the day N days before or after a date field, at 9:00. `occurrence` is the date itself, so a date that moves is a new event, unless something already went out and it moved by fewer than N days (at least 7, at most 21, so weekly, monthly and yearly dates are new ones) | the date is another (`date_changed`) |
| `quiet` | N days (7 to 730) since the last sign: joining, a file request, or a verified mail to the system address that no machine wrote. The same meaning, from the same query, as "no sign of life" in a smart group | a new sign (`active_again`) |

A change the flow itself makes never ends it. Only events after the first activation count. `date_offset` also reaches people already on the
list whose day is still ahead, and `quiet` leaves out whoever had already passed the N days; the screen says both. Opens are not a sign of life because we
do not have them, and answers that go to the owner's own mailbox are not seen: the screen says that too. Shabbat can push a "one day before" past the
date, so the picker advises a few days.

`group_departures` has no clock of its own: every tenant transaction carries the injected time as `app.now` (`db/pool.ts`).

**Steps.** `move_to_group` (one step, so nobody is ever between the groups), `set_field`, `clear_field`. "Copy to another group" is `add_to_group`. A form, a field or a
group an automation depends on is refused deletion, with the automation's name. `findLoop` follows groups in, groups out, field values and smart groups that read
either.

**Conditions: two deep, not three.** A person's place is one step and the answers behind them are rows, so depth is not a question of correctness.
Two is what can still be read, and what `STEP_ORDER_SQL` orders with two joins. Deeper is refused (`automation_check_in_path {max}`).

**A wait is not a step.** Times stay counted from the start, so a late sweep never pushes the rest of a flow. The map shows the difference between two steps
as a wait; changing it sends `delayMinutes` with `shift: 'following'`. One result is said on the map: after a condition the main line goes on at its
own time, even while a longer way is still going.

**The map** (`apps/web/src/components/flowMap.tsx`, `lib/flow.ts`) is nested lists and buttons placed by CSS, with logical properties, so it mirrors and can be walked
by keyboard. The list view edits the same flow. For it the API takes `afterId` (stand right after), `beforeId` on a new step (stand right before; what follows waits when the new
step is later), `shift: 'inside' | 'following'`, and `DELETE …/steps/:stepId?inside=1` for a condition with what it holds. Moving a step changes only its
own time, and undo is a `PATCH` back.

### 4.7 Who must not be written to by mistake

**The rule behind all of this: skip a person sooner than send a wrong mail.**

- **An event found by comparing has no time of its own.** A smart group is only looked at while something reads it. When it was not looked at for more than
  7 days, whoever left it gets a departure of unknown time (dated 1970), and whoever is new in it entered at an unknown time: neither starts anything. Only the first
  turning on dates people back; after a shorter pause whoever came in is greeted, as in a plain group.
- **A mailing that waits holds the list, not the clock.** While a mailing to a smart group is scheduled, or a block of one is shown to it, its members do not
  move. The rule is asked all the same, and whoever it would move is written down with that day (`smart_group_waits`, 0443; `rule_looked_at`). When the mailing has
  gone they are moved with that date: whoever came in during the last 7 days is greeted, and whoever came earlier is not.
- **Our own mail is not the person's doing.** "Not mailed yet", "not mailed for 30 days", "joined this week": a message of ours, or a day that passes, takes people out of
  such a group. So when the rule of the start group can lose people that way, leaving it does not end the series (`movesByItself` in
  `groups/conditions.ts`, decided for every kind and direction), and the screen says so. In a rule that mixes this with something the owner changes, leaving never ends it. The same for coming back, when the start is leaving.
  "Again" on such a group is no circle: a new go begins at most once in the owner's months, whoever moved the person.
- **Off the list is not an event.** Leaving a group counts only while the person is on the list, and coming back to the list is neither a new value nor a new
  membership.
- **After a hold, one at a time.** While an automation is off, the account waits for approval, the allowance is used up, or it is Shabbat or a festival, messages pile up. The late rule drops what is
  over 7 days late; of the rest a person gets one. The next is not queued before that one has LEFT, and then waits half the planned time, at most half a day (`NOT_ON_THE_HEELS`).
- **The reason is said** (`sendingStopped`: `approval`, `inactive`, `people`, `quota`), before turning on as well, from the same function the sweep's allowance uses.
- **A corrected date is not another event**, for `date_offset` and for a birthday (`yearly_date`): within a year it is the same go, and across the new year a day less
  than 21 days from one that was mailed for is left out.
- **A field the flow writes itself** never ends the run that wrote it. A step moved to another place keeps the answers a person already has: whoever went
  the other way does not enter it.
- **One automation cannot stop the others.** Each is swept in its own transaction. One that fails is logged, waits longer each time (`sweep_failures`,
  `sweep_retry_at`, 0442) and raises `automation.failing`. A deadlock is tried twice more at once.
- **One order of locks**: every group a sweep or an activation touches goes through `refreshSmartGroups` (`domain/groups/rules.ts`).
- **`group_departures` is pruned** once no automation can still read a row.
- **Every start is measured with 50,000 people** (`automation-scale.test.ts`). An address compared under row security cannot use an index, so a question about addresses
  is asked once for everybody and never per person.
- **Every kind of condition is tried as a start, and every hold for less and for more than 7 days** (`automation-starts-from-rules.test.ts`). A new kind fails there until it is decided.
- **The trial and the sweep are two implementations of one flow**, so `automation-walk.test.ts` compares them over random flows, changes while off, and answers.

**Copies.** `POST …/:id/duplicate` and `POST …/steps/:stepId/duplicate` read what the steps are and never who went through them. A copied automation is off, was
never on, and can be made while the original runs. A copied step stands right after the original at the same time, a condition with all that is inside it; a condition
that asks about a message copied with it asks about the copy. An editor may do both; turning on stays the owner's.

`broken` on a step, an exit and the trigger marks what turning on would refuse because it is archived or gone.

## 5. Reports and export

`GET /api/reports`: 12 months of joined / left / bounced, the last 20 broadcasts and automation steps. There are no open or
click numbers and there never will be: filtered mail blocks the pixel. `fileRequests` (asked for a file within 7 days) is
the honest interest signal. `GET /api/subscribers/export.csv` is owner only, formula-safe and logged.

## 6. The assistant and designs

`design_draft` (new or rewrite) and `list_drafts`; `get_draft` / `get_template` return `design`. The model sees and writes blocks from one
table (`tools/designBlocks.ts`); `parseDesign` is the control. Rules, each with a regression test in `test/integration/RT-designer.test.ts`:

- Placeholders must stay visible to the reader, and nothing may be glued to one: `⟦כתובת 1⟧.evil.example` is another address.
- The message is also checked as it is read, block after block, so a phone number cannot be split over two blocks.
- A design it cannot hold whole (a block for some readers, too long, a split contact) or a plain draft with a file is not shown at all.
- It cannot add or drop a file block, choose who sees a block, or write an unsubscribe line, a label or a sender identity.
- Automation steps are not its drafts, in the tools and in the database policy.

**Checks read the final text.** `readAs()` gives each field as a reader gets it: folded (NFKC), invisible characters and marks removed, spaces collapsed, with
a name and without one. Token edges, the PII scan, the split-phone check and the "still visible" check run on those, the last after `parseDesign`.
`lockedWords.ts` lists every opt-out, label or identity phrase; only phrases that were not there before are refused, and a link beside the phrase counts as part of it. The split-phone check
needs a real Israeli prefix and length and ignores prices, dates and hours: "must pass" cases sit beside the attacks in `RT-designer`.

**Known limit, for the founder.** The contact detector (`piiDetect.ts`) still reads some lists of numbers inside ONE field as an identity or
phone number: `180 ₪, 360 ₪, 1,800 ₪`. The assistant is told `contact_detail_in_text` and has to put them on separate list lines, which passes.
Loosening the detector means accepting that a number written as prices could pass to the model; earlier such holes were founder decisions.

## 7. Lint added here

L-13 name field with no fallback; L-14 nothing for everyone, or a missing group; L-15 sample words of a ready design left in: every one is counted and listed, and a real send is blocked (a template, a test, a list already fixed, and words only the first fifteen designs had, are warned); L-16 HTML over 90 KB warns and over 96 KB blocks (Gmail cuts at about 102 KB, footer included, and the way out with it). Merge fields are linted
both as typed and as a reader with no name gets them. L-04 accepts a button only in our own renderer's output, with its whole address printed.

## 8. Rolling it out

`release.sh` decides the order, not the person at the keyboard. `db/release-notes.txt` says of every migration from 0351 on whether the release before
it can keep running on the new schema, and why not. That file is the list; it is not repeated here. When one that says `stop-first` is pending the
script stops **web and worker**, dumps, migrates, and starts the new release. The old image is never started again after that; the way back is the dump,
and the script prints the commands. All the others are applied while the old release serves.

**A new migration must answer the question**: a line in the file, `-- release: stop-first` or `-- release: compatible`, or a line in `db/release-notes.txt`
(the only choice once the file may have been applied somewhere, because files are checksummed). `release-notes.test.ts` fails without an answer. Ask it this way:
if the release before this one runs for ten minutes on this schema, with rows the new release wrote, does it break, or mail something wrong?

0351 checks the whole `broadcast_recipients` table once, under a lock.

## 9. Pictures and brand

**They travel inside the message.** Our readers' filters stop addresses, and a remote picture can follow the reader. So a picture is a part of the
message (`multipart/related`, `cid:`), each one once, however many blocks show it. `OutboundMessage.inlinePictures` carries them. SES and the
fake support it. Brevo documents no inline part, so its adapter refuses, the lint blocks before that (`picturesSupported`), and the screens say so.

- Blocks: `picture {picture, size, caption, url}`, `pictureText {picture, side, title, text, url}`; `hero` and `product` take an optional `picture`;
  `hero.look: 'dark'`; `design.logo` stands in the masthead, with the business name as its words.
- `picture` = `{pictureId, sha256, width, height, bytes, kind, alt}`. The browser sends the id and the words; the server writes the rest.
- Words are required (`alt`, 200 characters) and are in the text part. Text is never drawn onto a picture: it is live text on a solid colour beneath it.
- Words that show nothing (invisible characters only) are no words.
- Limits: 250 KB a picture, 600 KB a message, 2 million pixels, JPEG and 8-bit PNG. An account keeps 500 pictures in its library and 150 MB in all, hidden
  ones included (`picture_library_full`, `picture_storage_full`), and adds 200 an hour (`picture_uploads_paused`, 429).
- The browser shrinks and re-encodes; the server checks the bytes and removes metadata again. A PNG must unpack to exactly the pixels it declares, with
  nothing after them; it is unpacked in zlib's own thread.
- **Frozen.** Bytes behind an id never change and the digest covers `sha256`; the send refuses bytes that do not match. A picture in use that is
  deleted leaves the library only. An unused one is deleted with its bytes, and a hidden one 30 days after it was hidden if nothing uses it by then
  (`purge_outbound_sends`). If a picture is gone or changed when the message leaves, the mailing pauses with `picture_missing` and the owner is told.
- **Files.** An attachment goes out under the name in the approved block. A plain message holds only the file's id, so renaming answers
  `409 file_name_in_use` while one is scheduled, sending or paused. The pictures' weight counts when a file is attached.
- `GET .../preview?pictures=off` is the message as a reader sees it when every picture is removed: the "כשהתמונות חסומות" button in the preview.
- L-01 warns for our own pictures and blocks everything else. A logo alone is only mentioned (`info`): nothing to acknowledge.

| Route | Notes |
|---|---|
| `GET /api/pictures?q=&offset=` | `{pictures, total, hasMore, limits}` |
| `POST /api/pictures` | multipart `file`, `name`, `altText` |
| `GET/PATCH/DELETE /api/pictures/:id` | `{picture, uses, usesTotal}`; `{name?, altText?}`; `{removed, kept}` |
| `GET /api/pictures/:id/image` | the bytes, owner session only; the browser asks again every time (`no-cache`, `ETag`) |
| `GET/PATCH /api/brand` | `{brand, saved}`; body `{palette, accent, font, masthead, logoPictureId}` |
| `GET /api/files?q=&offset=&limit=&hidden=1`, `PATCH /api/files/:id` | `{name?, hidden?}`; hidden = off the list, sent links go on working |

**Brand** is copied into a message when it is made. A later change of the brand never reaches a message that exists; the editor offers it.

**The assistant** sees a picture as an opaque id and its words (`list_pictures`, tokenised, untrusted), never the bytes. It may place a library picture.
It may not drop or invent one, and the logo and the look survive its edits.

**English.** New blocks take side and alignment from one value (`Direction` in `render.ts`), and the words the renderer adds are in `design/words.ts`.
Older blocks still have `text-align:right` and `dir="rtl"` written in them.
