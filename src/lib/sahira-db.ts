// @ts-nocheck
import { supabase, getSessionKey } from './supabase';

// In-memory caches for sync access (populated async on startup, write-through to Supabase)
let _membersCache = [];
let _ordersCache = [];
let _productsCache = [];
let _looksCache = [];
let _reelsCache = [];
let _salesTargetsCache = { daily: 500, monthly: 5000, monthlyUnits: 40 };
let _storeConfigCache: any = { whatsappNumber: '', socialLinks: {} };
let _reelSocialCache = { likedReels: {}, savedReels: {}, followedHandles: {}, likedComments: {}, commentsByReel: {}, customReels: [] };
let _reelCommentsCache = {};
let _initialized = false;
let _initPromise = null;

const LOCK_TTL_MS = 24 * 60 * 60 * 1000;

const parseTimeMs = iso => {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? t : Date.now();
};

const normalizePhone = raw => {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('60') && digits.length >= 10) return '0' + digits.slice(2);
  return digits;
};

// Convert DB order_items rows to the app's item format
const dbItemToAppItem = row => ({
  dbId: row.id ?? null, // id baris order_items — untuk kemas kini yang tepat
  id: String(row.item_id || ''),
  variantId: Number(row.variant_id || 0),
  name: String(row.name || 'Item'),
  size: String(row.size || '-'),
  qty: Math.max(1, parseInt(row.qty, 10) || 1),
  unitPrice: Math.max(0, Number(row.unit_price) || 0),
  image: String(row.image || ''),
  status: row.status === 'paid' ? 'paid' : (row.status === 'unlocked' ? 'unlocked' : 'locked'),
  stockDeducted: Boolean(row.stock_deducted),
  lockedAt: row.locked_at ? new Date(row.locked_at).toISOString() : null,
  paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
  unlockedAt: row.unlocked_at ? new Date(row.unlocked_at).toISOString() : null,
  unlockReason: row.unlock_reason ? String(row.unlock_reason) : null
});

// Convert DB orders + items to the app's order format
const buildOrdersFromDb = (orders, items) => {
  const itemsByOrder = {};
  for (const it of items) {
    if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
    itemsByOrder[it.order_id].push(it);
  }
  return orders.map(ord => ({
    id: String(ord.id),
    ref: String(ord.ref),
    customerName: String(ord.customer_name || 'Pelanggan Sahira'),
    customerPhone: String(ord.customer_phone || ''),
    createdAt: new Date(ord.created_at).toISOString(),
    items: (itemsByOrder[ord.id] || []).map(dbItemToAppItem)
  })).filter(o => o.items.length > 0);
};

// ---- Pembantu: terima nama kolum alternatif (cth: jadual yang dicipta oleh Bolt) ----
const pick = (row, ...keys) => {
  for (const k of keys) { if (row && row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k]; }
  return undefined;
};
const toList = v => {
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return [];
    if (t.startsWith('[')) { try { const j = JSON.parse(t); if (Array.isArray(j)) return j.map(x => String(x).trim()).filter(Boolean); } catch (_) {} }
    if (t.startsWith('{') && t.endsWith('}')) return t.slice(1, -1).split(',').map(x => x.replace(/^"|"$/g, '').trim()).filter(Boolean);
    return t.split(/[|,]/).map(x => x.trim()).filter(Boolean);
  }
  return [];
};
const toJsonArray = v => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { const j = JSON.parse(v); return Array.isArray(j) ? j : []; } catch (_) { return []; } }
  return [];
};
const toBool = v => v === true || v === 1 || /^(true|t|1|yes|new|baru)$/i.test(String(v ?? ''));

