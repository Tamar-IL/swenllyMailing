# 26 - Email designer and growth features

What was added so that Swenlly covers the features owners expect from a mail platform, without weakening
anything the filtered-mail product rests on. Comparison and backlog: `docs/product/45-mailerlite-gap.md`.

## 1. Designed messages

A message is either plain text (as before) or a **design**: typed blocks, never HTML (`domain/design/model.ts`).
`bodyText` of a designed message is derived by the server; the HTML is rendered per recipient at send time by
`domain/design/render.ts` from the same blocks, so text and HTML cannot disagree. Pictures: section 9.

- Blocks: hero, heading, text, list, button, callout, product, coupon, event, columns (2-3), quote, divider, spacer, file, picture, pictureText.
- Theme: 8 palettes, optional `accent` (`#rrggbb`, darkened until readable), font `modern|classic`, `masthead`, `preheader`.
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
| `GET /api/templates/:id/preview`, `GET /api/design-gallery`, `GET /api/design-gallery/preview?key=` | same document |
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

`POST /api/group-rules/preview {rule}` returns `{matching}`; `POST /api/groups/:id/rule {rule|null}`; `POST /api/groups/:id/refresh`.
Up to 5 conditions, match all or any. Members are ordinary rows refreshed when the owner opens the group or the send
review, and frozen while a scheduled send points at the group, so what is reviewed is what is mailed (decision O6 holds).
Errors: `rule_invalid`, `rule_group_is_smart`, `group_has_members` (a hand-picked list is never replaced), `group_used_in_rule`, `group_is_smart`,
`group_triggers_automation` (once an automation that greets the group has been turned on, a new rule would mail people who were there all along).

## 4. Automations

`GET/POST /api/automations`, `GET/PATCH/DELETE /api/automations/:id`, `POST …/steps {delayMinutes, subject, bodyText|design}`,
`PATCH/DELETE …/steps/:broadcastId`, `POST …/activate {reviewDigest, acknowledgeWarnings}`, `POST …/pause`.

A step is a broadcast row, edited through the ordinary `/api/broadcasts/:id` routes, and sent through the same gates.
Triggers: subscribed, joined a group, asked for a file. `delayMinutes` counts from the trigger, not from the previous step.
Only events after activation count: turning it on never mails the existing list. A step more than 7 days late is dropped.
Turning it off stops a batch before the next person. Whoever was waiting more than 7 days when it is turned on again is skipped.
Activation answers `trigger_busy` while a scheduled send holds its smart group still. Everything is edited while OFF (`409 automation_active`). Steps or automations that reached people cannot be deleted.
Once activated, the trigger is fixed (`409 automation_trigger_fixed`).

**Who a message reaches when switched on again.** People whose message fell due in the last 7 days, pause included, and who have not received it. A step
counts only events after both the first activation and the moment it was added (`broadcasts.step_since`, 0355). The screen says so: a different
sentence before the first activation (`onlyNew`) and after it (`onlyRecent`). Groups named by a part's `showTo` are refreshed in the same sweep
as trigger groups, except while a waiting or paused mailing uses the group: its reviewed list is held still, for automations too. The welcome recipe starts on day 3, because the confirmation mail already welcomes.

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

L-13 name field with no fallback; L-14 nothing for everyone, or a missing group; L-15 sample words of a starter left in; L-16 HTML over 90 KB (Gmail cuts at about 102 KB, footer included). Merge fields are linted
both as typed and as a reader with no name gets them. L-04 accepts a button only in our own renderer's output, with its whole address printed.

## 8. Rolling it out

Stop the worker, migrate (0351 to 0355), then start the new web and worker. An old worker running against new rows would mail `{שם}` as typed
and show every reader the blocks meant for one group. 0351 checks the whole `broadcast_recipients` table once, under a lock.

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
