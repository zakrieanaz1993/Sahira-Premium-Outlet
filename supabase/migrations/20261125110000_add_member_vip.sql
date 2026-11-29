-- Status VIP ahli (dinaik taraf oleh admin)
ALTER TABLE members ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'member';
ALTER TABLE members ADD COLUMN IF NOT EXISTS vip_since timestamptz;
