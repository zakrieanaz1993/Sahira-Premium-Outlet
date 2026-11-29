-- Kod unik untuk setiap item (SPO-0001) dan outfit (LK-001) supaya mudah dicari
ALTER TABLE products ADD COLUMN IF NOT EXISTS code text NOT NULL DEFAULT '';
ALTER TABLE looks ADD COLUMN IF NOT EXISTS code text NOT NULL DEFAULT '';
