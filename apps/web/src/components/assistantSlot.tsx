/**
 * apps/web/src/components/assistantSlot.tsx — where the floating assistant mounts (doc 21 §4.1).
 *
 * Both shells render this after `<main>`: the pill and panel when the assistant is usable for this
 * owner, and NOTHING otherwise (no empty slot, no placeholder: with the assistant off the product
 * must look finished, doc 21 §4.5). `AssistantProvider` (lib/assistant.tsx) owns the state.
 */
import { useAssistantOptional } from '../lib/assistant.tsx';
import { AssistantDock } from './assistant.tsx';

export function AssistantSlot() {
  return useAssistantOptional() ? <AssistantDock /> : null;
}
