-- 0020: all the words of an imported page, so nothing on it is lost with the listing.

ALTER TABLE listings ADD COLUMN page_text text NOT NULL DEFAULT '';
