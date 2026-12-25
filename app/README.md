# Laiby app

React, TypeScript and Vite. No interface library. On its own it runs on demo data; served by `../server` it uses real subscribers and really sends campaigns. **AI answers are still mock**; see `DESIGN_SYSTEM.md` section 9.

| Command | Does |
|---|---|
| `npm install`, `npm run dev` | Start |
| `npm run check` | Types, design lint, unit tests |
| `npm run build`, `npm run preview` | Production build on port 4173 |
| `node scripts/qa.cjs` | Browser checks against the preview. Needs Playwright on the machine |

Screens: `#/` workspace, `#/campaigns`, `#/subscribers`, `#/groups`, `#/import`, `#/showcase`.

Previews: `?state=loading`, `empty` or `error` on the list screens, and `#/import?fail` to interrupt an import. "מצב הדגמה" in a list header resets the demo data.

```
src/design     tokens and shared styles
src/ui         component library
src/shell      sidebar, split panes, routing
src/data       demo and server stores, actions, joining rules, import, calendar
src/screens    subscribers, groups, campaigns, import, sign-in
src/workspace  the AI workspace, ported from the approved prototype
src/showcase   component showcase
```
