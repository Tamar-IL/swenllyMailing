# Picture test: what does each filter do with a picture inside a message?

**Why:** a designed message may now carry a logo and pictures. They travel inside the message, not by address. We need to see what
NetFree, Rimon, Netspark and Etrog do with them. Two messages, about 15 minutes. Nothing here changes a rule by itself.

**You need:** one address on each filter you can reach (yours, a friend's, a family member's), opened **on the filtered device**.
One address on an ordinary connection, to compare. Ask each person first.

## Message 1: from Gmail, works today

New message. Subject: `בדיקת תמונה 1`. Write the first line, then *Insert photo* → **Inline** with any flyer you have, then the last line:

```
שורה לפני התמונה: ההופעה ביום שלישי ב-20:00.
[התמונה כאן]
שורה אחרי התמונה: להזמנה השיבו למייל הזה.
```

Choose "Inline", not "As attachment". Gmail then sends the picture inside the message, the way our system does.

## Message 2: from our system

Needs an account whose mail service can carry pictures (SES; Brevo cannot).

1. Settings → מיתוג: add your logo. New broadcast → design **ערב מיוחד** → add a wide, dark picture to the opening strip.
2. Under "מה רואים בתמונה?" write a full sentence, for example `במה חשוכה ושני זרקורים, ומעליה השם "ערב מיוחד"`.
3. Put the test addresses in one group called `בדיקת תמונות`. They must join by confirming, as everyone does. Send to that group.
4. Before sending, press **כשהתמונות חסומות** and keep a screenshot. That is what we promise blocked readers.

## What to look at, on each device

1. Did it arrive, and how long did it take? In the inbox or in spam?
2. The logo and the picture: shown, removed, replaced by a "blocked" picture, or an empty frame?
3. If it is not shown: are the words from "מה רואים בתמונה?" there instead? Can you tell what, when and where?
4. Did the picture appear a second time as an attached file at the bottom?
5. Is the light text on the dark strip readable without the picture?
6. Phone and computer: is anything cut or wider than the screen?

A photo of the screen is the best answer. Hide names and addresses in it.

## Results: write them here, one line per device

| Date | Filter and level | Mail app, device | Message | Arrived (minutes) | Logo | Picture | Words in its place | Also as attachment | Readable without it | Notes |
|---|---|---|---|---|---|---|---|---|---|---|
| ? | NetFree / ? | ? | 1 | ? | - | shown / removed / replaced / empty frame | yes / no | yes / no | yes / no | |
| ? | NetFree / ? | ? | 2 | ? | ? | ? | ? | ? | ? | |
| ? | Rimon / ? | ? | 1 | ? | - | ? | ? | ? | ? | |
| ? | Rimon / ? | ? | 2 | ? | ? | ? | ? | ? | ? | |
| ? | Netspark / ? | ? | 1 | ? | - | ? | ? | ? | ? | |
| ? | Netspark / ? | ? | 2 | ? | ? | ? | ? | ? | ? | |
| ? | Etrog / ? | ? | 1 | ? | - | ? | ? | ? | ? | |
| ? | Etrog / ? | ? | 2 | ? | ? | ? | ? | ? | ? | |
| ? | none (compare) | ? | 2 | ? | ? | ? | ? | ? | ? | |

## What the results decide

- **The whole message does not arrive because of a picture**, on any main filter: tell us at once. L-01 goes back to blocking until it is understood.
- **Removed or replaced, and the words are there:** as designed. L-01 stays a warning.
- **Removed, and the words are not there:** the renderer prints the words under every picture, for everyone.
- **Shown on all of them:** L-01 can become quieter for a message with only a logo.
