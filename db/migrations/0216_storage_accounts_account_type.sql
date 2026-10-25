-- 0216_storage_accounts_account_type.sql — R13-2's Workspace signal, persisted.
--
-- `openid`/`email` alone give no account-type signal; the OAuth `hd` claim does (present for a
-- Google Workspace account, absent for personal Gmail — R13-2, `docs/design/13-…md`). Recorded at
-- connect time (never re-derived later, since `hd` is only visible on the id_token the callback
-- itself receives) so `GET /api/integrations/drive` can answer "workspace | personal | null"
-- without another round trip to Google. NULL for every platform row and for a customer row
-- connected before this column existed (an honest "we don't know", not a guessed default).

ALTER TABLE storage_accounts
  ADD COLUMN account_type text CHECK (account_type IN ('workspace', 'personal'));

COMMENT ON COLUMN storage_accounts.account_type IS
  'R13-2: workspace when the connect-time id_token carried an hd claim, personal when it did not. '
  'NULL for platform rows and for any customer_drive row connected before this column existed.';
