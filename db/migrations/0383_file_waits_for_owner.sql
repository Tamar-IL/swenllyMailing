-- 0383_file_waits_for_owner.sql — a file an editor added is published by an owner, not by the upload.
-- release: compatible
-- `waiting_since` set: no request address and no public link exist for it, and none is made, until an owner approves the file or
-- sends a message with it. NULL is a published file: every file so far, and every file an owner adds.
ALTER TABLE files
  ADD COLUMN waiting_since timestamptz,
  ADD COLUMN approved_at   timestamptz,
  ADD COLUMN approved_by   uuid REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX files_waiting ON files (tenant_id, waiting_since) WHERE waiting_since IS NOT NULL;

-- The rule itself, in the database: whatever code path asks, a waiting file gets no address and no link.
CREATE FUNCTION refuse_publishing_a_waiting_file() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM files f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_id AND f.waiting_since IS NOT NULL) THEN
    RAISE EXCEPTION 'file % waits for the owner and cannot be published', NEW.file_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER file_request_tokens_need_an_approved_file BEFORE INSERT ON file_request_tokens
  FOR EACH ROW EXECUTE FUNCTION refuse_publishing_a_waiting_file();
CREATE TRIGGER public_links_need_an_approved_file BEFORE INSERT ON public_links
  FOR EACH ROW EXECUTE FUNCTION refuse_publishing_a_waiting_file();