// Convert DB product row to app format
const dbProductToApp = row => ({
  id: String(pick(row, 'id', 'product_id', 'sku') ?? ''),
  name: String(pick(row, 'name', 'title', 'product_name') || 'Item'),
  type: String(pick(row, 'type', 'vendor') || 'Sahira Premium Outlet'),
  category: String(pick(row, 'category') || 'apparel').toLowerCase(),
  isNew: row.is_new !== undefined ? toBool(row.is_new) : (row.isNew !== undefined ? toBool(row.isNew) : (row.condition ? /new|baru/i.test(row.condition) : true)),
  price: Number(pick(row, 'price', 'harga')) || 0,
  discount: Number(pick(row, 'discount')) || 0,
  offerEnabled: Boolean(row.offer_enabled),
  offerType: String(row.offer_type || 'flash_sale'),
  offerLabel: String(row.offer_label || ''),
  offerDiscount: Number(row.offer_discount) || 0,
  offerEndsAt: row.offer_ends_at ? new Date(row.offer_ends_at).toISOString() : null,
  stock: Number(pick(row, 'stock', 'quantity', 'qty', 'stok')) || 0,
  sizes: toList(pick(row, 'sizes', 'size')),
  image: String(pick(row, 'image', 'image_url', 'imageUrl', 'img', 'photo') || ''),
  url: String(row.url || ''),
  // Atribut penapis Gallery (kolum baru — mungkin belum wujud jika migration belum dijalankan)
  ...(row.color != null ? { color: String(row.color) } : {}),
  ...(row.brand != null ? { brand: String(row.brand) } : {}),
  ...(row.material != null ? { material: String(row.material) } : {}),
  ...(row.style != null ? { style: String(row.style) } : {}),
  ...(row.code != null && String(row.code).trim() ? { code: String(row.code).trim() } : {})
});
let _productAttrColumnsMissing = false;
const PRODUCT_ATTR_COLUMNS = ['color', 'brand', 'material', 'style', 'code'];
let _lookCodeColumnMissing = false;

// Convert DB look row to app format
const dbLookToApp = row => ({
  name: String(pick(row, 'name', 'title') || 'Outfit'),
  desc: String(pick(row, 'description', 'desc') || ''),
  src: String(pick(row, 'src', 'image', 'image_url', 'imageUrl') || ''),
  srcset: String(row.srcset || ''),
  products: toList(pick(row, 'products', 'product_ids', 'items')),
  pins: toJsonArray(pick(row, 'pins')),
  ...(row.code != null && String(row.code).trim() ? { code: String(row.code).trim() } : {})
});

// Convert DB reel row to app format
const dbReelToApp = row => ({
  id: String(row.id),
  lookIndex: Number(pick(row, 'look_index', 'lookIndex')) || 0,
  videoUrl: String(pick(row, 'video_url', 'videoUrl', 'url') || ''),
  handle: String(row.handle || '@sahirapremiumoutlet'),
  verified: row.verified !== false,
  following: row.following !== false,
  category: String(row.category || 'apparel'),
  caption: String(row.caption || ''),
  audio: String(row.audio || ''),
  baseLikes: Number(row.base_likes) || 0,
  baseSaves: Number(row.base_saves) || 0,
  baseShares: Number(row.base_shares) || 0,
  bgTone: Array.isArray(row.bg_tone) ? row.bg_tone : ['#151515', '#282625'],
  comments: Array.isArray(row.comments) ? row.comments : []
});

// ============ STATUS SAMBUNGAN DATABASE ============
// Rekod hasil setiap jadual supaya admin nampak punca jika data tidak keluar
const _dbStatus: any = { host: '', checkedAt: null, tables: {} };
export function getDbStatus() { return _dbStatus; }
try { _dbStatus.host = new URL(import.meta.env.VITE_SUPABASE_URL || '').host; } catch (_) { _dbStatus.host = ''; }

// Cuba pertanyaan penuh; jika gagal (cth: kolum sort_order tiada), cuba semula dengan select('*') biasa
async function safeSelect(table, build, { single = false } = {}) {
  const record = (res, fallback) => {
    const rows = single ? (res.data ? 1 : 0) : (Array.isArray(res.data) ? res.data.length : 0);
    _dbStatus.tables[table] = { count: rows, error: res.error ? String(res.error.message || res.error) : '', code: res.error?.code || '', fallback };
    if (res.error) console.warn(`[Sahira DB] ${table}: ${res.error.message || res.error}`);
  };
  try {
    const res = await build(supabase.from(table).select('*'));
    if (!res.error) { record(res, false); return res; }
    const plain = single ? await supabase.from(table).select('*').limit(1) : await supabase.from(table).select('*');
    const res2 = single ? { data: Array.isArray(plain.data) ? (plain.data[0] || null) : null, error: plain.error } : plain;
    record(res2.error ? res : res2, true);
    return res2.error ? { data: single ? null : [], error: res.error } : res2;
  } catch (err) {
    _dbStatus.tables[table] = { count: 0, error: String(err?.message || err), code: 'NETWORK', fallback: false };
    console.warn(`[Sahira DB] ${table}:`, err);
    return { data: single ? null : [], error: err };
  }
}

