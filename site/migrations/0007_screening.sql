-- What automatic screening found in an upload, for the reviewer. One row for
-- the upload's wording ('text') and one for each of its files: 'preview',
-- 'video', 'graphic:<n>', or 'asset:<id>' for a file inside the pack.
--
-- state: waiting (not screened yet), clear, flagged (see findings), or
-- unchecked (nothing looked at it - note says why).
-- sha256 is the file's fingerprint: the same one under another creator's
-- pack is how a re-upload is caught.
CREATE TABLE screenings (
  pack_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  label TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting',
  findings TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  tries INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER,
  PRIMARY KEY (pack_id, ref)
);
CREATE INDEX screenings_sha ON screenings(sha256);
CREATE INDEX screenings_state ON screenings(state);
