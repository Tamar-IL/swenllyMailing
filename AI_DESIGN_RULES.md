# AI Design Rules

For any AI agent that touches Laiby's interface. Read `DESIGN_SYSTEM.md` first; this file is the short list of what to do and never do.

## Before you write code

1. Read the PRD requirement and its acceptance criterion.
2. Open `#/showcase` and the closest existing screen. Start from its pattern, not from a blank page.
3. Answer in one line each: What is the person trying to finish? What is the one main action? What can wait until it is asked for? What can go wrong? Where can Laiby save real work? What happens on a phone?
4. Decide routine visual matters yourself. Ask the founder only when the answer changes the product, consent, or the business.

## Always

- Import from `src/ui` and use tokens. If something is missing, add it to the library and the showcase first, then use it.
- One dark button per view. Lists are flat rows with hairlines.
- Structure lists and data with underlined tabs and collapsible groups. Keep filter, sort and search as minimal icons, not labelled buttons or open fields. Group names use one quiet green, never a different colour for each group.
- Every new action gets an ability in `app/src/data/roles.ts`, and a button nobody here may use is not shown (`can('…')`). The server decides; the screen only stays honest.
- Know which side a screen belongs to: conversations with Laiby (light menu), or doing it alone (pine menu, Laiby as a bubble). A new screen goes into the pine menu only once it works.
- Use the brand materials listed in DESIGN_SYSTEM.md on pine and mint surfaces: one material and one element for each.
- Show the mail itself (`MailArt`) wherever a campaign appears, never an icon in its place.
- Design loading, empty, no result, error and populated before calling a screen finished.
- Offer undo for reversible changes; confirm only what cannot be undone or reaches other people.
- Write logical CSS, isolate Latin text with `<bdi>`, and use the Hebrew singular.
- Label mock data and mock actions on the screen. Never report a success that did not happen.
- Use invented people and `example.com` addresses.

## Never

- Redesign the workspace, redraw the logo, or replace its icons.
- Add a component library, icon package, chart library or new font.
- Put a card in a card, build a grid of statistic cards, or show more than one large figure in a view.
- Add gradients (apart from the shade tokens over a brand picture), glass, glow, sparkles, emoji, or a colour that is not a token.
- Put anything interactive where the bubble floats, or let the bubble cover a button.
- Use lime as a background, for text on white, or for more than one thing in a view.
- Use native select, date, colour, `alert`, `confirm` or `title` tooltips.
- Use weight 500 or 600, text above `--text-21` outside the workspace greeting, a pine panel and the one `--text-28` figure, or `left` / `right` in new CSS.
- Leave a visible control that does nothing, or hide the only way to do something behind hover.
- Show open or click rates. The PRD excludes them, and filtered inboxes make them false.

## Consent rules the interface must never bend

- A mail to a join address is the request. It joins at once and gets one reply. There is no confirmation step.
- A sender who could not be verified waits for the owner and gets no mail until then.
- Manual entry and import always record a source, and the owner declares that people asked for mail.
- Every mail ends with the way out. The interface shows that line as locked.
- Removed and blocked people are never counted as recipients or mailed.
- A person who left, complained or is blocked cannot be restored by the owner, by import, from the trash, or by undoing something else. The studio may take back only its own removal, for 30 days.
- The detail view shows the person's words or the stated source, and when.
- Every mail carries the line that tells people how to leave. If it was deleted, it is added back.
- A missed send waits for the owner. It never goes out late by itself.
- No sending on Shabbat or festivals, or from 14:00 the day before. A send in progress stops and goes on at 8:00 on the next open day. All other mail waits too, from the start of the day until it ends (`server/src/rest.ts`).
- Rules about content, time and audience live in `app/src/data/campaign.ts` and `calendar.ts`, shared with the server. Change them there, never in one place only.

## Copy

Short, natural, plain Hebrew. Name the action on the button. Say what happened, what is safe, and what to do next. No slogans, exclamation marks or technical words such as "שגיאה 500".

| Instead of | Write |
|---|---|
| האם אתה בטוח? | להסיר 5 מנויים? |
| הפעולה בוצעה בהצלחה | 5 מנויים הוסרו |
| קלט לא תקין | חסר הסימן @ |

## Before you say it is done

Run `npm run check` and `node scripts/qa.cjs`, look at screenshots at 1440, 820 and 390, then go through `docs/design/QA_CHECKLIST.md`. If the workspace changed, rerun the prototype comparison. Report what you did not check.
