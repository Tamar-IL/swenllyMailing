# Laiby app

React, TypeScript and Vite. No interface library. **All data, sending and AI answers are mock**; see `DESIGN_SYSTEM.md` section 9.

| Command | Does |
|---|---|
| `npm install`, `npm run dev` | Start |
| `npm run check` | Types, design lint, unit tests |
| `npm run build`, `npm run preview` | Production build on port 4173 |
| `node scripts/qa.cjs` | Browser checks against the preview. Needs Playwright on the machine |

Screens: `#/` workspace, `#/campaigns`, `#/subscribers`, `#/import`, `#/showcase`.

Previews: `?state=loading`, `empty` or `error` on the list screens, and `#/import?fail` to interrupt an import. "מצב הדגמה" in a list header resets the demo data.

```
src/design     tokens and shared styles
src/ui         component library
src/shell      sidebar, split panes, routing
src/data       mock repository, consent rules, import, calendar
src/screens    subscribers, campaigns, import
src/workspace  the AI workspace, ported from the approved prototype
src/showcase   component showcase
```
