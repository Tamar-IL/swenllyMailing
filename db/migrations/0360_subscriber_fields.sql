-- 0360_subscriber_fields.sql — the owner's own fields about a subscriber (city, birthday, number of children).
--
-- VALUES ARE RECIPIENT PII, like the address and the name: swenlly_assistant and swenlly_system hold no grant on either
-- table. The definition row carries no value, but its NAME is the owner's free text and stays out of the assistant too.
--
-- `aliases` keeps every name a field has had. A message already written, and a broadcast already scheduled and reviewed,
-- says `{city}` in the words of that day; renaming the field must not empty that word in a message nobody will look at again.
CREATE TYPE subscriber_field_kind AS ENUM ('text', 'number', 'date');

CREATE TABLE subscriber_fields (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name       citext NOT NULL CHECK (length(name::text) BETWEEN 1 AND 30 AND name::text !~ '[{}|<>*_^=\[\]\\`"\n\r]'),
  kind       subscriber_field_kind NOT NULL,
  aliases    citext[] NOT NULL DEFAULT '{}',
  position   integer NOT NULL CHECK (position >= 0),
  created_by uuid REFERENCES users (id),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- One value in the column its kind names. The domain writes the kind from the definition; this keeps a row to one column.
CREATE TABLE subscriber_field_values (
  tenant_id     uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  field_id      uuid NOT NULL,
  value_text    text CHECK (length(value_text) BETWEEN 1 AND 200),
  value_num     numeric(18, 4),
  value_date    date CHECK (value_date BETWEEN DATE '1900-01-01' AND DATE '2199-12-31'),
  updated_at    timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, subscriber_id, field_id),
  CONSTRAINT subscriber_field_values_one CHECK (num_nonnulls(value_text, value_num, value_date) = 1),
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, field_id) REFERENCES subscriber_fields (tenant_id, id) ON DELETE CASCADE
);
-- "Who has this field, and what does it say": the smart-group condition, the count on the fields screen, the delete.
CREATE INDEX subscriber_field_values_by_field ON subscriber_field_values (tenant_id, field_id, subscriber_id);

-- The owner's private line about a person. Never exported, never rendered into a message, never shown to a member.
ALTER TABLE subscribers
  ADD COLUMN owner_note    text CHECK (length(owner_note) BETWEEN 1 AND 2000),
  ADD COLUMN owner_note_at timestamptz;