// ============ INITIALIZATION ============
export async function initDatabase() {
  if (_initPromise) return _initPromise;
  _initPromise = (async () => {
    try {
      // Load all data in parallel
      const [membersRes, ordersRes, orderItemsRes, productsRes, looksRes, reelsRes, targetsRes, configRes, socialRes, commentsRes] = await Promise.all([
        safeSelect('members', q => q.order('created_at', { ascending: false })),
        safeSelect('orders', q => q.order('created_at', { ascending: false })),
        safeSelect('order_items', q => q),
        safeSelect('products', q => q.order('sort_order', { ascending: true })),
        safeSelect('looks', q => q.order('sort_order', { ascending: true })),
        safeSelect('reels', q => q.order('sort_order', { ascending: true })),
        safeSelect('sales_targets', q => q.eq('id', 1).maybeSingle(), { single: true }),
        safeSelect('store_config', q => q.eq('id', 1).maybeSingle(), { single: true }),
        safeSelect('reel_social', q => q.eq('session_key', getSessionKey())),
        safeSelect('reel_comments', q => q),
      ]);
      _dbStatus.checkedAt = new Date().toISOString();
      try { console.table(Object.fromEntries(Object.entries(_dbStatus.tables).map(([k, v]: any) => [k, { baris: v.count, ralat: v.error }]))); } catch (_) {}

      _membersCache = membersRes.data || [];
      _ordersCache = buildOrdersFromDb(ordersRes.data || [], orderItemsRes.data || []);
      _productsCache = (productsRes.data || []).map(dbProductToApp).filter(p => p.id);
      _looksCache = (looksRes.data || []).map(dbLookToApp);
      _reelsCache = (reelsRes.data || []).map(dbReelToApp);

      if (targetsRes.data) {
        _salesTargetsCache = {
          daily: Number(targetsRes.data.daily) || 500,
          monthly: Number(targetsRes.data.monthly) || 5000,
          monthlyUnits: parseInt(targetsRes.data.monthly_units, 10) || 40
        };
      }
      if (configRes.data) {
        const sl = configRes.data.social_links;
        _storeConfigCache = {
          whatsappNumber: String(configRes.data.whatsapp_number || ''),
          socialLinks: sl && typeof sl === 'object' ? sl : {}
        };
      }

      // Build reel social cache
      const social = {};
      const likedReels = {}, savedReels = {}, followedHandles = {};
      for (const row of (socialRes.data || [])) {
        if (row.is_liked) likedReels[row.reel_id] = true;
        if (row.is_saved) savedReels[row.reel_id] = true;
        if (row.is_following) followedHandles[row.reel_id] = true;
      }
      // Build comments cache from reel_comments table
      const commentsByReel = {};
      for (const c of (commentsRes.data || [])) {
        if (!commentsByReel[c.reel_id]) commentsByReel[c.reel_id] = [];
        const commentObj = {
          id: String(c.id),
          author: String(c.author || ''),
          text: String(c.text || ''),
          time: 'baru',
          likes: Number(c.likes) || 0,
          replies: []
        };
        if (c.parent_id) {
          const parent = commentsByReel[c.reel_id]?.find(p => p.id === String(c.parent_id));
          if (parent) parent.replies.push(commentObj);
          else commentsByReel[c.reel_id].push(commentObj);
        } else {
          commentsByReel[c.reel_id].push(commentObj);
        }
      }
      _reelSocialCache = { likedReels, savedReels, followedHandles, likedComments: {}, commentsByReel, customReels: [] };
      _reelCommentsCache = commentsByReel;

      _initialized = true;
    } catch (err) {
      console.warn('Supabase init failed, using defaults:', err);
      _initialized = true;
    }
  })();
  return _initPromise;
}

// ============ MEMBERS ============
export function getMembersCache() { return _membersCache; }

export async function upsertMember(member) {
  const phoneNorm = normalizePhone(member.phone);
  const existing = _membersCache.find(m => m.phone_norm === phoneNorm);
  if (existing) {
    existing.name = member.name || existing.name;
    existing.phone = member.phone || existing.phone;
    existing.last_login_at = new Date().toISOString();
    try {
      await supabase.from('members').update({
        name: existing.name,
        phone: existing.phone,
        last_login_at: existing.last_login_at
      }).eq('phone_norm', phoneNorm);
    } catch (_) {}
    return existing;
  }
  const newMember = {
    name: member.name,
    phone: member.phone,
    phone_norm: phoneNorm,
    created_at: new Date().toISOString(),
    last_login_at: new Date().toISOString(),
    tier: 'member'
  };
  // Masukkan ke senarai serta-merta (admin terus nampak), simpan ke database di latar belakang
  _membersCache.unshift(newMember);
  try {
    const { data } = await supabase.from('members').insert({
      name: newMember.name,
      phone: newMember.phone,
      phone_norm: newMember.phone_norm,
      created_at: newMember.created_at,
      last_login_at: newMember.last_login_at
    }).select().single();
    if (data) Object.assign(newMember, data);
  } catch (_) {}
  return newMember;
}

