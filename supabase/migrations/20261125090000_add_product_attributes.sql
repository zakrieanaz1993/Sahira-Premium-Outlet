/*
  # Atribut produk untuk penapis Gallery

  Tambah 4 kolum pada jadual `products`:
    - color    (warna)    cth: Coklat, Hitam, Tan / Camel
    - brand    (jenama)   cth: Coach, Michael Kors
    - material (bahan)    cth: Kulit, Kanvas / Jacquard, Anyaman (Jute / Rotan)
    - style    (gaya)     cth: Tote, Hobo, Crossbody / Sling, Clutch

  Selamat dijalankan berulang kali (IF NOT EXISTS). Tiada data sedia ada diubah.
*/
ALTER TABLE products ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS material text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS style text NOT NULL DEFAULT '';
