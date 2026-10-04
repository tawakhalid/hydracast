-- A pack can be several kinds at once - a full theme is also scenes, alerts
-- and a transition - and is listed under each. JSON list; `category` stays as
-- the first of them.
ALTER TABLE packs ADD COLUMN categories TEXT NOT NULL DEFAULT '[]';
UPDATE packs SET categories = json_array(category) WHERE categories = '[]';

-- Pictures for a Twitch or Kick channel page - emotes, stickers, banners,
-- panels - carried beside the scenes or instead of them. JSON list.
ALTER TABLE packs ADD COLUMN graphics TEXT NOT NULL DEFAULT '[]';

-- 0 for a product that is only pictures, with no scenes to add in Hydracast.
ALTER TABLE packs ADD COLUMN has_pack INTEGER NOT NULL DEFAULT 1;
