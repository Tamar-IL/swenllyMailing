-- 0466_inbound_automated.sql — whether a program wrote a mail that came in: an "out of office", a mailing list, a bounce.
-- release: compatible
-- Told from the headers and the subject, which are deleted after a while, and asked long after that: "wrote to us in the last
-- 90 days". So it is written down when the mail arrives. The release before this one leaves it false, which is how it counted.
ALTER TABLE inbound_messages ADD COLUMN automated boolean NOT NULL DEFAULT false;
