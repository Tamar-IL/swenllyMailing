/**
 * apps/web/src/components/assistantSlot.tsx — the reserved place for the Phase 5 assistant.
 *
 * Phase 5 mounts the floating bubble + panel here (doc 21 §4.1: bottom inline-end, above the
 * mobile tab bar), and builds the AI-first `/start` screen and its landing rule (doc 21 §2.1)
 * around the same `SetupChecklist`. Phase 3 builds neither: this renders nothing, on purpose, so
 * no screen can show a control that does nothing. `הגדרה ידנית` (setup.tsx) does not depend on it.
 */
export function AssistantSlot() {
  return null;
}