// Tahap ahli: 'member' (biasa) atau 'vip' — dinaik taraf oleh admin
let _memberTierColumnMissing = false;
export async function setMemberTier(phoneNorm, tier) {
  const t = tier === 'vip' ? 'vip' : 'member';
  const m = _membersCache.find(x => x.phone_norm === phoneNorm);
  if (!m) return { ok: false, error: 'not_found' };
  m.tier = t;
  m.vip_since = t === 'vip' ? (m.vip_since || new Date().toISOString()) : null;
  if (_memberTierColumnMissing) return { ok: false, error: 'column_missing' };
  try {
    const { error } = await supabase.from('members').update({ tier: t, vip_since: m.vip_since }).eq('phone_norm', phoneNorm);
    if (error) {
      if (/tier|vip_since/.test(String(error.message || ''))) {
        _memberTierColumnMissing = true;
        console.warn('Kolum tier/vip_since belum wujud dalam jadual members. Jalankan migration 20261125110000_add_member_vip.sql.');
        return { ok: false, error: 'column_missing' };
      }
      return { ok: false, error: error.message };
    }
  } catch (err) {
    return { ok: false, error: String(err) };
  }
  return { ok: true };
}

// Muat semula senarai ahli (supaya status VIP terkini sampai ke pelanggan)
export async function refreshMembersFromDb() {
  try {
    const { data, error } = await supabase.from('members').select('*').order('created_at', { ascending: false });
    if (error || !data) return false;
    // kekalkan ahli tempatan yang belum sempat disimpan ke database
    const dbNorms = new Set(data.map(m => m.phone_norm));
    const pending = _membersCache.filter(m => m.phone_norm && !dbNorms.has(m.phone_norm));
    _membersCache = [...pending, ...data];
    return true;
  } catch (_) {
    return false;
  }
}

export async function deleteMember(phoneNorm) {
  _membersCache = _membersCache.filter(m => m.phone_norm !== phoneNorm);
  try { await supabase.from('members').delete().eq('phone_norm', phoneNorm); } catch (_) {}
}

// ============ ORDERS ============
export function getOrdersCache() { return _ordersCache; }

const sweepExpiredLocks = list => {
  const now = Date.now();
  const expired = [];
  list.forEach(ord => {
    ord.items.forEach(it => {
      if (it.status === 'locked') {
        const lockedMs = parseTimeMs(it.lockedAt || ord.createdAt);
        if (now - lockedMs >= LOCK_TTL_MS) {
          it.status = 'unlocked';
          it.unlockedAt = new Date(lockedMs + LOCK_TTL_MS).toISOString();
          it.unlockReason = 'auto-24h';
          if (it.dbId != null) expired.push(it);
        }
      }
    });
  });
  // Simpan status auto-unlock ke Supabase supaya semua peranti nampak stok dipulangkan
  expired.forEach(it => {
    supabase.from('order_items')
      .update({ status: 'unlocked', unlocked_at: it.unlockedAt, unlock_reason: 'auto-24h' })
      .eq('id', it.dbId).eq('status', 'locked')
      .then(() => {}, () => {});
  });
  return expired.length;
};

// Kuantiti yang sedang "ditahan" bagi setiap produk:
//  - item di-lock (belum tamat 24 jam), dan
//  - item sudah dibayar tetapi stok belum ditolak.
export function getReservedQtyByItem() {
  sweepExpiredLocks(_ordersCache);
  const map = {};
  _ordersCache.forEach(ord => ord.items.forEach(it => {
    if (it.status === 'locked' || (it.status === 'paid' && !it.stockDeducted)) {
      map[it.id] = (map[it.id] || 0) + it.qty;
    }
  }));
  return map;
}

// Muat semula pesanan dari Supabase (untuk stok terkini di semua peranti)
export async function refreshOrdersFromDb() {
  try {
    const [ordersRes, itemsRes] = await Promise.all([
      supabase.from('orders').select('*').order('created_at', { ascending: false }),
      supabase.from('order_items').select('*')
    ]);
    if (ordersRes.error || itemsRes.error) return false;
    _ordersCache = buildOrdersFromDb(ordersRes.data || [], itemsRes.data || []);
    sweepExpiredLocks(_ordersCache);
    return true;
  } catch (_) {
    return false;
  }
}

