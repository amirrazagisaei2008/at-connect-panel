/**
 * AT CONNECT Free Cloud Admin Panel & API (v2.9.3)
 * 100% FREE on Cloudflare Workers + Cloudflare KV + GitHub (ZERO VPS!)
 *
 * Features:
 * 1. STRICT Admin-Created Usernames with 1 / 2 / 3 User Capacity (تک، دو، سه کاربره):
 *    - Only usernames created by the Admin can log in (arbitrary self-registration is blocked)
 *    - Each username enforces its exact device slot limit (maxDevices: 1, 2, or 3)
 *    - Admin can change capacity (1/2/3) or unbind all devices anytime
 * 2. Exact 14 Countries ONLY (DE, AE, GB, CN, SA, US, JP, OM, TR, SE, DK, NO, CA, BR)
 *    with per-country Live Status (online / busy / maintenance / offline)
 *    AND customizable Fluctuating Ping Range (pingMin .. pingMax ms) for WireGuard & Hosts
 * 3. Per-user Allowed Service (WireGuard / Hosts / Both), Volume (GB) & Duration (Days), Reset Usage, Full Delete
 * 4. Forced Update control redirecting users to Telegram Channel (@AT_server)
 * 5. Built-in Luxury Obsidian-Turquoise RTL Web Admin UI at /admin
 */

const STORE_KEY = 'at_vpn_store_v28';
const VALID_STATUSES = ['online', 'busy', 'maintenance', 'offline'];
const VALID_MODES = ['both', 'wireguard', 'hosts'];
const BYTES_PER_GB = 1024 * 1024 * 1024;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// EXACT 14 COUNTRIES ONLY (ordered as specified)
const DEFAULT_COUNTRIES = [
  { code: 'DE', flag: '🇩🇪', nameFa: 'آلمان', status: 'online', pingMin: 60, pingMax: 80 },
  { code: 'AE', flag: '🇦🇪', nameFa: 'امارات', status: 'online', pingMin: 55, pingMax: 75 },
  { code: 'GB', flag: '🇬🇧', nameFa: 'انگلیس', status: 'online', pingMin: 62, pingMax: 82 },
  { code: 'CN', flag: '🇨🇳', nameFa: 'چین', status: 'online', pingMin: 75, pingMax: 95 },
  { code: 'SA', flag: '🇸🇦', nameFa: 'عربستان', status: 'online', pingMin: 58, pingMax: 78 },
  { code: 'US', flag: '🇺🇸', nameFa: 'آمریکا', status: 'online', pingMin: 80, pingMax: 105 },
  { code: 'JP', flag: '🇯🇵', nameFa: 'ژاپن', status: 'online', pingMin: 78, pingMax: 98 },
  { code: 'OM', flag: '🇴🇲', nameFa: 'عمان', status: 'online', pingMin: 55, pingMax: 75 },
  { code: 'TR', flag: '🇹🇷', nameFa: 'ترکیه', status: 'online', pingMin: 50, pingMax: 70 },
  { code: 'SE', flag: '🇸🇪', nameFa: 'سوئد', status: 'online', pingMin: 64, pingMax: 84 },
  { code: 'DK', flag: '🇩🇰', nameFa: 'دانمارک', status: 'online', pingMin: 63, pingMax: 83 },
  { code: 'NO', flag: '🇳🇴', nameFa: 'نروژ', status: 'online', pingMin: 65, pingMax: 85 },
  { code: 'CA', flag: '🇨🇦', nameFa: 'کانادا', status: 'online', pingMin: 82, pingMax: 105 },
  { code: 'BR', flag: '🇧🇷', nameFa: 'برزیل', status: 'online', pingMin: 95, pingMax: 120 },
];

const DEFAULT_UPDATE = {
  forceUpdate: false,
  minVersionCode: 14,
  latestVersionName: '2.9.3',
  telegramUrl: 'https://t.me/AT_server',
  message: 'نسخه جدید AT CONNECT منتشر شد. برای ادامه استفاده، لطفاً فایل جدید را از کانال تلگرام دریافت و نصب کنید.',
};

// In-memory fallback ONLY if deployed before binding AT_VPN_KV
let memoryFallbackStore = null;

function clampPingRange(minVal, maxVal, defMin, defMax) {
  let pMin = Number.isFinite(Number(minVal)) && Number(minVal) >= 1 ? Math.floor(Number(minVal)) : defMin;
  let pMax = Number.isFinite(Number(maxVal)) && Number(maxVal) >= 1 ? Math.floor(Number(maxVal)) : defMax;
  pMin = Math.max(1, Math.min(999, pMin));
  pMax = Math.max(1, Math.min(999, pMax));
  if (pMax < pMin) {
    const tmp = pMin;
    pMin = pMax;
    pMax = tmp;
  }
  return { pingMin: pMin, pingMax: pMax };
}

function normalizeCountryList(rawList) {
  const byCode = new Map();
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (item && item.code) {
        byCode.set(String(item.code).toUpperCase(), item);
      }
    }
  }
  return DEFAULT_COUNTRIES.map((def) => {
    const saved = byCode.get(def.code);
    const status = saved && VALID_STATUSES.includes(String(saved.status || '').toLowerCase())
      ? String(saved.status).toLowerCase()
      : def.status;
    const pings = clampPingRange(
      saved ? saved.pingMin : def.pingMin,
      saved ? saved.pingMax : def.pingMax,
      def.pingMin,
      def.pingMax
    );
    return {
      code: def.code,
      flag: def.flag,
      nameFa: def.nameFa,
      status,
      pingMin: pings.pingMin,
      pingMax: pings.pingMax,
    };
  });
}

function clampMaxDevices(val) {
  const n = Math.floor(Number(val));
  if (n === 2) return 2;
  if (n === 3) return 3;
  return 1;
}

function createDefaultStore() {
  return {
    users: [],
    countries: {
      wireguard: normalizeCountryList([]),
      hosts: normalizeCountryList([]),
    },
    update: { ...DEFAULT_UPDATE },
  };
}

