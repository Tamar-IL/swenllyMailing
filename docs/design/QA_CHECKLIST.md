# UI QA checklist

Copy into the task for each screen or component. Mark each line pass, fail or not checked.

**Automated** (from `app/`)
- [ ] `npm run check`: types, design lint, unit tests
- [ ] `node scripts/qa.cjs`: flows, keyboard, touch, overflow, control names, console errors
- [ ] New behaviour has a test in one of them
- [ ] If the workspace changed: prototype comparison, with each difference explained

**Looks like Laiby** (compare side by side with Subscribers and the workspace)
- [ ] Header, row height, spacing and type sizes match
- [ ] One dark action; lime at most once; no nested cards or decoration
- [ ] Nothing on the screen can be removed without losing something

**States**
- [ ] Loading, empty, no result, error, populated
- [ ] Hover, focus, pressed, selected, disabled, open
- [ ] One item, many items, thousands of items

**Content**
- [ ] A long Hebrew name, a missing name, a long address, Hebrew mixed with Latin and numbers
- [ ] Singular and plural; dates today, yesterday and last year
- [ ] Mock data and actions are labelled

**Interaction**
- [ ] Every visible control does what it says
- [ ] Undo works, and only undoes its own change
- [ ] Reload, Back and a direct link keep the person's place
- [ ] Keyboard only: reach, operate and leave everything; focus is visible and returns
- [ ] Touch: nothing depends on hover; targets are at least 36px
- [ ] Reduced motion

**Widths**
- [ ] 1440, 1180, 820, 390, 340, and with the detail panel open

**Safety**
- [ ] Consent rules in `AI_DESIGN_RULES.md` hold, including after undo, import and reload