const updateOrderItemRow = async (ord, itemIdx, updates) => {
  const item = ord.items[itemIdx];
  if (!item) return;
  try {
    if (item.dbId != null) {
      await supabase.from('order_items').update(updates).eq('id', item.dbId);
      return;
    }
    // fallback lama (tiada dbId): cari ikut kedudukan
    const { data: dbItems } = await supabase.from('order_items').select('id').eq('order_id', ord.id).order('id', { ascending: true });
    if (dbItems && dbItems[itemIdx]) {
      item.dbId = dbItems[itemIdx].id;
      await supabase.from('order_items').update(updates).eq('id', item.dbId);
    }
  } catch (_) {}
};

export function addOrderToDb({ customerName, customerPhone, items }) {
  // Satu id & satu nombor rujukan sahaja — sama di WhatsApp pelanggan, cache dan Supabase
  const now = new Date().toISOString();
  const orderId = 'ord-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const ref = 'SHR-' + Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');

  const orderItems = (items || []).map(it => ({
    order_id: orderId,
    item_id: String(it.id || ''),
    variant_id: Number(it.variantId || 0),
    name: String(it.name || 'Item'),
    size: String(it.size || '-'),
    qty: Math.max(1, parseInt(it.qty, 10) || 1),
    unit_price: Math.max(0, Number(it.unitPrice) || 0),
    image: String(it.image || ''),
    status: 'locked',
    stock_deducted: false,
    locked_at: now
  }));

  const appOrder = {
    id: orderId,
    ref,
    customerName: customerName || 'Pelanggan Sahira',
    customerPhone: customerPhone || '',
    createdAt: now,
    items: orderItems.map(oi => ({
      dbId: null,
      id: oi.item_id,
      variantId: oi.variant_id,
      name: oi.name,
      size: oi.size,
      qty: oi.qty,
      unitPrice: Number(oi.unit_price),
      image: oi.image,
      status: 'locked',
      stockDeducted: false,
      lockedAt: now,
      paidAt: null,
      unlockedAt: null,
      unlockReason: null
    }))
  };
  // Masuk ke cache serta-merta → stok di kedai terus ditolak tanpa tunggu rangkaian
  _ordersCache.unshift(appOrder);

  // Simpan ke Supabase di latar belakang
  (async () => {
    try {
      await supabase.from('orders').insert({
        id: orderId,
        ref,
        customer_name: appOrder.customerName,
        customer_phone: appOrder.customerPhone,
        created_at: now
      });
      if (orderItems.length) {
        const { data: inserted } = await supabase.from('order_items').insert(orderItems).select('id');
        if (Array.isArray(inserted)) inserted.forEach((row, i) => { if (appOrder.items[i]) appOrder.items[i].dbId = row.id; });
      }
    } catch (err) {
      console.warn('Supabase order insert failed:', err);
    }
  })();

  return appOrder;
}

export async function toggleOrderItemInDb(orderId, itemIdx, targetStatus) {
  const ord = _ordersCache.find(o => o.id === orderId);
  if (!ord || !ord.items[itemIdx]) return null;
  const item = ord.items[itemIdx];
  const now = new Date().toISOString();
  let nextStatus = targetStatus;
  if (nextStatus !== 'paid' && nextStatus !== 'locked' && nextStatus !== 'unlocked') {
    nextStatus = item.status === 'paid' ? 'locked' : 'paid';
  }
  item.status = nextStatus;
  const updates = { status: nextStatus };
  if (nextStatus === 'paid') {
    item.paidAt = now; item.unlockedAt = null; item.unlockReason = null;
    updates.paid_at = now; updates.unlocked_at = null; updates.unlock_reason = null;
  } else if (nextStatus === 'locked') {
    item.lockedAt = now; item.paidAt = null; item.unlockedAt = null; item.unlockReason = null;
    updates.locked_at = now; updates.paid_at = null; updates.unlocked_at = null; updates.unlock_reason = null;
  } else {
    item.paidAt = null; item.unlockedAt = now; item.unlockReason = 'manual';
    updates.paid_at = null; updates.unlocked_at = now; updates.unlock_reason = 'manual';
  }
  await updateOrderItemRow(ord, itemIdx, updates);
  return item;
}

