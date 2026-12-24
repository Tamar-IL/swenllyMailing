-- 0425_label_is_not_a_choice.sql — the "advertising" label of a commercial message is required by law, not a setting.
-- release: compatible
--
-- An owner could switch it off. Nothing then went out: every send was refused as `labelling_incomplete`, with nothing on
-- the screen that said why. The switch is gone; the code labels every subject. What is left behind here is the drafts
-- written while it was off, and the stored "off" itself, which older code still reads (a missing key means on).
UPDATE broadcasts b
   SET subject   = '[פרסומת] ' || btrim(b.subject),
       subject_b = CASE WHEN b.subject_b IS NULL OR btrim(b.subject_b) LIKE '[פרסומת]%' THEN b.subject_b ELSE left('[פרסומת] ' || btrim(b.subject_b), 200) END
  FROM tenants t
 WHERE t.id = b.tenant_id AND t.settings ->> 'advertising_label' = 'false'
   AND b.status = 'draft' AND btrim(b.subject) NOT LIKE '[פרסומת]%';

UPDATE tenants SET settings = settings - 'advertising_label' WHERE settings ? 'advertising_label';
