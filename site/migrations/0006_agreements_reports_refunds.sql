-- Every acceptance of a legal document: who, which document and version, a
-- SHA-256 of the exact text shown, when, and from where. `statement` is the
-- record as signed, `signature` the site's Ed25519 signature over it, so a
-- record cannot be changed afterwards without it showing.
CREATE TABLE IF NOT EXISTS agreements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document TEXT NOT NULL,
  version TEXT NOT NULL,
  text_sha256 TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  -- signup | web | upload | payouts
  via TEXT NOT NULL,
  -- What the person said about their age: 'adult', 'guardian', or '' when not asked.
  age TEXT NOT NULL DEFAULT '',
  -- What the agreement was about, when it was about one thing - a pack's id for an upload.
  subject TEXT NOT NULL DEFAULT '',
  statement TEXT NOT NULL,
  signature TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS agreements_user ON agreements (user_id, document, version);

-- Reports of packs that break the rules, from anyone.
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL,
  reporter_id TEXT,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  -- open | dismissed | removed
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  handled_at INTEGER
);
CREATE INDEX IF NOT EXISTS reports_open ON reports (status, created_at);

-- PayPal's id for the captured payment, which a refund is made against.
ALTER TABLE purchases ADD COLUMN paypal_capture TEXT NOT NULL DEFAULT '';
ALTER TABLE purchases ADD COLUMN refunded_at INTEGER;

-- Money owed back by a seller: a sale refunded after its share was paid out.
-- Negative amounts, taken from the seller's next payout.
CREATE TABLE IF NOT EXISTS adjustments (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES users (id),
  cents INTEGER NOT NULL,
  purchase_id TEXT,
  reason TEXT NOT NULL,
  payout_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS adjustments_seller ON adjustments (seller_id, payout_id);
