# Sahira Premium Outlet — Guna Bolt Database

## Prompt untuk ditampal dalam chat Bolt

Tampal teks di bawah dalam chat projek Sahira di Bolt:

```
Gunakan Bolt Database untuk projek ini. Jalankan SQL dalam fail
supabase/bolt-database-setup.sql pada Bolt Database supaya semua jadual
dan kolum wujud (products, looks, reels, members, orders, order_items,
store_config dan lain-lain, termasuk kolum code, tier, vip_since,
social_links, color, brand, material, style dan offer_*).
Fail ini selamat dijalankan berulang kali.
JANGAN masukkan sebarang data contoh atau seed data.
JANGAN ubah kod dalam src/ — kod sudah guna @supabase/supabase-js
dengan VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.
Selepas selesai, sahkan senarai jadual dan kolum yang wujud.
```

## Kalau projek sebelum ini guna akaun Supabase sendiri

Bolt tidak boleh menukar database Supabase menjadi Bolt Database. Data perlu dipindahkan secara manual:

1. **Backup dulu** (di website lama, Admin):
   - Sandaran & Akses → Muat Turun Konfigurasi JSON
   - Stok & Item → Download CSV
   - Outfits & Runway → Download CSV
2. Di Bolt, putuskan sambungan Supabase dan minta Bolt cipta Bolt Database.
3. Tampal prompt di atas.
4. Buka Admin di website baharu, kemudian Upload CSV item **dahulu**, diikuti CSV outfit. Tekan Simpan & Kemaskini Langsung.
5. Ahli berdaftar dan rekod tempahan lama tidak ikut CSV. Pelanggan perlu daftar semula, atau minta Bolt salin jadual `members` dan `orders` jika masih boleh diakses.

## Semak data tersimpan

Di Bolt, klik ikon database di atas tengah skrin → **Tables**. Jadual `products`, `looks`, `reels` dan `members` sepatutnya bertambah bila admin tekan Simpan & Kemaskini Langsung.