export async function markOrderPaidInDb(orderId) {
  const ord = _ordersCache.find(o => o.id === orderId);
  if (!ord) return false;
  const now = new Date().toISOString();
  ord.items.forEach(it => {
    if (it.status !== 'paid') {
      it.status = 'paid';
      it.paidAt = now;
      it.unlockedAt = null;
      it.unlockReason = null;
    }
  });
  try {
    await supabase.from('order_items').update({ status: 'paid', paid_at: now, unlocked_at: null, unlock_reason: null }).eq('order_id', orderId).neq('status', 'paid');
  } catch (_) {}
  return true;
}

export async function markItemStockDeductedInDb(orderId, itemIdx, deducted = true) {
  const ord = _ordersCache.find(o => o.id === orderId);
  if (!ord || !ord.items[itemIdx]) return false;
  ord.items[itemIdx].stockDeducted = Boolean(deducted);
  await updateOrderItemRow(ord, itemIdx, { stock_deducted: Boolean(deducted) });
  return true;
}

export async function deleteOrderFromDb(orderId) {
  _ordersCache = _ordersCache.filter(o => o.id !== orderId);
  try { await supabase.from('orders').delete().eq('id', orderId); } catch (_) {}
}

export function getSummaryStatsFromCache() {
  sweepExpiredLocks(_ordersCache);
  let lockedUnits = 0, lockedValue = 0, paidUnits = 0, paidValue = 0, unlockedUnits = 0, unlockedValue = 0;
  const byItem = {};
  _ordersCache.forEach(ord => {
    ord.items.forEach(it => {
      if (!byItem[it.id]) byItem[it.id] = { id: it.id, name: it.name, image: it.image, lockedQty: 0, paidQty: 0, unlockedQty: 0, orderRefs: new Set() };
      byItem[it.id].orderRefs.add(ord.ref);
      if (it.status === 'paid') { paidUnits += it.qty; paidValue += it.unitPrice * it.qty; byItem[it.id].paidQty += it.qty; }
      else if (it.status === 'unlocked') { unlockedUnits += it.qty; unlockedValue += it.unitPrice * it.qty; byItem[it.id].unlockedQty += it.qty; }
      else { lockedUnits += it.qty; lockedValue += it.unitPrice * it.qty; byItem[it.id].lockedQty += it.qty; }
    });
  });
  return { orderCount: _ordersCache.length, lockedUnits, lockedValue, paidUnits, paidValue, unlockedUnits, unlockedValue, byItem };
}

// ============ PRODUCTS ============
export function getProductsCache() { return _productsCache; }

export async function saveProductsToDb(items) {
  // Upsert all products
  const rows = items.map((it, idx) => ({
    id: String(it.id),
    name: String(it.name || 'Item'),
    type: String(it.type || 'Sahira Premium Outlet'),
    category: String(it.category || 'apparel'),
    is_new: Boolean(it.isNew),
    price: Number(it.price) || 0,
    discount: Number(it.discount) || 0,
    offer_enabled: Boolean(it.offerEnabled),
    offer_type: String(it.offerType || 'flash_sale'),
    offer_label: String(it.offerLabel || ''),
    offer_discount: Math.min(95, Math.max(0, Number(it.offerDiscount) || 0)),
    offer_ends_at: it.offerEndsAt || null,
    stock: Number(it.stock) || 0,
    sizes: Array.isArray(it.sizes) ? it.sizes : [],
    image: String(it.image || ''),
    url: String(it.url || ''),
    color: String(it.color || ''),
    brand: String(it.brand || ''),
    material: String(it.material || ''),
    style: String(it.style || ''),
    code: String(it.code || ''),
    sort_order: idx
  }));
  const previousIds = _productsCache.map(p => p.id);
  _productsCache = items;
  try {
    // Delete products not in the new list
    const newIds = rows.map(r => r.id);
    const toDelete = previousIds.filter(id => !newIds.includes(id));
    if (toDelete.length) await supabase.from('products').delete().in('id', toDelete);
    // Upsert
    for (const row of rows) {
      const payload = { ...row };
      if (_productAttrColumnsMissing) PRODUCT_ATTR_COLUMNS.forEach(c => delete payload[c]);
      const { error } = await supabase.from('products').upsert(payload, { onConflict: 'id' });
      // Jika kolum atribut belum ditambah dalam Supabase, simpan tanpa kolum tersebut (data lain tetap selamat)
      if (error && !_productAttrColumnsMissing && PRODUCT_ATTR_COLUMNS.some(c => String(error.message || '').includes(c))) {
        _productAttrColumnsMissing = true;
        console.warn('Kolum color/brand/material/style/code belum wujud dalam jadual products. Jalankan migration 20261125 (attributes & item codes).');
        PRODUCT_ATTR_COLUMNS.forEach(c => delete payload[c]);
        await supabase.from('products').upsert(payload, { onConflict: 'id' });
      }
    }
  } catch (err) {
    console.warn('Supabase products save failed:', err);
  }
}

