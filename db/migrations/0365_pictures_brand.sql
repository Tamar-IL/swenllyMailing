-- 0365_pictures_brand.sql — the picture library, the brand styles, and hiding a shared file from the list.
--
-- PICTURES. A row's bytes never change: `sha256`, `blob_key` and the dimensions carry no UPDATE grant (db/policies/rls.sql),
-- so "replacing" a picture is always a new row. A design names the row by id and carries its sha256, which is how the
-- review digest covers the picture itself. Removing a picture that some message uses sets `deleted_at` (hidden from the
-- library, still there for the messages that were approved with it); an unused one is deleted for good.
CREATE TABLE pictures (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  -- The library's default. Each message carries its own copy, which is what the reader gets.
  alt_text     text NOT NULL DEFAULT '' CHECK (length(alt_text) <= 200),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  width        integer NOT NULL CHECK (width  BETWEEN 16 AND 2400),
  height       integer NOT NULL CHECK (height BETWEEN 16 AND 2400),
  size_bytes   integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 1000000),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  blob_key     text NOT NULL,
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL,
  updated_at   timestamptz NOT NULL,
  deleted_at   timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX pictures_library ON pictures (tenant_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;

-- BRAND. One row per account, written by the owner; absent = no brand chosen yet. The colours are applied to a new
-- message when it is created and stored IN it: changing the brand never changes a message that already exists.
CREATE TABLE brand_styles (
  tenant_id       uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  palette         text NOT NULL,
  accent          text CHECK (accent IS NULL OR accent ~ '^#[0-9a-f]{6}$'),
  font            text NOT NULL CHECK (font IN ('modern', 'classic')),
  masthead        boolean NOT NULL,
  logo_picture_id uuid,
  updated_at      timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, logo_picture_id) REFERENCES pictures (tenant_id, id)
);

-- SHARED FILES. Removing a file from the list must not break mail that already offers it: the row, its request address
-- and its link stay `active`; only the list and the file picker stop showing it.
ALTER TABLE files ADD COLUMN archived_at timestamptz;