function normalizeUser(u) {
  const mode = VALID_MODES.includes(String(u.accessMode || '').toLowerCase())
    ? String(u.accessMode).toLowerCase() : 'both';
  const totalGb = Number.isFinite(Number(u.totalGb)) && Number(u.totalGb) > 0
    ? Math.round(Number(u.totalGb) * 100) / 100 : 0;
  const usedBytes = Number.isFinite(Number(u.usedBytes)) && Number(u.usedBytes) > 0
    ? Math.floor(Number(u.usedBytes)) : 0;
  const durationDays = Number.isFinite(Number(u.durationDays)) && Number(u.durationDays) > 0
    ? Math.floor(Number(u.durationDays)) : 0;
  const expiresAt = Number.isFinite(Number(u.expiresAt)) && Number(u.expiresAt) > 0
    ? Math.floor(Number(u.expiresAt)) : 0;
  const maxDevices = clampMaxDevices(u.maxDevices);

  // Migrate legacy single `deviceId` string to `deviceIds` array cleanly
  const idSet = [];
  if (Array.isArray(u.deviceIds)) {
    for (const d of u.deviceIds) {
      const clean = String(d || '').trim().slice(0, 80);
      if (clean && !idSet.includes(clean)) idSet.push(clean);
    }
  }
  const legacyDev = String(u.deviceId || '').trim().slice(0, 80);
  if (legacyDev && !idSet.includes(legacyDev)) {
    idSet.push(legacyDev);
  }
  const deviceIds = idSet.slice(0, maxDevices);

  return {
    id: String(u.id || ''),
    name: String(u.name || '').trim().slice(0, 64),
    maxDevices,
    deviceIds,
    deviceId: deviceIds[0] || '',
    accessMode: mode,
    totalGb,
    usedBytes,
    durationDays,
    expiresAt,
    createdAt: Number(u.createdAt) || Date.now(),
    lastSeenAt: Number(u.lastSeenAt) || 0,
  };
}

function publicUserView(u) {
  const n = normalizeUser(u);
  const now = Date.now();
  const totalBytes = n.totalGb > 0 ? Math.floor(n.totalGb * BYTES_PER_GB) : 0;
  const quotaExpired = totalBytes > 0 && n.usedBytes >= totalBytes;
  const timeExpired = n.expiresAt > 0 && now >= n.expiresAt;
  return {
    id: n.id,
    name: n.name,
    maxDevices: n.maxDevices,
    activeDevices: n.deviceIds.length,
    deviceBound: n.deviceIds.length > 0,
    deviceFull: n.deviceIds.length >= n.maxDevices,
    accessMode: n.accessMode,
    totalGb: n.totalGb,
    usedBytes: n.usedBytes,
    durationDays: n.durationDays,
    expiresAt: n.expiresAt,
    quotaExpired,
    timeExpired,
    createdAt: n.createdAt,
    lastSeenAt: n.lastSeenAt,
  };
}

function normalizeStore(raw) {
  const base = createDefaultStore();
  if (!raw || typeof raw !== 'object') return base;
  const users = Array.isArray(raw.users)
    ? raw.users.filter((u) => u && u.id).map(normalizeUser) : [];
  const wg = normalizeCountryList(raw.countries && raw.countries.wireguard);
  const hosts = normalizeCountryList(raw.countries && raw.countries.hosts);
  const u = raw.update && typeof raw.update === 'object' ? raw.update : {};
  const update = {
    forceUpdate: Boolean(u.forceUpdate),
    minVersionCode: Number.isFinite(Number(u.minVersionCode)) && Number(u.minVersionCode) >= 1
      ? Math.floor(Number(u.minVersionCode)) : DEFAULT_UPDATE.minVersionCode,
    latestVersionName: typeof u.latestVersionName === 'string' && u.latestVersionName.trim()
      ? u.latestVersionName.trim().slice(0, 30) : DEFAULT_UPDATE.latestVersionName,
    telegramUrl: typeof u.telegramUrl === 'string' && u.telegramUrl.trim()
      ? u.telegramUrl.trim().slice(0, 300) : DEFAULT_UPDATE.telegramUrl,
    message: typeof u.message === 'string' && u.message.trim()
      ? u.message.trim().slice(0, 500) : DEFAULT_UPDATE.message,
  };
  return { users, countries: { wireguard: wg, hosts }, update };
}

async function loadStore(env) {
  if (env && env.AT_VPN_KV) {
    try {
      const txt = await env.AT_VPN_KV.get(STORE_KEY);
      if (txt) return normalizeStore(JSON.parse(txt));
      const legacy = await env.AT_VPN_KV.get('at_vpn_store_v27');
      if (legacy) {
        const migrated = normalizeStore(JSON.parse(legacy));
        await env.AT_VPN_KV.put(STORE_KEY, JSON.stringify(migrated));
        return migrated;
      }
    } catch (_) {}
    const fresh = createDefaultStore();
    await env.AT_VPN_KV.put(STORE_KEY, JSON.stringify(fresh));
    return fresh;
  }
  if (!memoryFallbackStore) memoryFallbackStore = createDefaultStore();
  return normalizeStore(memoryFallbackStore);
}

async function saveStore(env, store) {
  const clean = normalizeStore(store);
  if (env && env.AT_VPN_KV) {
    await env.AT_VPN_KV.put(STORE_KEY, JSON.stringify(clean));
  } else {
    memoryFallbackStore = clean;
  }
}

function getAdminPassword(env) {
  if (env && typeof env.ADMIN_PASSWORD === 'string' && env.ADMIN_PASSWORD.trim().length > 0) {
    return env.ADMIN_PASSWORD.trim();
  }
  return 'ATAdmin2026';
}

function makeUserId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return 'u_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Password',
    'Cache-Control': 'no-store',
  };
}

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(),
    },
  });
}