// ============ LOOKS ============
export function getLooksCache() { return _looksCache; }

export async function saveLooksToDb(looks) {
  const rows = looks.map((lk, idx) => ({
    name: String(lk.name || 'Outfit'),
    description: String(lk.desc || ''),
    src: String(lk.src || ''),
    srcset: String(lk.srcset || ''),
    products: Array.isArray(lk.products) ? lk.products : [],
    pins: Array.isArray(lk.pins) ? lk.pins : [],
    code: String(lk.code || ''),
    sort_order: idx
  }));
  _looksCache = looks;
  try {
    // Clear and re-insert (looks don't have stable IDs in the app)
    await supabase.from('looks').delete().neq('id', '00000000-0000-0000-0000-000000000000');
    if (rows.length) {
      const payload = _lookCodeColumnMissing ? rows.map(({ code, ...r }) => r) : rows;
      const { error } = await supabase.from('looks').insert(payload);
      // Kolum code belum wujud → simpan tanpa kod (data lain tetap selamat)
      if (error && !_lookCodeColumnMissing && String(error.message || '').includes('code')) {
        _lookCodeColumnMissing = true;
        console.warn('Kolum code belum wujud dalam jadual looks. Jalankan migration 20261125100000_add_item_codes.sql.');
        await supabase.from('looks').insert(rows.map(({ code, ...r }) => r));
      }
    }
  } catch (err) {
    console.warn('Supabase looks save failed:', err);
  }
}

// ============ REELS ============
export function getReelsCache() { return _reelsCache; }

export async function saveReelsToDb(reels) {
  const rows = reels.map((r, idx) => ({
    id: String(r.id),
    look_index: Number(r.lookIndex) || 0,
    video_url: String(r.videoUrl || ''),
    handle: String(r.handle || '@sahirapremiumoutlet'),
    verified: r.verified !== false,
    following: r.following !== false,
    category: String(r.category || 'apparel'),
    caption: String(r.caption || ''),
    audio: String(r.audio || ''),
    base_likes: Number(r.baseLikes) || 0,
    base_saves: Number(r.baseSaves) || 0,
    base_shares: Number(r.baseShares) || 0,
    bg_tone: Array.isArray(r.bgTone) ? r.bgTone : ['#151515', '#282625'],
    comments: Array.isArray(r.comments) ? r.comments : [],
    sort_order: idx
  }));
  const previousReelIds = _reelsCache.map(r => r.id);
  _reelsCache = reels;
  try {
    const newIds = rows.map(r => r.id);
    const toDelete = previousReelIds.filter(id => !newIds.includes(id));
    if (toDelete.length) await supabase.from('reels').delete().in('id', toDelete);
    for (const row of rows) {
      await supabase.from('reels').upsert(row, { onConflict: 'id' });
    }
  } catch (err) {
    console.warn('Supabase reels save failed:', err);
  }
}

// ============ STORE CONFIG ============
export function getStoreConfigCache() { return _storeConfigCache; }

export async function saveStoreConfigToDb(whatsappNumber) {
  _storeConfigCache.whatsappNumber = String(whatsappNumber || '').replace(/[^\d]/g, '');
  try {
    await supabase.from('store_config').upsert({
      id: 1,
      whatsapp_number: _storeConfigCache.whatsappNumber,
      updated_at: new Date().toISOString()
    });
  } catch (_) {}
}

