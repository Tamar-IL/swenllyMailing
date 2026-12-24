# 45. MailerLite against Swenlly: the 20 features that matter, and what we built

**Replaced as the yardstick by `46-mailerlite-screen-by-screen.md`, which uses the real product. The statement below that pictures are a locked decision is wrong; see 46.**

Date: 2026-12-24. Sources: MailerLite's [features](https://www.mailerlite.com/features), [automation](https://www.mailerlite.com/features/automation)
and [pricing](https://www.mailerlite.com/pricing) pages, and reviews on [TechRadar](https://www.techradar.com/reviews/mailerlite),
[G2](https://www.g2.com/products/mailerlite), [Capterra](https://www.capterra.com/p/136603/MailerLite/) and
[Geekflare](https://geekflare.com/software/mailerlite-review/). MailerLite does not publish usage figures, so "the 20 most used" is a judgement
from what its own pages lead with and what reviewers talk about. It is not a measurement, and we did not test their product hands-on.

**In one line:** we win on getting through the filters, on Hebrew, on consent, and on serving people who only have mail. We do not win on looks:
a design without pictures or a logo is plainer than theirs, and they have more integrations and automation logic.

"Ahead" and "behind" are for OUR customer: a business whose readers sit behind filtered mail, mostly Hebrew, often mail-only.

| # | Feature | Before | Now | For our customer |
|---|---|---|---|---|
| 1 | Block email editor | missing (plain text) | built: 14 block types, colours, fonts, live preview | Ahead on Hebrew, on filter safety and on the text copy every reader can open. **Behind on looks**: no pictures, no logo (see below) |
| 2 | Template gallery | own text templates | built: 92 ready designs in Hebrew by topic, with search and preview, plus saving your own | Close on quantity, ahead on fit; theirs come with photographs |
| 3 | AI writing | existed | now also designs the message | Ahead on privacy: it never sees contact details and it cannot send. **Off by default** (`ASSISTANT_ENABLED`); its design skill has not been scored against a live model. "Design my message" in the composer works without AI: it arranges the text the owner wrote |
| 4 | AI subject lines | missing | built: the assistant suggests, the owner picks | Even |
| 5 | Personalisation | missing | built: reader's name with a fallback | Behind: name only, no custom fields |
| 6 | Groups | existed | same | Even |
| 7 | Segments that update themselves | missing | built: rule-based groups with a live count | Behind: fewer kinds of condition, and membership is refreshed when a group or a send is opened, and by the automation sweep, not continuously |
| 8 | Scheduling | broken: a scheduled message left about a minute after the click | fixed, and it waits over Shabbat and festivals | Even on scheduling itself; ahead on the rest-time wait |
| 9 | Automations | missing | built: on joining, on joining a group, on asking for a file; up to a series of messages | Behind on branching. "Asked for a file" follows up with active subscribers only; anyone else gets just the file |
| 10 | A/B subjects | missing | built: two subjects, half each | Behind: no automatic winner, because there is no honest open rate to pick it by |
| 11 | Auto-resend | missing | built: to people the message did not reach | Different: MailerLite resends to people who did not open, which filtered mail makes a guess |
| 12 | Parts for some readers | missing | built: a block shown to, or hidden from, a group | Even on the idea; conditions are by group only |
| 13 | Signup forms | subscribe by email | built: signup kit (address, ready texts, website button, QR) | Ahead for people without a browser. No pop-up or hosted form |
| 14 | Import | existed | same | Ahead: consent evidence per person |
| 15 | Campaign report | existed | clearer; A/B side by side | No opens or clicks, on purpose |
| 16 | Growth and comparison reports | missing | built: 12 months, last 20 messages, automations | Even without opens |
| 17 | Subscriber profile | existed | same | Even |
| 18 | Double opt-in, suppression, legal label | existed | now also covers automations and copies | Ahead |
| 19 | Preview and test send | text only | built: phone and computer, designed and text, as another reader | Even |
| 20 | Duplicate, reuse, export | missing | built | Even |

## Left out on purpose

- **Pictures in the message.** Blocked by a locked decision: filters strip them, and lint rule L-01 refuses them. It is the most visible gap
  against MailerLite, and it is the founder's to reopen. A cheap way to decide: send one picture and one design to seats on the main filters.
- **Open and click tracking.** The product promises none.

## Still missing (backlog, in the order we would build)

1. Custom fields (city, birthday), then use them in names, conditions and automations.
2. Automation conditions: "if they asked for the file, stop; otherwise continue".
3. A preference centre by email: "less often", "only this subject".
4. Hosted signup form for businesses that do have a website.
5. Public API and links to other systems; e-commerce.
6. ~~More ready designs~~ Built (92). Next: choose what to add by what customers actually use.
7. RSS, landing pages and websites: not planned.
