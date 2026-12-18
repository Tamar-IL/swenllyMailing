-- 0341_assistant_tables.sql — FT-2 Phase 4 (docs/design/20-ft2-architecture.md §6.8, §6.11, §9): the assistant's
-- conversation, turn and cost-ledger tables.
--
-- ONE CLOCK: no column here defaults to `now()`. Every timestamp is written by the application from the injected
-- clock, and every cutoff that reads one (turn deadline, watchdog, retention, cost windows) comes from the same clock.
--
-- APPEND-ONLY HISTORY (F-E): `assistant_messages` rows are never updated. Replayed reasoning items stay valid only
-- while earlier history is byte-stable, so the table refuses UPDATE for every role, not only the assistant's.
CREATE TYPE assistant_conversation_status AS ENUM ('active', 'archived');
CREATE TYPE assistant_message_role AS ENUM ('owner', 'context', 'assistant', 'tool_result', 'card', 'notice');
CREATE TYPE assistant_turn_status AS ENUM ('running', 'completed', 'failed', 'cancelled');
CREATE TYPE assistant_event_kind AS ENUM ('effect', 'card', 'notice', 'error');
CREATE TYPE assistant_effect AS ENUM (
  'draft_created', 'draft_updated', 'template_created', 'template_updated', 'group_created', 'import_staged', 'test_queued');
-- The closed `AssistantErrorCode` (doc 20 §6.6 step 7). Provider prose never reaches a column; only these.
CREATE TYPE assistant_error_code AS ENUM (
  'provider_unavailable', 'rate_limited', 'overloaded', 'timeout', 'deadline', 'cancelled', 'refused',
  'context_too_long', 'egress_blocked', 'cost_cap_upgrade', 'cost_cap_top_plan', 'cost_cap_platform',
  'disabled', 'owner_off', 'result_rejected', 'internal');

CREATE TABLE assistant_conversations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- What the conversation's reasoning items are valid for (§6.6): any difference with the running config archives it.
  model               text NOT NULL,
  prompt_version      text NOT NULL,
  provider_project    text NOT NULL,
  provider_id_key_id  text NOT NULL,
  status              assistant_conversation_status NOT NULL DEFAULT 'active',
  created_at          timestamptz NOT NULL,
  last_active_at      timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX assistant_one_active_conversation ON assistant_conversations (tenant_id, user_id) WHERE status = 'active';
CREATE INDEX assistant_conversations_sweep ON assistant_conversations (last_active_at);

CREATE TABLE assistant_messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL,
  conversation_id  uuid NOT NULL,
  seq              integer NOT NULL CHECK (seq >= 1),
  role             assistant_message_role NOT NULL,
  content          jsonb NOT NULL,
  created_at       timestamptz NOT NULL,
  UNIQUE (conversation_id, seq),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES assistant_conversations (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX assistant_messages_by_conversation ON assistant_messages (conversation_id, seq);

CREATE FUNCTION assistant_messages_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'assistant_messages is append-only: the replayed history must stay byte-stable'
    USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER assistant_messages_append_only BEFORE UPDATE ON assistant_messages
  FOR EACH ROW EXECUTE FUNCTION assistant_messages_append_only();

CREATE TABLE assistant_turns (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL,
  conversation_id       uuid NOT NULL,
  status                assistant_turn_status NOT NULL DEFAULT 'running',
  started_at            timestamptz NOT NULL,
  deadline_at           timestamptz NOT NULL,
  heartbeat_at          timestamptz NOT NULL,
  finished_at           timestamptz,
  cancel_requested_at   timestamptz,
  outcome_code          assistant_error_code,
  llm_calls             integer NOT NULL DEFAULT 0,
  tool_calls            integer NOT NULL DEFAULT 0,
  -- Resolved by the owner's POST (app role, which can read the plan) and read by the loop (assistant role, which cannot).
  cap_daily_microusd    bigint NOT NULL CHECK (cap_daily_microusd >= 0),
  cap_monthly_microusd  bigint NOT NULL CHECK (cap_monthly_microusd >= 0),
  upgrade_available     boolean NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES assistant_conversations (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT assistant_turns_finished_shape CHECK ((status = 'running') = (finished_at IS NULL))
);
-- Doc 20 §6.11 rule 2: ONE running turn per conversation, enforced by the database.
CREATE UNIQUE INDEX assistant_one_running_turn ON assistant_turns (conversation_id) WHERE status = 'running';

CREATE TABLE assistant_turn_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL,
  turn_id    uuid NOT NULL,
  seq        integer NOT NULL CHECK (seq >= 1),
  kind       assistant_event_kind NOT NULL,
  effect     assistant_effect,
  -- An id of a row the owner can open (a draft, a template, a group, an import). Never a name or an address.
  ref_id     uuid,
  -- For a card event: the closed card kind.
  card_kind  text CHECK (card_kind IS NULL OR card_kind ~ '^[a-z_]{1,40}$'),
  code       assistant_error_code,
  at         timestamptz NOT NULL,
  UNIQUE (turn_id, seq),
  FOREIGN KEY (tenant_id, turn_id) REFERENCES assistant_turns (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT assistant_turn_events_shape CHECK (
    (kind = 'effect') = (effect IS NOT NULL) AND (kind = 'card') = (card_kind IS NOT NULL))
);

CREATE TABLE assistant_usage (
  id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  turn_id                 uuid,
  model                   text NOT NULL,
  input_tokens            integer NOT NULL CHECK (input_tokens >= 0),
  cached_tokens           integer NOT NULL CHECK (cached_tokens >= 0),
  cache_write_30m_tokens  integer NOT NULL CHECK (cache_write_30m_tokens >= 0),
  cache_write_12h_tokens  integer NOT NULL CHECK (cache_write_12h_tokens >= 0),
  output_tokens           integer NOT NULL CHECK (output_tokens >= 0),
  -- Already inside output_tokens; recorded for analysis, never billed twice.
  reasoning_tokens        integer NOT NULL CHECK (reasoning_tokens >= 0),
  cost_micros             bigint NOT NULL CHECK (cost_micros >= 0),
  -- 'ok' | 'usage_missing' (costed pessimistically) | an AssistantErrorCode for a call that failed.
  outcome                 text NOT NULL CHECK (outcome ~ '^[a-z_]{1,40}$'),
  created_at              timestamptz NOT NULL
);
CREATE INDEX assistant_usage_by_tenant_time ON assistant_usage (tenant_id, created_at);

-- The platform's own daily budget (doc 20 §6.6 step 2, `cost_cap_platform`). GLOBAL: it holds a day and a sum of
-- micro-USD and nothing about any tenant, which is why the assistant role may read and add to it although it can see
-- no other tenant's ledger. Doc 20 names the cap but not where the cross-tenant sum lives; this is the minimum.
CREATE TABLE assistant_platform_spend (
  day          date PRIMARY KEY,
  cost_micros  bigint NOT NULL CHECK (cost_micros >= 0)
);