function htmlResp(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function readJson(request) {
  try {
    const txt = await request.text();
    if (!txt || !txt.trim()) return {};
    return JSON.parse(txt);
  } catch (_) {
    return {};
  }
}

function isAdminAuthorized(request, env) {
  const pass = request.headers.get('X-Admin-Password') || '';
  return pass.length > 0 && pass === getAdminPassword(env);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method;

    // 1. Health check
    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/health') {
      return jsonResp({
        ok: true,
        service: 'AT CONNECT Cloudflare Panel',
        version: '2.9.3',
        inviteOnly: true,
        multiDevicePlans: [1, 2, 3],
        countryCount: DEFAULT_COUNTRIES.length,
        kvBound: Boolean(env && env.AT_VPN_KV),
      });
    }

    // 2. Public config (countries with fluctuating ping + statuses + update rule)
    if (method === 'GET' && (pathname === '/api/public/countries' || pathname === '/api/public/config')) {
      const store = await loadStore(env);
      return jsonResp({ ok: true, countries: store.countries, update: store.update });
    }

    // 3. STRICT Admin-Created Username Login with 1 / 2 / 3 Device Capacity Lock
    if (method === 'POST' && (pathname === '/api/user/register' || pathname === '/api/user/login')) {
      const body = await readJson(request);
      const rawName = String(body.name || '').trim().slice(0, 64);
      const deviceId = String(body.deviceId || '').trim().slice(0, 80);
      if (!rawName) {
        return jsonResp({ ok: false, error: 'لطفاً نام کاربری اختصاصی خود را وارد کنید' }, 400);
      }
      if (!deviceId) {
        return jsonResp({ ok: false, error: 'شناسه دستگاه نامعتبر است' }, 400);
      }

      const store = await loadStore(env);
      const user = store.users.find((u) => u.name.toLowerCase() === rawName.toLowerCase());

      if (!user) {
        return jsonResp({
          ok: false,
          code: 'USERNAME_NOT_FOUND',
          error: 'این نام کاربری توسط مدیر ثبت نشده است. ورود فقط با نام کاربری اختصاصی مجاز است.',
        }, 403);
      }

      const alreadyBound = user.deviceIds.includes(deviceId);
      if (!alreadyBound) {
        if (user.deviceIds.length >= user.maxDevices) {
          const capLabel = user.maxDevices === 1 ? 'تک کاربره (۱ دستگاه)'
            : (user.maxDevices === 2 ? 'دو کاربره (۲ دستگاه)' : 'سه کاربره (۳ دستگاه)');
          return jsonResp({
            ok: false,
            code: 'ALREADY_IN_USE',
            error: `ظرفیت این نام کاربری (${capLabel}) تکمیل شده است و دستگاه جدید مجاز نیست.`,
          }, 403);
        }
        user.deviceIds.push(deviceId);
        user.deviceId = user.deviceIds[0] || '';
      }

      user.lastSeenAt = Date.now();
      await saveStore(env, store);
      return jsonResp({
        ok: true,
        user: publicUserView(user),
        countries: store.countries,
        update: store.update,
      });
    }

    // 4. Live user status heartbeat + volume consumption + multi-device verification + instant kick
    if (method === 'GET' && pathname === '/api/user/status') {
      const userId = String(url.searchParams.get('userId') || '').trim();
      const deviceId = String(url.searchParams.get('deviceId') || '').trim().slice(0, 80);
      const addBytesRaw = Number(url.searchParams.get('addBytes') || '0');
      const addBytes = Number.isFinite(addBytesRaw) && addBytesRaw > 0
        ? Math.min(Math.floor(addBytesRaw), 5 * BYTES_PER_GB) : 0;

      const store = await loadStore(env);
      if (!userId) {
        return jsonResp({
          ok: true, exists: false, kicked: false,
          countries: store.countries, update: store.update,
        });
      }

      const user = store.users.find((u) => u.id === userId);
      if (!user) {
        return jsonResp({
          ok: true, exists: false, kicked: true, reason: 'USER_DELETED',
          countries: store.countries, update: store.update,
        });
      }

      if (deviceId && !user.deviceIds.includes(deviceId)) {
        return jsonResp({
          ok: true, exists: false, kicked: true, reason: 'DEVICE_UNBOUND',
          countries: store.countries, update: store.update,
        });
      }

      const now = Date.now();
      let dirty = false;
      if (addBytes > 0) {
        const totalBytes = user.totalGb > 0 ? Math.floor(user.totalGb * BYTES_PER_GB) : 0;
        const nextUsed = user.usedBytes + addBytes;
        user.usedBytes = totalBytes > 0 ? Math.min(totalBytes, nextUsed) : nextUsed;
        user.lastSeenAt = now;
        dirty = true;
      } else if (now - (user.lastSeenAt || 0) > 45000) {
        user.lastSeenAt = now;
        dirty = true;
      }
      if (dirty) await saveStore(env, store);

      return jsonResp({
        ok: true, exists: true, kicked: false,
        user: publicUserView(user),
        countries: store.countries,
        update: store.update,
      });
    }

    // 5. Admin Login
    if (method === 'POST' && pathname === '/api/admin/login') {
      const body = await readJson(request);
      if (String(body.password || '') === getAdminPassword(env)) {
        return jsonResp({ ok: true });
      }
      return jsonResp({ ok: false, error: 'رمز مدیر اشتباه است' }, 401);
    }

    // 6. Protected Admin API
    if (pathname.startsWith('/api/admin/')) {
      if (!isAdminAuthorized(request, env)) {
        return jsonResp({ ok: false, error: 'احراز هویت مدیر نامعتبر است' }, 401);
      }

      if (method === 'GET' && pathname === '/api/admin/dashboard') {
        const store = await loadStore(env);
        return jsonResp({
          ok: true,
          users: store.users.map(publicUserView),
          countries: store.countries,
          update: store.update,
          kvBound: Boolean(env && env.AT_VPN_KV),
        });
      }

      // Create exclusive username (1, 2, or 3 users)
      if (method === 'POST' && pathname === '/api/admin/users') {
        const body = await readJson(request);
        const name = String(body.name || '').trim().slice(0, 64);
        if (!name) return jsonResp({ ok: false, error: 'نام کاربری را وارد کنید' }, 400);

        const store = await loadStore(env);
        const dup = store.users.find((u) => u.name.toLowerCase() === name.toLowerCase());
        if (dup) {
          return jsonResp({ ok: false, error: 'این نام کاربری قبلاً ساخته شده است' }, 409);
        }

        const mode = VALID_MODES.includes(String(body.accessMode || '').toLowerCase())
          ? String(body.accessMode).toLowerCase() : 'both';
        const totalGb = Number.isFinite(Number(body.totalGb)) && Number(body.totalGb) > 0
          ? Math.round(Number(body.totalGb) * 100) / 100 : 0;
        const durationDays = Number.isFinite(Number(body.durationDays)) && Number(body.durationDays) > 0
          ? Math.floor(Number(body.durationDays)) : 0;
        const maxDevices = clampMaxDevices(body.maxDevices);
        const now = Date.now();

        const user = normalizeUser({
          id: makeUserId(),
          name,
          maxDevices,
          deviceIds: [],
          accessMode: mode,
          totalGb,
          usedBytes: 0,
          durationDays,
          expiresAt: durationDays > 0 ? (now + durationDays * MS_PER_DAY) : 0,
          createdAt: now,
          lastSeenAt: 0,
        });
        store.users.unshift(user);
        await saveStore(env, store);
        return jsonResp({ ok: true, user: publicUserView(user) });
      }

      // Update user plan (maxDevices 1/2/3, service, volume, duration, resetUsage, unbindDevice)
      if (method === 'PUT' && pathname.startsWith('/api/admin/users/')) {
        const id = decodeURIComponent(pathname.slice('/api/admin/users/'.length));
        const body = await readJson(request);
        const store = await loadStore(env);
        const user = store.users.find((u) => u.id === id);
        if (!user) return jsonResp({ ok: false, error: 'کاربر یافت نشد' }, 404);

        if (body.accessMode !== undefined) {
          const m = String(body.accessMode).toLowerCase();
          if (VALID_MODES.includes(m)) user.accessMode = m;
        }
        if (body.maxDevices !== undefined) {
          user.maxDevices = clampMaxDevices(body.maxDevices);
          if (user.deviceIds.length > user.maxDevices) {
            user.deviceIds = user.deviceIds.slice(0, user.maxDevices);
            user.deviceId = user.deviceIds[0] || '';
          }
        }
        if (body.totalGb !== undefined) {
          const gb = Number(body.totalGb);
          user.totalGb = Number.isFinite(gb) && gb > 0 ? Math.round(gb * 100) / 100 : 0;
        }
        if (body.durationDays !== undefined) {
          const days = Number(body.durationDays);
          if (Number.isFinite(days) && days > 0) {
            user.durationDays = Math.floor(days);
            user.expiresAt = Date.now() + user.durationDays * MS_PER_DAY;
          } else {
            user.durationDays = 0;
            user.expiresAt = 0;
          }
        }
        if (body.resetUsage === true) {
          user.usedBytes = 0;
        }
        if (body.unbindDevice === true) {
          user.deviceIds = [];
          user.deviceId = '';
        }

        await saveStore(env, store);
        return jsonResp({ ok: true, user: publicUserView(user) });
      }

      // Full delete user (kicks all bound devices)
      if (method === 'DELETE' && pathname.startsWith('/api/admin/users/')) {
        const id = decodeURIComponent(pathname.slice('/api/admin/users/'.length));
        const store = await loadStore(env);
        const before = store.users.length;
        store.users = store.users.filter((u) => u.id !== id);
        if (store.users.length !== before) await saveStore(env, store);
        return jsonResp({ ok: true, deletedId: id, remaining: store.users.length });
      }

      // Update country status and/or fluctuating ping range (pingMin .. pingMax)
      if (method === 'PUT' && pathname === '/api/admin/countries') {
        const body = await readJson(request);
        const section = body.section === 'hosts' ? 'hosts' : 'wireguard';
        const code = String(body.code || '').toUpperCase();
        const store = await loadStore(env);
        const target = store.countries[section].find((c) => c.code === code);
        if (!target) return jsonResp({ ok: false, error: 'کشور یافت نشد' }, 404);

        if (body.status !== undefined) {
          const st = String(body.status || '').toLowerCase();
          if (!VALID_STATUSES.includes(st)) return jsonResp({ ok: false, error: 'وضعیت نامعتبر' }, 400);
          target.status = st;
        }
        if (body.pingMin !== undefined || body.pingMax !== undefined) {
          const nextMin = body.pingMin !== undefined ? body.pingMin : target.pingMin;
          const nextMax = body.pingMax !== undefined ? body.pingMax : target.pingMax;
          const clamped = clampPingRange(nextMin, nextMax, target.pingMin, target.pingMax);
          target.pingMin = clamped.pingMin;
          target.pingMax = clamped.pingMax;
        }
        await saveStore(env, store);
        return jsonResp({ ok: true, countries: store.countries });
      }

      // Update Forced Update config
      if (method === 'PUT' && pathname === '/api/admin/update') {
        const body = await readJson(request);
        const store = await loadStore(env);
        store.update = {
          forceUpdate: Boolean(body.forceUpdate),
          minVersionCode: Number.isFinite(Number(body.minVersionCode)) && Number(body.minVersionCode) >= 1
            ? Math.floor(Number(body.minVersionCode)) : store.update.minVersionCode,
          latestVersionName: typeof body.latestVersionName === 'string' && body.latestVersionName.trim()
            ? body.latestVersionName.trim().slice(0, 30) : store.update.latestVersionName,
          telegramUrl: typeof body.telegramUrl === 'string' && body.telegramUrl.trim()
            ? body.telegramUrl.trim().slice(0, 300) : DEFAULT_UPDATE.telegramUrl,
          message: typeof body.message === 'string' && body.message.trim()
            ? body.message.trim().slice(0, 500) : DEFAULT_UPDATE.message,
        };
        await saveStore(env, store);
        return jsonResp({ ok: true, update: store.update });
      }

      return jsonResp({ ok: false, error: 'مسیر یافت نشد' }, 404);
    }

    // 7. Web Admin Panel UI (/ or /admin)
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/admin' || pathname === '/admin/')) {
      return htmlResp(ADMIN_HTML);
    }

    return jsonResp({ ok: false, error: 'Not Found' }, 404);
  },
};

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>پنل مدیریت AT CONNECT v2.9.3</title>
<style>
  :root {
    --bg: #070B0E; --card: #10151A; --card2: #0B1116; --border: #202B35;
    --teal: #2CEADC; --teal2: #10B8BC; --text: #FFFFFF; --muted: #8C9BA8;
    --green: #34D399; --amber: #FBBF24; --orange: #FB923C; --red: #F87171;
  }
  * { box-sizing: border-box; font-family: Tahoma, "Vazirmatn", system-ui, sans-serif; }
  body {
    margin: 0; min-height: 100vh; color: var(--text);
    background:
      radial-gradient(circle at 80% 0%, rgba(44,234,220,.14), transparent 36%),
      radial-gradient(circle at 10% 90%, rgba(16,184,188,.10), transparent 40%),
      var(--bg);
  }
  .wrap { max-width: 980px; margin: 0 auto; padding: 20px 14px 64px; }
  .card {
    background: rgba(16,21,26,.94); border: 1px solid var(--border);
    border-radius: 20px; padding: 18px; box-shadow: 0 18px 46px rgba(0,0,0,.45);
  }
  .header {
    display: flex; align-items: center; justify-content: space-between;
    gap: 12px; margin-bottom: 16px; flex-wrap: wrap;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .logo {
    width: 48px; height: 48px; border-radius: 15px; display: grid; place-items: center;
    background: linear-gradient(145deg,#0D2227,#081519); border: 1px solid #224952;
    color: var(--teal); font-weight: 900; font-size: 16px; letter-spacing: .5px;
  }
  h1 { margin: 0; font-size: 19px; }
  .sub { color: var(--teal); font-size: 12px; margin-top: 2px; }
  .tabs {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px;
    background: #0D1217; border: 1px solid var(--border); border-radius: 16px; padding: 5px;
    margin-bottom: 16px;
  }
  .tab {
    border: none; background: transparent; color: var(--muted); padding: 11px 6px;
    border-radius: 12px; font-weight: 700; font-size: 12.5px; cursor: pointer; transition: .18s;
  }
  .tab.active {
    background: linear-gradient(90deg, rgba(16,184,188,.28), rgba(44,234,220,.22));
    color: var(--teal); border: 1px solid rgba(44,234,220,.45);
  }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  input[type=text], input[type=password], input[type=number], textarea, select {
    width: 100%; background: var(--card2); border: 1px solid #23323E; color: #fff;
    border-radius: 12px; padding: 11px 13px; font-size: 13.5px; outline: none;
  }
  input:focus, textarea:focus, select:focus { border-color: var(--teal); }
  .btn {
    border: none; border-radius: 12px; padding: 11px 16px; font-weight: 800; font-size: 13px;
    cursor: pointer; transition: .15s; white-space: nowrap;
  }
  .btn-primary { background: linear-gradient(90deg, var(--teal2), var(--teal)); color: #041518; }
  .btn-danger { background: #2B1418; color: var(--red); border: 1px solid #6F242C; }
  .btn-warn { background: #261C0D; color: var(--amber); border: 1px solid #6E4A16; }
  .btn-ghost { background: #141C23; color: #D1DCE5; border: 1px solid #253340; }
  .btn-sm { padding: 7px 11px; font-size: 11.8px; border-radius: 10px; }
  .cap-group { display: flex; gap: 6px; }
  .cap-btn {
    border: 1px solid #253340; background: #10171D; color: var(--muted);
    border-radius: 11px; padding: 10px 12px; font-size: 12.2px; font-weight: 800; cursor: pointer;
    white-space: nowrap;
  }
  .cap-btn.active {
    background: rgba(44,234,220,.16); color: var(--teal); border-color: var(--teal);
  }
  .pill {
    display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 999px;
    font-size: 11.2px; font-weight: 700; background: #112428; color: var(--teal); border: 1px solid #1E575B;
  }
  .pill.cap { background: #141E2B; color: #7DD3FC; border-color: #264B6B; }
  .pill.warn { background: #291810; color: var(--orange); border-color: #70391D; }
  .pill.bad { background: #2B1418; color: var(--red); border-color: #7F1D1D; }
  .pill.ok { background: #102820; color: var(--green); border-color: #1D5E45; }
  .pill.lock { background: #261C0D; color: var(--amber); border-color: #6E4A16; }
  .notice {
    background: rgba(44,234,220,.08); border: 1px solid rgba(44,234,220,.28); color: #B9F6F0;
    border-radius: 14px; padding: 11px 14px; font-size: 12.2px; margin-bottom: 14px; line-height: 1.75;
  }
  .kv-warn {
    background: #2A1610; border: 1px solid #854D0E; color: #FDE68A;
    border-radius: 14px; padding: 11px 14px; font-size: 12.5px; margin-bottom: 14px;
  }
  .user-item {
    background: #0C1217; border: 1px solid #1E2A34; border-radius: 16px; padding: 14px;
    margin-bottom: 12px;
  }
  .user-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap; }
  .user-name { font-size: 15.5px; font-weight: 800; }
  .user-meta { color: var(--muted); font-size: 11.5px; margin-top: 3px; }
  .bar-wrap { height: 7px; border-radius: 99px; background: #1A242D; overflow: hidden; margin-top: 8px; }
  .bar-fill { height: 100%; background: linear-gradient(90deg, var(--teal2), var(--teal)); }
  .edit-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 10px; margin-top: 12px; padding-top: 12px; border-top: 1px solid #1C2730;
  }
  .field label { display: block; color: var(--muted); font-size: 11.5px; margin-bottom: 5px; }
  .countries-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(295px, 1fr)); gap: 10px; }
  .c-card {
    background: #0C1217; border: 1px solid #1F2B35; border-radius: 15px; padding: 12px;
  }
  .c-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .c-name { font-weight: 800; font-size: 14px; }
  .c-ping-badge { font-size: 11.5px; font-weight: 800; color: var(--teal); background: #102327; border: 1px solid #1E5458; padding: 3px 9px; border-radius: 999px; }
  .st-btns { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; margin-bottom: 9px; }
  .st-btn {
    border: 1px solid #24303B; background: #131B22; color: var(--muted); border-radius: 9px;
    padding: 7px 3px; font-size: 11px; font-weight: 700; cursor: pointer;
  }
  .st-btn.sel-online { background: rgba(52,211,153,.18); border-color: var(--green); color: var(--green); }
  .st-btn.sel-busy { background: rgba(251,146,60,.18); border-color: var(--orange); color: var(--orange); }
  .st-btn.sel-maintenance { background: rgba(251,191,36,.18); border-color: var(--amber); color: var(--amber); }
  .st-btn.sel-offline { background: rgba(248,113,113,.18); border-color: var(--red); color: var(--red); }
  .ping-row {
    display: flex; align-items: center; gap: 6px; padding-top: 8px; border-top: 1px solid #1A252E;
  }
  .ping-row span { font-size: 11px; color: var(--muted); white-space: nowrap; }
  .ping-in { width: 68px !important; padding: 6px 8px !important; font-size: 12px !important; text-align: center; }
  .toast {
    position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%);
    background: #0E2327; border: 1px solid var(--teal); color: #fff;
    padding: 10px 18px; border-radius: 14px; font-size: 13px; font-weight: 700;
    display: none; z-index: 999; box-shadow: 0 10px 28px rgba(0,0,0,.5);
  }
  .login-box { max-width: 420px; margin: 72px auto; text-align: center; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="wrap">
  <div id="loginBox" class="card login-box">
    <div class="logo" style="margin:0 auto 12px;width:62px;height:62px;font-size:21px;">AT</div>
    <h1 style="margin-bottom:6px;">پنل مدیریت AT CONNECT</h1>
    <div class="sub" style="margin-bottom:18px;">نسخه 2.9.3 • یوزرنیم تک/دو/سه کاربره + پینگ متغیر کشورها</div>
    <input id="passIn" type="password" placeholder="رمز مدیریت (پیش‌فرض: ATAdmin2026)" style="margin-bottom:12px;" />
    <button class="btn btn-primary" style="width:100%;" onclick="doLogin()">ورود به پنل مدیریت</button>
    <div id="loginErr" style="color:var(--red);font-size:12.5px;margin-top:10px;"></div>
  </div>

  <div id="appBox" class="hidden">
    <div class="header">
      <div class="brand">
        <div class="logo">AT</div>
        <div>
          <h1>پنل مدیریت AT CONNECT</h1>
          <div class="sub">نسخه 2.9.3 • یوزرنیم ۱/۲/۳ کاربره + پینگ متغیر ۱۴ کشور</div>
        </div>
      </div>
      <div class="row">
        <button class="btn btn-ghost btn-sm" onclick="loadDashboard()">🔄 بروزرسانی</button>
        <button class="btn btn-danger btn-sm" onclick="logout()">خروج</button>
      </div>
    </div>

    <div id="kvWarn" class="kv-warn hidden">
      ⚠️ هشدار: دیتابیس <b>AT_VPN_KV</b> هنوز به این Worker متصل نشده است. در داشبورد Cloudflare بخش <b>Settings → Bindings</b> دیتابیس KV را با نام دقیق <b>AT_VPN_KV</b> اضافه کنید.
    </div>

    <div class="tabs">
      <button class="tab active" id="tab-users" onclick="setTab('users')">👥 یوزرنیم‌ها</button>
      <button class="tab" id="tab-wg" onclick="setTab('wg')">⚡ وایرگارد (۱۴ کشور)</button>
      <button class="tab" id="tab-hosts" onclick="setTab('hosts')">🛡 هاست (۱۴ کشور)</button>
      <button class="tab" id="tab-update" onclick="setTab('update')">⬆️ آپدیت اجباری</button>
    </div>

    <div id="view-users" class="card">
      <div class="notice">
        🔐 <b>ورود انحصاری با ظرفیت دلخواه:</b> افراد عادی نمی‌توانند با نام دلخواه وارد شوند. برای هر یوزرنیم مشخص کنید <b>تک کاربره (۱ نفر)</b>، <b>دو کاربره (۲ نفر)</b> یا <b>سه کاربره (۳ نفر)</b> باشد.
      </div>
      <div class="row" style="margin-bottom:14px;">
        <input id="newUserName" type="text" placeholder="ساخت نام کاربری اختصاصی (مثلاً ali2026)..." style="flex:1;min-width:190px;" />
        <div class="cap-group">
          <button type="button" class="cap-btn active" id="capBtn1" onclick="setNewCap(1)">👤 تک (۱)</button>
          <button type="button" class="cap-btn" id="capBtn2" onclick="setNewCap(2)">👥 دو (۲)</button>
          <button type="button" class="cap-btn" id="capBtn3" onclick="setNewCap(3)">👨‍👩‍👦 سه (۳)</button>
        </div>
        <button class="btn btn-primary" onclick="addUser()">+ ساخت یوزرنیم</button>
      </div>
      <div id="usersList"></div>
    </div>

    <div id="view-wg" class="card hidden">
      <div style="color:var(--muted);font-size:12.5px;margin-bottom:12px;">
        وضعیت و بازه <b>پینگ متغیر (حداقل تا حداکثر ms)</b> هر یک از ۱۴ کشور بخش <b>وایرگارد</b> را تعیین کنید:
      </div>
      <div id="wgCountries" class="countries-grid"></div>
    </div>

    <div id="view-hosts" class="card hidden">
      <div style="color:var(--muted);font-size:12.5px;margin-bottom:12px;">
        وضعیت و بازه <b>پینگ متغیر (حداقل تا حداکثر ms)</b> هر یک از ۱۴ کشور بخش <b>هاست</b> را تعیین کنید:
      </div>
      <div id="hostsCountries" class="countries-grid"></div>
    </div>

    <div id="view-update" class="card hidden">
      <div class="row" style="justify-content:space-between;background:#0B1116;border:1px solid #20303B;padding:12px 14px;border-radius:14px;margin-bottom:14px;">
        <div>
          <div style="font-weight:800;font-size:14.5px;">فعال‌سازی آپدیت اجباری (Forced Update)</div>
          <div style="color:var(--muted);font-size:11.8px;margin-top:3px;">کاربران نسخه‌های قدیمی‌تر به کانال تلگرام هدایت می‌شوند.</div>
        </div>
        <input id="updForce" type="checkbox" style="width:22px;height:22px;accent-color:var(--teal);cursor:pointer;" />
      </div>
      <div class="edit-grid" style="border-top:none;padding-top:0;margin-top:0;">
        <div class="field"><label>حداقل کد نسخه مجاز (versionCode)</label><input id="updMinCode" type="number" min="1" /></div>
        <div class="field"><label>نام آخرین نسخه (مثلاً 2.9.3)</label><input id="updLatestName" type="text" /></div>
      </div>
      <div class="field" style="margin-top:10px;"><label>لینک کانال تلگرام دانلود نسخه جدید</label><input id="updTgUrl" type="text" /></div>
      <div class="field" style="margin-top:10px;"><label>متن پیام نمایش به کاربر</label><textarea id="updMsg" rows="3"></textarea></div>
      <button class="btn btn-primary" style="width:100%;margin-top:14px;" onclick="saveUpdate()">💾 ذخیره تنظیمات آپدیت اجباری</button>
    </div>
  </div>
</div>
<div id="toast" class="toast"></div>

<script>
const STORAGE_KEY = 'at_connect_cf_pass';
let adminPass = sessionStorage.getItem(STORAGE_KEY) || '';
let state = { users: [], countries: { wireguard: [], hosts: [] }, update: {} };
let newUserCap = 1;

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(window._tt); window._tt = setTimeout(() => t.style.display = 'none', 2600);
}
function setNewCap(n) {
  newUserCap = n;
  [1, 2, 3].forEach((k) => {
    document.getElementById('capBtn' + k).classList.toggle('active', k === n);
  });
}
function capLabel(n) {
  if (n === 2) return '👥 دو کاربره';
  if (n === 3) return '👨‍👩‍👦 سه کاربره';
  return '👤 تک کاربره';
}
async function api(path, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (adminPass) headers['X-Admin-Password'] = adminPass;
  const res = await fetch(path, Object.assign({}, opts, { headers }));
  return await res.json();
}
async function doLogin() {
  const p = document.getElementById('passIn').value.trim();
  const r = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: p }) });
  if (r.ok) {
    adminPass = p; sessionStorage.setItem(STORAGE_KEY, p);
    document.getElementById('loginErr').textContent = '';
    document.getElementById('loginBox').classList.add('hidden');
    document.getElementById('appBox').classList.remove('hidden');
    await loadDashboard();
  } else {
    document.getElementById('loginErr').textContent = r.error || 'رمز اشتباه است';
  }
}
function logout() {
  adminPass = ''; sessionStorage.removeItem(STORAGE_KEY);
  document.getElementById('appBox').classList.add('hidden');
  document.getElementById('loginBox').classList.remove('hidden');
}
function setTab(t) {
  ['users','wg','hosts','update'].forEach(k => {
    document.getElementById('tab-' + k).classList.toggle('active', k === t);
    document.getElementById('view-' + k).classList.toggle('hidden', k !== t);
  });
}
function fmtBytes(b) {
  if (!b || b <= 0) return '0 MB';
  const gb = 1024*1024*1024;
  if (b >= gb) return (b / gb).toFixed(2) + ' GB';
  return (b / (1024*1024)).toFixed(0) + ' MB';
}
function fmtRem(exp) {
  if (!exp || exp <= 0) return 'نامحدود';
  const rem = exp - Date.now();
  if (rem <= 0) return 'منقضی شده';
  const d = Math.floor(rem / 86400000), h = Math.floor((rem % 86400000) / 3600000);
  return d > 0 ? (d + ' روز و ' + h + ' ساعت') : (Math.max(1, h) + ' ساعت');
}
function modeLabel(m) {
  if (m === 'wireguard') return '⚡ فقط وایرگارد';
  if (m === 'hosts') return '🛡 فقط هاست';
  return '⚡🛡 هر دو (وایرگارد + هاست)';
}
function esc(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
async function loadDashboard() {
  const r = await api('/api/admin/dashboard');
  if (!r.ok) { logout(); return; }
  state = r;
  document.getElementById('kvWarn').classList.toggle('hidden', Boolean(r.kvBound));
  renderUsers();
  renderCountries('wireguard', 'wgCountries');
  renderCountries('hosts', 'hostsCountries');
  renderUpdate();
}
function renderUsers() {
  const el = document.getElementById('usersList');
  if (!state.users.length) {
    el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:26px;">هنوز یوزرنیمی نساخته‌اید — از کادر بالا یک یوزرنیم تک، دو یا سه کاربره بسازید.</div>';
    return;
  }
  el.innerHTML = state.users.map(u => {
    const totalB = u.totalGb > 0 ? u.totalGb * 1024 * 1024 * 1024 : 0;
    const pct = totalB > 0 ? Math.min(100, Math.round((u.usedBytes / totalB) * 100)) : 0;
    const remDays = u.expiresAt > Date.now() ? Math.max(1, Math.ceil((u.expiresAt - Date.now()) / 86400000)) : (u.durationDays || 0);
    const maxD = u.maxDevices || 1;
    const actD = u.activeDevices || 0;
    let devPill = '';
    if (actD === 0) devPill = '<span class="pill ok">🟢 آزاد (0 از ' + maxD + ')</span>';
    else if (actD < maxD) devPill = '<span class="pill lock">🟡 ' + actD + ' از ' + maxD + ' دستگاه فعال</span>';
    else devPill = '<span class="pill warn">🔒 تکمیل (' + actD + ' از ' + maxD + ')</span>';

    return \`<div class="user-item">
      <div class="user-top">
        <div>
          <div class="user-name">👤 \${esc(u.name)}</div>
          <div class="user-meta">شناسه: \${esc(u.id)} • آخرین فعالیت: \${u.lastSeenAt ? new Date(u.lastSeenAt).toLocaleString('fa-IR') : 'هنوز وارد نشده'}</div>
          <div class="row" style="margin-top:8px;gap:6px;">
            <span class="pill cap">\${capLabel(maxD)}</span>
            \${devPill}
            <span class="pill">\${modeLabel(u.accessMode)}</span>
            <span class="pill \${u.quotaExpired ? 'bad' : ''}">حجم: \${u.totalGb > 0 ? fmtBytes(u.usedBytes) + ' / ' + u.totalGb + ' GB' : 'نامحدود (' + fmtBytes(u.usedBytes) + ')'}</span>
            <span class="pill \${u.timeExpired ? 'bad' : ''}">زمان: \${fmtRem(u.expiresAt)}</span>
          </div>
        </div>
        <div class="row">
          \${actD > 0 ? \`<button class="btn btn-warn btn-sm" onclick="unbindUser('\${u.id}','\${esc(u.name)}')">🔓 آزادسازی دستگاه‌ها</button>\` : ''}
          <button class="btn btn-danger btn-sm" onclick="delUser('\${u.id}','\${esc(u.name)}')">حذف کامل</button>
        </div>
      </div>
      \${totalB > 0 ? \`<div class="bar-wrap"><div class="bar-fill" style="width:\${pct}%;"></div></div>\` : ''}
      <div class="edit-grid">
        <div class="field">
          <label>نوع کاربر (ظرفیت دستگاه)</label>
          <select id="cap-\${u.id}">
            <option value="1" \${maxD===1?'selected':''}>👤 تک کاربره (۱ دستگاه)</option>
            <option value="2" \${maxD===2?'selected':''}>👥 دو کاربره (۲ دستگاه)</option>
            <option value="3" \${maxD===3?'selected':''}>👨‍👩‍👦 سه کاربره (۳ دستگاه)</option>
          </select>
        </div>
        <div class="field">
          <label>سرویس مجاز</label>
          <select id="mode-\${u.id}">
            <option value="both" \${u.accessMode==='both'?'selected':''}>هر دو (وایرگارد + هاست)</option>
            <option value="wireguard" \${u.accessMode==='wireguard'?'selected':''}>فقط وایرگارد</option>
            <option value="hosts" \${u.accessMode==='hosts'?'selected':''}>فقط هاست</option>
          </select>
        </div>
        <div class="field">
          <label>حجم کل (GB - صفر=نامحدود)</label>
          <input id="gb-\${u.id}" type="number" min="0" step="0.5" value="\${u.totalGb || 0}" />
        </div>
        <div class="field">
          <label>مدت اعتبار (روز - صفر=نامحدود)</label>
          <input id="days-\${u.id}" type="number" min="0" step="1" value="\${remDays}" />
        </div>
        <div class="field" style="display:flex;align-items:flex-end;gap:6px;">
          <button class="btn btn-primary btn-sm" style="flex:1;" onclick="saveUser('\${u.id}',false)">💾 ذخیره</button>
          <button class="btn btn-ghost btn-sm" onclick="saveUser('\${u.id}',true)">♻️ صفر کردن</button>
        </div>
      </div>
    </div>\`;
  }).join('');
}
async function addUser() {
  const inp = document.getElementById('newUserName');
  const name = inp.value.trim();
  if (!name) return;
  const r = await api('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify({ name, maxDevices: newUserCap })
  });
  if (r.ok) { inp.value = ''; toast('یوزرنیم ' + capLabel(newUserCap) + ' ساخته شد'); await loadDashboard(); }
  else toast(r.error || 'خطا در ساخت یوزرنیم');
}
async function saveUser(id, resetUsage) {
  const maxDevices = Number(document.getElementById('cap-' + id).value) || 1;
  const accessMode = document.getElementById('mode-' + id).value;
  const totalGb = Number(document.getElementById('gb-' + id).value) || 0;
  const durationDays = Number(document.getElementById('days-' + id).value) || 0;
  const r = await api('/api/admin/users/' + encodeURIComponent(id), {
    method: 'PUT',
    body: JSON.stringify({ maxDevices, accessMode, totalGb, durationDays, resetUsage })
  });
  if (r.ok) { toast(resetUsage ? 'حجم مصرفی صفر و ذخیره شد' : 'تنظیمات کاربر ذخیره شد'); await loadDashboard(); }
  else toast(r.error || 'خطا');
}
async function unbindUser(id, name) {
  if (!confirm('تمام دستگاه‌های متصل به یوزرنیم «' + name + '» خارج و قفل دستگاه‌ها آزاد شود؟')) return;
  const r = await api('/api/admin/users/' + encodeURIComponent(id), {
    method: 'PUT', body: JSON.stringify({ unbindDevice: true })
  });
  if (r.ok) { toast('قفل دستگاه‌ها آزاد شد'); await loadDashboard(); }
  else toast(r.error || 'خطا');
}
async function delUser(id, name) {
  if (!confirm('یوزرنیم «' + name + '» به‌طور کامل حذف شود؟')) return;
  const r = await api('/api/admin/users/' + encodeURIComponent(id), { method: 'DELETE' });
  if (r.ok) { toast('یوزرنیم حذف شد'); await loadDashboard(); }
}
function renderCountries(section, targetId) {
  const list = state.countries[section] || [];
  const sts = [
    ['online', '🟢 فعال'], ['busy', '🟠 شلوغ'], ['maintenance', '🟡 تعمیر'], ['offline', '🔴 غیرفعال']
  ];
  document.getElementById(targetId).innerHTML = list.map(c => \`
    <div class="c-card">
      <div class="c-top">
        <div class="c-name">\${c.flag} \${esc(c.nameFa)} <span style="color:var(--muted);font-size:11.5px;">(\${c.code})</span></div>
        <div class="c-ping-badge">\${c.pingMin}–\${c.pingMax} ms</div>
      </div>
      <div class="st-btns">
        \${sts.map(([k, lbl]) => \`<button class="st-btn \${c.status===k ? ('sel-'+k) : ''}" onclick="setCountryStatus('\${section}','\${c.code}','\${k}')">\${lbl}</button>\`).join('')}
      </div>
      <div class="ping-row">
        <span>پینگ متغیر:</span>
        <input class="ping-in" id="pmin-\${section}-\${c.code}" type="number" min="1" max="999" value="\${c.pingMin}" />
        <span>تا</span>
        <input class="ping-in" id="pmax-\${section}-\${c.code}" type="number" min="1" max="999" value="\${c.pingMax}" />
        <span>ms</span>
        <button class="btn btn-primary btn-sm" style="margin-right:auto;" onclick="setCountryPing('\${section}','\${c.code}')">ثبت پینگ</button>
      </div>
    </div>\`).join('');
}
async function setCountryStatus(section, code, status) {
  const r = await api('/api/admin/countries', {
    method: 'PUT', body: JSON.stringify({ section, code, status })
  });
  if (r.ok) { state.countries = r.countries; renderCountries('wireguard','wgCountries'); renderCountries('hosts','hostsCountries'); toast('وضعیت کشور ذخیره شد'); }
}
async function setCountryPing(section, code) {
  const pingMin = Number(document.getElementById('pmin-' + section + '-' + code).value) || 60;
  const pingMax = Number(document.getElementById('pmax-' + section + '-' + code).value) || 80;
  const r = await api('/api/admin/countries', {
    method: 'PUT', body: JSON.stringify({ section, code, pingMin, pingMax })
  });
  if (r.ok) { state.countries = r.countries; renderCountries('wireguard','wgCountries'); renderCountries('hosts','hostsCountries'); toast('بازه پینگ کشور ذخیره شد'); }
}
function renderUpdate() {
  const u = state.update || {};
  document.getElementById('updForce').checked = Boolean(u.forceUpdate);
  document.getElementById('updMinCode').value = u.minVersionCode || 14;
  document.getElementById('updLatestName').value = u.latestVersionName || '2.9.3';
  document.getElementById('updTgUrl').value = u.telegramUrl || 'https://t.me/AT_server';
  document.getElementById('updMsg').value = u.message || '';
}
async function saveUpdate() {
  const body = {
    forceUpdate: document.getElementById('updForce').checked,
    minVersionCode: Number(document.getElementById('updMinCode').value) || 14,
    latestVersionName: document.getElementById('updLatestName').value.trim(),
    telegramUrl: document.getElementById('updTgUrl').value.trim(),
    message: document.getElementById('updMsg').value.trim(),
  };
  const r = await api('/api/admin/update', { method: 'PUT', body: JSON.stringify(body) });
  if (r.ok) toast('تنظیمات آپدیت اجباری ذخیره شد');
}
if (adminPass) {
  document.getElementById('loginBox').classList.add('hidden');
  document.getElementById('appBox').classList.remove('hidden');
  loadDashboard();
}
</script>
</body>
</html>`;
