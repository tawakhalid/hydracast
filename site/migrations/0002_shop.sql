-- Selling. A price of 0 is a free pack; anything else is bought once per account.
ALTER TABLE packs ADD COLUMN price_cents INTEGER NOT NULL DEFAULT 0;

-- Where a seller is paid. Unset means they can only publish free packs.
ALTER TABLE users ADD COLUMN paypal_email TEXT NOT NULL DEFAULT '';

-- One row per attempt to buy. Only a 'paid' row is ownership.
CREATE TABLE purchases (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  pack_id TEXT NOT NULL REFERENCES packs (id),
  seller_id TEXT NOT NULL REFERENCES users (id),
  price_cents INTEGER NOT NULL,
  -- What the payment processor kept, the site's commission, tax held back,
  -- and what is left for the seller. Filled in when the payment completes.
  fee_cents INTEGER NOT NULL DEFAULT 0,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  seller_cents INTEGER NOT NULL DEFAULT 0,
  paypal_order TEXT NOT NULL DEFAULT '',
  -- created | paid | refunded
  status TEXT NOT NULL DEFAULT 'created',
  -- The payout this sale was settled in, once it has been.
  payout_id TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE UNIQUE INDEX purchases_owned ON purchases (user_id, pack_id) WHERE status = 'paid';
CREATE INDEX purchases_seller ON purchases (seller_id, status);
CREATE INDEX purchases_order ON purchases (paypal_order);

CREATE TABLE payouts (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES users (id),
  amount_cents INTEGER NOT NULL,
  paypal_email TEXT NOT NULL,
  paypal_batch TEXT NOT NULL DEFAULT '',
  -- sent | failed
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- A copy of Hydracast signed in to an account. Only the token's hash is kept.
CREATE TABLE app_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE UNIQUE INDEX app_tokens_device ON app_tokens (user_id, device_id);

-- A sign-in the app has started and is waiting for its owner to confirm in a browser.
CREATE TABLE app_links (
  code TEXT PRIMARY KEY,
  poll_hash TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  user_id TEXT,
  expires_at INTEGER NOT NULL
);
