-- A short video of a pack in use, shown on its page. Empty for none, else its type.
ALTER TABLE packs ADD COLUMN preview_video TEXT NOT NULL DEFAULT '';
