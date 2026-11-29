-- Pautan media sosial yang dipaparkan di footer website
ALTER TABLE store_config ADD COLUMN IF NOT EXISTS social_links jsonb NOT NULL DEFAULT '{}'::jsonb;
