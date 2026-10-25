# Self-hosted fonts

`src/styles/tokens.css` declares six `@font-face` rules pointing at this directory. The files
themselves are a **deployment asset**, not source, and they are deliberately not committed:
binaries in a repository are a licence-tracking problem and a diff nobody can review.

## What to put here

**Assistant** by Ben Nathan — SIL Open Font Licence 1.1. Weights **400, 600 and 700 only**
(visual system §1.1), subset and served as `woff2`:

```
assistant-hebrew-400.woff2   assistant-latin-400.woff2
assistant-hebrew-600.woff2   assistant-latin-600.woff2
assistant-hebrew-700.woff2   assistant-latin-700.woff2
```

Subset ranges, per §1.1:

| file | unicode-range |
|---|---|
| `*-hebrew-*` | `U+0590-05FF` (Hebrew) + `U+200E-200F` (bidi marks) + `U+20AA` (₪) + `U+25AA`, `U+2500`, `U+2713` |
| `*-latin-*` | `U+0020-007E` (ASCII) + `U+2000-206F` (punctuation) |

`pyftsubset` from `fonttools` produces them:

```sh
pyftsubset Assistant-Regular.ttf --output-file=assistant-hebrew-400.woff2 --flavor=woff2 \
  --layout-features='*' --unicodes='U+0590-05FF,U+200E-200F,U+20AA,U+25AA,U+2500,U+2713'
```

## Why they are not fetched from a CDN

Visual system §1.1 and §13.5(a), and it is not a preference:

> **Never** `fonts.googleapis.com` / `fonts.gstatic.com`. Founder question **F5** is open — the
> buyer may themselves be behind NetFree/Rimon — and a dashboard whose typography depends on a
> third-party domain that may not be whitelisted is a dashboard that renders in Times New Roman
> for the customer we are selling to.

This is `docs/lessons.md` row 4 (the white-label embed page) applied to the typeface. A CI grep
for `fonts.googleapis.com|fonts.gstatic.com|cdn\.` over the built assets is a build gate
(visual §12.6) and lives in `apps/web/test/css-gates.test.ts` (N-8, `docs/review/29-critic-final.md`:
this pointer named a file that never existed, across two review rounds — corrected to point at
the gate that actually runs).

## What happens until the files are here

Nothing breaks. `font-display: swap` plus the metric-matched `Assistant Fallback` face means the
UI renders in the fallback stack (Segoe UI / Arial / Noto Sans Hebrew / Tahoma — all of which
have real Hebrew coverage) and nothing reflows by more than a hair when the real face arrives.
The one thing that is NOT true without them is §1.1's reason for choosing Assistant: that an
email address set inside a Hebrew sentence keeps the same colour and weight as the sentence
around it. Half the load-bearing strings in this UI are Latin machine strings inside Hebrew
prose, so this is worth doing before launch.
