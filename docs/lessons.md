# Lessons Ledger — Swenlly System 1

The self-improving loop (CLAUDE.md §7): a failure caught by a reviewer becomes a one-line
regression lesson here, and future work is checked against it. Seeded with the load-bearing
findings from Discovery so the build never re-learns them the hard way.

| Date | Caught by | Symptom | Root cause | Rule that prevents it |
|---|---|---|---|---|
| 2026-09-07 | AI Red Team | Auto-sharing a file because an email "asked" trusts the `From:` — spoofable | Email `From` has no cryptographic guarantee without DMARC alignment | Verify DMARC on every inbound trigger; share only to the verified sender's own address; rate-limit per sender/file; audit log. |
| 2026-09-07 | PM / Trust & Safety | Auto-subscribing on an inbound email risks ₪1,000/msg (Israeli spam law) and poisons deliverability | Adding to the sendable list before consent is confirmed | Double opt-in by default: inbound "הצטרפות" → reply-to-confirm ("כן") → then add + consent log. Never blast before confirm. |
| 2026-09-07 | AppSec | Full-inbox OAuth would trigger Google CASA ($$/yr) and make a breach expose the owner's whole inbox | Reading the customer's personal mailbox for "listening" | Listen via per-customer addresses on our own domain (Mailgun), not personal-inbox OAuth. If customer files ever need OAuth, scope Google to `drive.file` (CASA-free). |
| 2026-09-07 | Architect | White-label "Swenlly page" would be blocked for filtered users | Filters gate at the domain before the page loads; an unwhitelisted parent page never renders (iframe never runs) | Raw Zoho public link is the default filter-passing path; the branded embed page ships behind a flag, OFF until swenlly.com (and the zohoexternal embed domain) are whitelisted. |
| 2026-09-07 | Backend spike | Google's ~350/file share limit is not a fixed number | It's an undocumented, velocity-based anti-abuse trigger | Don't hard-code 350: detect the quota error and duplicate the file + swap the ID reactively, with margin. |
| 2026-12-25 | Critic | Undo could re-send a campaign and delete imported people | Undo restored a snapshot of a whole collection, and send transitions did not check the current status | Undo is an inverse operation on the affected records. Every transition checks its allowed starting states and returns unchanged data otherwise. |
| 2026-12-25 | Critic | Overdue mail went out on Shabbat, and half-typed edits were sent | Rules were checked in the dialog, not when the send ran; content was read live; times used the computer's timezone | Check status, calendar, audience and unsubscribe line at execution. Freeze content at approval. Compute times in Asia/Jerusalem. |
| 2026-12-25 | Critic | Delivery history changed when groups changed | History was inferred from current state | Store who received a send, and old consent proof, as records. Never recompute them. |
| 2026-12-25 | Prototype comparison | A new list style changed the approved composer on phones | A new class name was already used by the workspace, and all styles are global | Before adding a class, search for its name in `workspace.css`. After any shared style change, rerun the prototype comparison. |
| 2026-12-25 | AppSec | A genuine signed mail could be reused to sign someone up elsewhere | DKIM covers only the lines it lists, and extra lines can be added on top | Trust a header only if the passing signature covers it and it appears once. Dedupe on the signature, and check its age. |
| 2026-12-25 | AppSec | One mail could freeze the server | Regular expressions with quadratic time ran on unverified input | Cap length before any pattern runs on outside text, and time hostile input in a test. |
| 2026-12-25 | Code review | Undo stopped working once a server was connected | Records were compared by identity, and every refresh replaces the objects | Compare by content, and run undo after a refresh in the end-to-end test. |
