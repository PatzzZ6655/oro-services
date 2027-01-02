-- CANDIDATE ONLY. Isolated PG18 rehearsal. Not a production migration.
-- Do not apply to Neon, shared databases, or any non a2_* loopback fixture.
-- Requires the already-merged isolated 075 tables. This file does not edit 075.
-- Adds source filename binding and rejects default-ignorable, non-ASCII spaces,
-- and sensitive source names archived under a normal target name.
DO $$ BEGIN
 IF current_setting('oro.a13_isolated_approved',true) IS DISTINCT FROM '1'
 OR NOT (current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1')
     AND COALESCE(current_setting('neon.branch_id',true),'')='' AND COALESCE(current_setting('neon.project_id',true),'')='') IS TRUE
 THEN RAISE EXCEPTION 'A13 filename-gate candidate is isolated-only'; END IF;
 IF to_regclass('platform.archive_intents') IS NULL
 THEN RAISE EXCEPTION 'A13 filename-gate candidate requires isolated 075'; END IF;
END $$;

ALTER TABLE platform.archive_intents
  ADD COLUMN source_filename text NOT NULL;

ALTER TABLE platform.archive_intents
  ADD CONSTRAINT archive_intents_source_filename_shape CHECK (
    length(source_filename) BETWEEN 1 AND 180
    AND source_filename = trim(source_filename)
    AND source_filename NOT IN ('.','..')
    AND strpos(source_filename,'/') = 0
    AND strpos(source_filename, chr(92)) = 0
    AND source_filename !~ '[[:cntrl:]]'
  ),
  ADD CONSTRAINT archive_intents_filename_invisible CHECK (
    filename !~ U&'[\00AD\034F\061C\115F\1160\17B4\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0]'
    AND source_filename !~ U&'[\00AD\034F\061C\115F\1160\17B4\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0]'
    AND filename !~ U&'[\00A0\1680\2000-\200A\202F\205F\3000]'
    AND source_filename !~ U&'[\00A0\1680\2000-\200A\202F\205F\3000]'
  ),
  ADD CONSTRAINT archive_intents_sensitive_source_name CHECK (
    sensitive
    OR (
      source_filename !~* '(passport|driver.?s?.?licen[cs]e|medicare|tfn|tax.?file|smsf|bank.?statement|payroll|tax.?id|account.?number|bsb)'
      AND filename !~* '(passport|driver.?s?.?licen[cs]e|medicare|tfn|tax.?file|smsf|bank.?statement|payroll|tax.?id|account.?number|bsb)'
    )
  ),
  ADD CONSTRAINT archive_intents_sensitive_source_not_renamed CHECK (
    source_filename !~* '(passport|driver.?s?.?licen[cs]e|medicare|bank.?statement)'
    OR filename ~* '(passport|driver.?s?.?licen[cs]e|medicare|bank.?statement)'
  );