// Pautan media sosial di footer (TikTok, Facebook, Instagram, Threads, YouTube, Telegram)
export async function saveSocialLinksToDb(links) {
  _storeConfigCache.socialLinks = { ...(links || {}) };
  try {
    const { error } = await supabase.from('store_config').upsert({
      id: 1,
      whatsapp_number: _storeConfigCache.whatsappNumber || '',
      social_links: _storeConfigCache.socialLinks,
      updated_at: new Date().toISOString()
    });
    if (error) {
      if (String(error.message || '').includes('social_links')) {
        console.warn('Kolum social_links belum wujud dalam store_config. Jalankan migration 20261126080000_add_social_links.sql.');
        return { ok: false, error: 'column_missing' };
      }
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// ============ SALES TARGETS ============
export function getSalesTargetsCache() { return _salesTargetsCache; }

export async function saveSalesTargetsToDb(t) {
  _salesTargetsCache = { daily: t.daily, monthly: t.monthly, monthlyUnits: t.monthlyUnits };
  try {
    await supabase.from('sales_targets').upsert({
      id: 1,
      daily: t.daily,
      monthly: t.monthly,
      monthly_units: t.monthlyUnits,
      updated_at: new Date().toISOString()
    });
  } catch (_) {}
}

// ============ REEL SOCIAL ============
export function getReelSocialCache() { return _reelSocialCache; }

export async function toggleReelLike(reelId, liked) {
  _reelSocialCache.likedReels[reelId] = liked ? true : undefined;
  try {
    if (liked) {
      await supabase.from('reel_social').upsert({ reel_id: reelId, session_key: getSessionKey(), is_liked: true });
    } else {
      const { data: existing } = await supabase.from('reel_social').select('*').eq('reel_id', reelId).eq('session_key', getSessionKey()).maybeSingle();
      if (existing) await supabase.from('reel_social').update({ is_liked: false }).eq('id', existing.id);
    }
  } catch (_) {}
}

export async function toggleReelSave(reelId, saved) {
  _reelSocialCache.savedReels[reelId] = saved ? true : undefined;
  try {
    if (saved) {
      await supabase.from('reel_social').upsert({ reel_id: reelId, session_key: getSessionKey(), is_saved: true });
    } else {
      const { data: existing } = await supabase.from('reel_social').select('*').eq('reel_id', reelId).eq('session_key', getSessionKey()).maybeSingle();
      if (existing) await supabase.from('reel_social').update({ is_saved: false }).eq('id', existing.id);
    }
  } catch (_) {}
}

export async function toggleReelFollow(reelId, following) {
  _reelSocialCache.followedHandles[reelId] = following ? true : undefined;
  try {
    if (following) {
      await supabase.from('reel_social').upsert({ reel_id: reelId, session_key: getSessionKey(), is_following: true });
    } else {
      const { data: existing } = await supabase.from('reel_social').select('*').eq('reel_id', reelId).eq('session_key', getSessionKey()).maybeSingle();
      if (existing) await supabase.from('reel_social').update({ is_following: false }).eq('id', existing.id);
    }
  } catch (_) {}
}

export async function addReelComment(reelId, author, text, parentId) {
  try {
    const { data } = await supabase.from('reel_comments').insert({
      reel_id: reelId,
      author: String(author || ''),
      text: String(text || ''),
      parent_id: parentId || null
    }).select().single();
    if (data) {
      if (!_reelSocialCache.commentsByReel[reelId]) _reelSocialCache.commentsByReel[reelId] = [];
      const commentObj = { id: String(data.id), author: data.author, text: data.text, time: 'baru', likes: 0, replies: [] };
      if (parentId) {
        const parent = _reelSocialCache.commentsByReel[reelId].find(p => p.id === parentId);
        if (parent) parent.replies.push(commentObj);
        else _reelSocialCache.commentsByReel[reelId].push(commentObj);
      } else {
        _reelSocialCache.commentsByReel[reelId].push(commentObj);
      }
      return commentObj;
    }
  } catch (_) {}
  return null;
}

// ============ FULL ADMIN CONFIG SAVE ============
export async function saveAdminConfigToDb(cfg) {
  await Promise.all([
    saveProductsToDb(cfg.items || []),
    saveLooksToDb(cfg.looks || []),
    saveReelsToDb(cfg.reels || []),
    saveStoreConfigToDb(cfg.whatsappNumber || '')
  ]);
}

// ============ RESET TO DEFAULTS ============
export async function resetAdminConfigInDb() {
  // The app will re-seed from DEFAULT_ITEMS/LOOKS/REELS constants
  // We just clear the DB so the defaults are used
  try {
    await Promise.all([
      supabase.from('products').delete().neq('id', ''),
      supabase.from('looks').delete().neq('id', '00000000-0000-0000-0000-000000000000'),
      supabase.from('reels').delete().neq('id', ''),
      supabase.from('store_config').update({ whatsapp_number: '' }).eq('id', 1)
    ]);
  } catch (_) {}
  _productsCache = [];
  _looksCache = [];
  _reelsCache = [];
  _storeConfigCache.whatsappNumber = '';
}

export { normalizePhone, LOCK_TTL_MS };
