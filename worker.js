/**
 * AT CONNECT Free Cloud Admin Panel & API (v2.9.0)
 * 100% FREE on Cloudflare Workers + Cloudflare KV + GitHub (ZERO VPS!)
 *
 * Features:
 * 1. View registered user names, set allowed service (WireGuard / Hosts / Both),
 *    set per-user Volume (GB) & Time (Days) quotas, reset usage, and completely delete/kick users
 * 2. Live country status selector (online / busy / maintenance / offline) for WireGuard & Hosts
 * 3. Forced Update control redirecting users to Telegram Channel (@AT_server) to download & install new APK
 * 4. Built-in Luxury Obsidian-Turquoise RTL Web Admin UI at /admin
 */

const STORE_KEY = 'at_vpn_store_v28';
const VALID_STATUSES = ['online', 'busy', 'maintenance', 'offline'];
const VALID_MODES = ['both', 'wireguard', 'hosts'];
const BYTES_PER_GB = 1024 * 1024 * 1024;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const DEFAULT_COUNTRIES = [
  { code: 'DE', flag: '🇩🇪', nameFa: 'آلمان', status: 'online' },
  { code: 'NL', flag: '🇳🇱', nameFa: 'هلند', status: 'online' },
  { code: 'TR', flag: '🇹🇷', nameFa: 'ترکیه', status: 'online' },
  { code: 'AE', flag: '🇦🇪', nameFa: 'امارات', status: 'online' },
  { code: 'BH', flag: '🇧🇭', nameFa: 'بحرین', status: 'online' },
  { code: 'QA', flag: '🇶🇦', nameFa: 'قطر', status: 'online' },
  { code: 'FR', flag: '🇫🇷', nameFa: 'فرانسه', status: 'online' },
  { code: 'GB', flag: '🇬🇧', nameFa: 'انگلیس', status: 'online' },
  { code: 'US', flag: '🇺🇸', nameFa: 'آمریکا', status: 'online' },
  { code: 'FI', flag: '🇫🇮', nameFa: 'فنلاند', status: 'online' },
  { code: 'SE', flag: '🇸🇪', nameFa: 'سوئد', status: 'online' },
  { code: 'SG', flag: '🇸🇬', nameFa: 'سنگاپور', status: 'online' },
  { code: 'IR', flag: '🇮🇷', nameFa: 'ایران', status: 'online' },
];

const DEFAULT_UPDATE = {
  forceUpdate: false,
  minVersionCode: 11,
  latestVersionName: '2.9.0',
  telegramUrl: 'https://t.me/AT_server',
  message: 'نسخه جدید AT CONNECT منتشر شد. برای ادامه استفاده، لطفاً فایل جدید را از کانال تلگرام دریافت و نصب کنید.',
};

// In-memory fallback ONLY if user deploys before binding AT_VPN_KV
let memoryFallbackStore = null;

function createDefaultStore() {
  return {
    users: [],
    countries: {
      wireguard: DEFAULT_COUNTRIES.map((c) => ({ ...c })),
      hosts: DEFAULT_COUNTRIES.map((c) => ({ ...c })),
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
  return {
    id: String(u.id || ''),
    name: String(u.name || '').trim().slice(0, 64),
    deviceId: String(u.deviceId || '').trim().slice(0, 80),
    accessMode: mode,
    totalGb,
    usedBytes,
    durationDays,
    expiresAt,
    createdAt: Number(u.createdAt) || Date.now(),
    lastSeenAt: Number(u.lastSeenAt) || Date.now(),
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
  const wg = raw.countries && Array.isArray(raw.countries.wireguard) && raw.countries.wireguard.length > 0
    ? raw.countries.wireguard : base.countries.wireguard;
  const hosts = raw.countries && Array.isArray(raw.countries.hosts) && raw.countries.hosts.length > 0
    ? raw.countries.hosts : base.countries.hosts;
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
      // Migrate smoothly from v2.7 key if present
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

async function readJsonBody(request) {
  try {
    const txt = await request.text();
    if (!txt || !txt.trim()) return {};
    return JSON.parse(txt);
  } catch (_) {
    return {};
  }
}

function isAdminAuthed(request, env) {
  const pass = request.headers.get('X-Admin-Password') || '';
  return pass === getAdminPassword(env);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method;
    const kvBound = Boolean(env && env.AT_VPN_KV);

    // Web Admin Panel UI
    if (method === 'GET' && (pathname === '/' || pathname === '/admin' || pathname === '/admin/')) {
      return htmlResp(renderAdminHtml(kvBound));
    }

    // Health Check
    if (method === 'GET' && pathname === '/api/health') {
      return jsonResp({
        ok: true,
        service: 'AT CONNECT Cloudflare Panel',
        version: '2.9.0',
        kvBound,
      });
    }

    // Public Countries & Forced Update Config
    if (method === 'GET' && (pathname === '/api/public/countries' || pathname === '/api/public/config')) {
      const store = await loadStore(env);
      return jsonResp({
        ok: true,
        countries: store.countries,
        update: store.update,
      });
    }

    // User Register
    if (method === 'POST' && pathname === '/api/user/register') {
      const body = await readJsonBody(request);
      const name = String(body.name || '').trim().slice(0, 64);
      const deviceId = String(body.deviceId || '').trim().slice(0, 80);
      if (!name) return jsonResp({ ok: false, error: 'لطفاً نام خود را وارد کنید' }, 400);

      const store = await loadStore(env);
      const now = Date.now();
      // Match existing device OR pre-created admin user with exact same name and empty deviceId
      let user = deviceId ? store.users.find((u) => u.deviceId && u.deviceId === deviceId) : null;
      if (!user) {
        user = store.users.find((u) => !u.deviceId && u.name.toLowerCase() === name.toLowerCase());
        if (user && deviceId) user.deviceId = deviceId;
      }
      if (user) {
        user.name = name;
        user.lastSeenAt = now;
      } else {
        user = normalizeUser({
          id: makeUserId(),
          name,
          deviceId,
          accessMode: 'both',
          totalGb: 0,
          usedBytes: 0,
          durationDays: 0,
          expiresAt: 0,
          createdAt: now,
          lastSeenAt: now,
        });
        store.users.unshift(user);
      }
      await saveStore(env, store);
      return jsonResp({
        ok: true,
        user: publicUserView(user),
        countries: store.countries,
        update: store.update,
      });
    }

    // User Live Heartbeat + Kick Check + Quota/Access Sync + Usage Metering
    if (method === 'GET' && pathname === '/api/user/status') {
      const userId = (url.searchParams.get('userId') || '').trim();
      const addBytesRaw = Number(url.searchParams.get('addBytes') || '0');
      const addBytes = Number.isFinite(addBytesRaw) && addBytesRaw > 0
        ? Math.min(Math.floor(addBytesRaw), 5 * BYTES_PER_GB) : 0;

      const store = await loadStore(env);
      if (!userId) {
        return jsonResp({
          ok: true,
          exists: false,
          kicked: false,
          countries: store.countries,
          update: store.update,
        });
      }
      const user = store.users.find((u) => u.id === userId);
      if (!user) {
        return jsonResp({
          ok: true,
          exists: false,
          kicked: true,
          countries: store.countries,
          update: store.update,
        });
      }
      const now = Date.now();
      let dirty = false;
      if (addBytes > 0) {
        user.usedBytes = (user.usedBytes || 0) + addBytes;
        dirty = true;
      }
      if (!user.lastSeenAt || now - user.lastSeenAt > 180000) {
        user.lastSeenAt = now;
        dirty = true;
      }
      if (dirty) await saveStore(env, store);

      return jsonResp({
        ok: true,
        exists: true,
        kicked: false,
        user: publicUserView(user),
        countries: store.countries,
        update: store.update,
      });
    }

    // Admin Login Check
    if (method === 'POST' && pathname === '/api/admin/login') {
      const body = await readJsonBody(request);
      if (String(body.password || '') === getAdminPassword(env)) {
        return jsonResp({ ok: true, kvBound });
      }
      return jsonResp({ ok: false, error: 'رمز مدیر اشتباه است' }, 401);
    }

    // Protected Admin Endpoints
    if (pathname.startsWith('/api/admin/')) {
      if (!isAdminAuthed(request, env)) {
        return jsonResp({ ok: false, error: 'احراز هویت مدیر نامعتبر است' }, 401);
      }

      if (method === 'GET' && pathname === '/api/admin/dashboard') {
        const store = await loadStore(env);
        return jsonResp({
          ok: true,
          kvBound,
          users: store.users.map(publicUserView),
          countries: store.countries,
          update: store.update,
        });
      }

      if (method === 'POST' && pathname === '/api/admin/users') {
        const body = await readJsonBody(request);
        const name = String(body.name || '').trim().slice(0, 64);
        if (!name) return jsonResp({ ok: false, error: 'نام کاربر الزامی است' }, 400);
        const store = await loadStore(env);
        const now = Date.now();
        const accessMode = VALID_MODES.includes(String(body.accessMode || '').toLowerCase())
          ? String(body.accessMode).toLowerCase() : 'both';
        const totalGb = Number.isFinite(Number(body.totalGb)) && Number(body.totalGb) > 0
          ? Math.round(Number(body.totalGb) * 100) / 100 : 0;
        const durationDays = Number.isFinite(Number(body.durationDays)) && Number(body.durationDays) > 0
          ? Math.floor(Number(body.durationDays)) : 0;
        const expiresAt = durationDays > 0 ? (now + durationDays * MS_PER_DAY) : 0;

        const user = normalizeUser({
          id: makeUserId(),
          name,
          deviceId: '',
          accessMode,
          totalGb,
          usedBytes: 0,
          durationDays,
          expiresAt,
          createdAt: now,
          lastSeenAt: now,
        });
        store.users.unshift(user);
        await saveStore(env, store);
        return jsonResp({ ok: true, user: publicUserView(user) });
      }

      // Update per-user Access Mode (WireGuard / Hosts / Both), Volume (GB), Time (Days), Reset Usage
      if (method === 'PUT' && pathname.startsWith('/api/admin/users/')) {
        const id = decodeURIComponent(pathname.slice('/api/admin/users/'.length));
        const body = await readJsonBody(request);
        const store = await loadStore(env);
        const user = store.users.find((u) => u.id === id);
        if (!user) return jsonResp({ ok: false, error: 'کاربر یافت نشد' }, 404);

        if (typeof body.accessMode === 'string') {
          const m = body.accessMode.trim().toLowerCase();
          if (VALID_MODES.includes(m)) user.accessMode = m;
        }
        if (body.totalGb !== undefined && body.totalGb !== null) {
          const gb = Number(body.totalGb);
          if (Number.isFinite(gb) && gb >= 0) {
            user.totalGb = gb > 0 ? Math.round(gb * 100) / 100 : 0;
          }
        }
        if (body.durationDays !== undefined && body.durationDays !== null) {
          const days = Number(body.durationDays);
          if (Number.isFinite(days) && days >= 0) {
            user.durationDays = days > 0 ? Math.floor(days) : 0;
            user.expiresAt = user.durationDays > 0 ? (Date.now() + user.durationDays * MS_PER_DAY) : 0;
          }
        }
        if (body.resetUsage === true) {
          user.usedBytes = 0;
        }
        await saveStore(env, store);
        return jsonResp({ ok: true, user: publicUserView(user) });
      }

      if (method === 'DELETE' && pathname.startsWith('/api/admin/users/')) {
        const id = decodeURIComponent(pathname.slice('/api/admin/users/'.length));
        const store = await loadStore(env);
        const before = store.users.length;
        store.users = store.users.filter((u) => u.id !== id);
        await saveStore(env, store);
        return jsonResp({ ok: true, removed: store.users.length < before });
      }

      if (method === 'PUT' && pathname === '/api/admin/countries') {
        const body = await readJsonBody(request);
        const section = body.section === 'hosts' ? 'hosts' : (body.section === 'wireguard' ? 'wireguard' : null);
        const code = String(body.code || '').trim().toUpperCase();
        const status = String(body.status || '').trim().toLowerCase();
        if (!section || !code || !VALID_STATUSES.includes(status)) {
          return jsonResp({ ok: false, error: 'پارامتر نامعتبر است' }, 400);
        }
        const store = await loadStore(env);
        const item = store.countries[section].find((c) => c.code === code);
        if (!item) return jsonResp({ ok: false, error: 'کشور یافت نشد' }, 404);
        item.status = status;
        await saveStore(env, store);
        return jsonResp({ ok: true, countries: store.countries });
      }

      if (method === 'PUT' && pathname === '/api/admin/update') {
        const body = await readJsonBody(request);
        const store = await loadStore(env);
        const cur = store.update;
        store.update = {
          forceUpdate: typeof body.forceUpdate === 'boolean' ? body.forceUpdate : cur.forceUpdate,
          minVersionCode: Number.isFinite(Number(body.minVersionCode)) && Number(body.minVersionCode) >= 1
            ? Math.floor(Number(body.minVersionCode)) : cur.minVersionCode,
          latestVersionName: typeof body.latestVersionName === 'string' && body.latestVersionName.trim()
            ? body.latestVersionName.trim().slice(0, 30) : cur.latestVersionName,
          telegramUrl: typeof body.telegramUrl === 'string' && body.telegramUrl.trim()
            ? body.telegramUrl.trim().slice(0, 300) : cur.telegramUrl,
          message: typeof body.message === 'string' && body.message.trim()
            ? body.message.trim().slice(0, 500) : cur.message,
        };
        await saveStore(env, store);
        return jsonResp({ ok: true, update: store.update });
      }
    }

    return jsonResp({ ok: false, error: 'Not Found' }, 404);
  },
};

function renderAdminHtml(kvBound) {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>پنل مدیریت AT CONNECT</title>
<style>
  :root{--bg:#070B0E;--card:#10151A;--border:#212B34;--accent:#2CEADC;--accent2:#10B8BC;--text:#FFFFFF;--muted:#8C9BA8;--online:#34D399;--busy:#FB923C;--maint:#FBBF24;--offline:#F87171}
  *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif}
  body{margin:0;background:radial-gradient(circle at 50% -10%,rgba(44,234,220,.14),transparent 42%),linear-gradient(180deg,#080D11,#05080A);color:var(--text);min-height:100vh}
  .wrap{max-width:760px;margin:0 auto;padding:18px 14px 54px}
  .hdr{display:flex;align-items:center;justify-content:space-between;background:rgba(16,21,26,.92);border:1px solid var(--border);border-radius:18px;padding:13px 16px;margin-bottom:14px}
  .brand{display:flex;align-items:center;gap:10px}
  .logo{width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,rgba(44,234,220,.25),rgba(16,184,188,.12));border:1px solid #224952;display:grid;place-items:center;color:var(--accent);font-weight:900;font-size:15px}
  .h1{font-size:16px;font-weight:800}.sub{font-size:11px;color:var(--muted)}
  .warn-kv{background:#2A1C0A;border:1px solid #92400E;color:#FDE68A;border-radius:14px;padding:11px 14px;margin-bottom:14px;font-size:12px;line-height:1.7}
  .card{background:rgba(16,21,26,.93);border:1px solid var(--border);border-radius:20px;padding:16px;margin-bottom:14px}
  .tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;background:#0D1217;border:1px solid var(--border);border-radius:18px;padding:5px;margin-bottom:14px}
  .tab{border:none;border-radius:14px;padding:10px 4px;background:transparent;color:var(--muted);font-weight:700;font-size:12px;cursor:pointer}
  .tab.active{background:linear-gradient(90deg,var(--accent2),var(--accent));color:#041518}
  .in{width:100%;background:#0A1014;border:1px solid #23303B;border-radius:12px;padding:10px 12px;color:#fff;font-size:13px;outline:none}
  .in:focus{border-color:var(--accent)}
  textarea.in{min-height:84px;resize:vertical}
  .btn{border:none;border-radius:12px;padding:10px 14px;font-weight:800;font-size:12.5px;cursor:pointer}
  .btn-p{background:linear-gradient(90deg,var(--accent2),var(--accent));color:#041518}
  .btn-d{background:#2A1519;color:#F87171;border:1px solid #5B2129;padding:7px 11px;font-size:11.5px}
  .btn-g{background:#141C23;color:#CBD5E1;border:1px solid #26333E;padding:7px 11px;font-size:11.5px}
  .user-card{background:#0C1116;border:1px solid #1E2933;border-radius:16px;padding:13px;margin-bottom:11px}
  .user-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
  .pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  .pill{font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px;background:#131C24;border:1px solid #243340;color:#CBD5E1}
  .pill.wg{background:rgba(44,234,220,.14);border-color:#1D7E80;color:#2CEADC}
  .pill.ho{background:rgba(52,211,153,.14);border-color:#1D6F52;color:#34D399}
  .pill.ex{background:rgba(248,113,113,.15);border-color:#7F1D1D;color:#FCA5A5}
  .u-edit{margin-top:12px;padding-top:12px;border-top:1px solid #1C2730}
  .mode-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:10px}
  .mode-btn{border-radius:11px;padding:9px 5px;border:1px solid #23303B;background:#11181F;color:#8C9BA8;font-size:11.5px;font-weight:700;cursor:pointer}
  .mode-btn.sel{background:rgba(44,234,220,.17);border-color:#2CEADC;color:#2CEADC}
  .two-col{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
  .chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px}
  .chip{border:1px solid #243340;background:#11181F;color:#94A3B8;border-radius:8px;padding:3px 8px;font-size:10.5px;cursor:pointer}
  .chip:hover{border-color:#2CEADC;color:#2CEADC}
  .add-row{display:flex;gap:8px;margin-bottom:12px}
  .c-block{padding:11px 2px;border-bottom:1px solid #1B242C}.c-block:last-child{border-bottom:none}
  .c-title{font-weight:800;font-size:14px;margin-bottom:8px}
  .st-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
  .st{border-radius:10px;padding:8px 4px;border:1px solid #232F39;background:#12191F;color:#7D8E9E;font-size:11.5px;font-weight:700;cursor:pointer}
  .st.on-online{background:rgba(52,211,153,.16);border-color:var(--online);color:var(--online)}
  .st.on-busy{background:rgba(251,146,60,.16);border-color:var(--busy);color:var(--busy)}
  .st.on-maintenance{background:rgba(251,191,36,.16);border-color:var(--maint);color:var(--maint)}
  .st.on-offline{background:rgba(248,113,113,.16);border-color:var(--offline);color:var(--offline)}
  .field{margin-bottom:12px}.lbl{display:block;font-size:11.5px;color:var(--muted);margin-bottom:5px;font-weight:700}
  .switch-row{display:flex;align-items:center;justify-content:space-between;background:#0C1217;border:1px solid #21313B;border-radius:14px;padding:12px 14px;margin-bottom:14px}
  .chk{width:20px;height:20px;accent-color:#2CEADC;cursor:pointer}
  .toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:#0F2A2D;border:1px solid var(--accent);color:var(--accent);padding:10px 18px;border-radius:14px;font-size:12.5px;font-weight:700;display:none;z-index:99}
  .hidden{display:none}
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr">
    <div class="brand">
      <div class="logo">AT</div>
      <div>
        <div class="h1">پنل مدیریت AT CONNECT</div>
        <div class="sub">کلادفلر رایگان • مدیریت سرویس، حجم، زمان و آپدیت • v2.9.0</div>
      </div>
    </div>
    <div style="display:flex;gap:6px">
      <button id="refBtn" class="btn btn-g hidden" onclick="loadDash()">↻ بروزرسانی</button>
      <button id="outBtn" class="btn btn-g hidden" onclick="logout()">خروج</button>
    </div>
  </div>

  ${kvBound ? '' : '<div class="warn-kv">⚠️ <b>توجه:</b> دیتابیس <code>AT_VPN_KV</code> هنوز متصل نشده است. در کلادفلر وارد <b>Settings → Bindings → Add → KV Namespace</b> شوید و نام متغیر را <code>AT_VPN_KV</code> بگذارید.</div>'}

  <div id="loginBox" class="card" style="max-width:420px;margin:34px auto">
    <div style="font-size:16px;font-weight:800;margin-bottom:6px">ورود مدیر</div>
    <div class="sub" style="margin-bottom:14px">رمز پیش‌فرض: <code>ATAdmin2026</code></div>
    <input id="passIn" class="in" type="password" placeholder="رمز مدیر را وارد کنید" style="margin-bottom:12px">
    <button class="btn btn-p" style="width:100%" onclick="doLogin()">ورود به پنل</button>
  </div>

  <div id="appBox" class="hidden">
    <div class="tabs">
      <button class="tab active" data-t="users" onclick="setTab('users')">👥 کاربران</button>
      <button class="tab" data-t="wireguard" onclick="setTab('wireguard')">⚡ وایرگارد</button>
      <button class="tab" data-t="hosts" onclick="setTab('hosts')">🛡 هاست</button>
      <button class="tab" data-t="update" onclick="setTab('update')">⬆️ آپدیت</button>
    </div>

    <div id="sec-users" class="card">
      <div class="add-row">
        <input id="newUserIn" class="in" placeholder="افزودن نام کاربر جدید...">
        <button class="btn btn-p" onclick="addUser()">+ افزودن</button>
      </div>
      <div id="usersList"></div>
    </div>

    <div id="sec-wireguard" class="card hidden"><div id="wgList"></div></div>
    <div id="sec-hosts" class="card hidden"><div id="hostsList"></div></div>

    <div id="sec-update" class="card hidden">
      <div class="switch-row">
        <div>
          <div style="font-weight:800;font-size:14px">فعال‌سازی آپدیت اجباری</div>
          <div class="sub">کاربران نسخه‌های قدیمی‌تر باید فایل جدید را از کانال تلگرام نصب کنند</div>
        </div>
        <input id="updForce" class="chk" type="checkbox">
      </div>
      <div class="field">
        <label class="lbl">حداقل کد نسخه مجاز (کد نسخه فعلی APK برابر 11 است؛ برای اجباری شدن نسخه بعدی 12 بگذارید):</label>
        <input id="updMinCode" class="in" type="number" min="1" value="11">
      </div>
      <div class="field">
        <label class="lbl">نام نسخه جدید (مثلاً 2.9.0):</label>
        <input id="updVerName" class="in" placeholder="2.9.0">
      </div>
      <div class="field">
        <label class="lbl">لینک کانال تلگرام یا پست فایل جدید:</label>
        <input id="updTgUrl" class="in" dir="ltr" placeholder="https://t.me/AT_server">
      </div>
      <div class="field">
        <label class="lbl">پیام نمایشی به کاربر:</label>
        <textarea id="updMsg" class="in"></textarea>
      </div>
      <button class="btn btn-p" style="width:100%" onclick="saveUpdate()">💾 ذخیره تنظیمات آپدیت اجباری</button>
    </div>
  </div>
</div>
<div id="toast" class="toast"></div>
<script>
let PASS = sessionStorage.getItem('atvpn_admin_pass') || '';
let DATA = { users: [], countries: { wireguard: [], hosts: [] }, update: {} };
let OPEN_USER = '';

function showToast(m){const t=document.getElementById('toast');t.textContent=m;t.style.display='block';clearTimeout(t._tm);t._tm=setTimeout(()=>t.style.display='none',2400)}
function esc(s){return String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function ago(ts){if(!ts)return'نامشخص';const s=Math.max(0,Math.floor((Date.now()-ts)/1000));if(s<60)return'هم‌اکنون آنلاین';if(s<3600)return Math.floor(s/60)+' دقیقه پیش';if(s<86400)return Math.floor(s/3600)+' ساعت پیش';return Math.floor(s/86400)+' روز پیش'}
function modeLabel(m){return m==='wireguard'?'⚡ فقط وایرگارد':(m==='hosts'?'🛡 فقط هاست':'⚡🛡 وایرگارد و هاست')}
function fmtVol(u){
  const usedGb = ((u.usedBytes||0)/(1024*1024*1024)).toFixed(2);
  if(!u.totalGb || u.totalGb<=0) return 'حجم: نامحدود (مصرف '+usedGb+' GB)';
  return 'حجم: '+usedGb+' / '+u.totalGb+' GB';
}
function fmtTime(u){
  if(!u.expiresAt || u.expiresAt<=0) return 'زمان: نامحدود';
  const rem = u.expiresAt - Date.now();
  if(rem<=0) return 'زمان: منقضی شده';
  const d = Math.floor(rem/86400000), h = Math.floor((rem%86400000)/3600000);
  return 'زمان: '+(d>0?(d+' روز و '+h+' ساعت'):(h+' ساعت'))+' مانده';
}
function remDaysInt(u){
  if(!u.expiresAt || u.expiresAt<=0) return 0;
  const rem = u.expiresAt - Date.now();
  return rem<=0 ? 0 : Math.max(1, Math.ceil(rem/86400000));
}

async function api(path, opt={}){
  opt.headers = Object.assign({'Content-Type':'application/json','X-Admin-Password':PASS}, opt.headers||{});
  return await fetch(path, opt).then(x=>x.json());
}

async function doLogin(){
  const p = document.getElementById('passIn').value;
  const r = await fetch('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:p})}).then(x=>x.json());
  if(!r.ok){showToast(r.error||'رمز اشتباه است');return}
  PASS = p; sessionStorage.setItem('atvpn_admin_pass', PASS);
  document.getElementById('loginBox').classList.add('hidden');
  document.getElementById('appBox').classList.remove('hidden');
  document.getElementById('refBtn').classList.remove('hidden');
  document.getElementById('outBtn').classList.remove('hidden');
  loadDash();
}
function logout(){ PASS=''; sessionStorage.removeItem('atvpn_admin_pass'); location.reload(); }
function setTab(t){
  document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active', b.dataset.t===t));
  ['users','wireguard','hosts','update'].forEach(k=>document.getElementById('sec-'+k).classList.toggle('hidden', k!==t));
}
async function loadDash(){
  const r = await api('/api/admin/dashboard');
  if(!r.ok){showToast(r.error||'خطا');return}
  DATA = r; renderAll();
}

function toggleEdit(id){ OPEN_USER = (OPEN_USER===id?'':id); renderUsers(); }
function pickMode(id, mode){
  const u = DATA.users.find(x=>x.id===id); if(!u) return;
  u._editMode = mode;
  document.querySelectorAll('[data-umode="'+id+'"]').forEach(b=>b.classList.toggle('sel', b.dataset.val===mode));
}
function setFieldVal(elId, val){ const el=document.getElementById(elId); if(el) el.value = val; }

function renderUsers(){
  const uEl = document.getElementById('usersList');
  if(!DATA.users.length){
    uEl.innerHTML = '<div class="sub" style="text-align:center;padding:22px">هنوز کاربری ثبت نشده است</div>';
    return;
  }
  uEl.innerHTML = DATA.users.map(u=>{
    const isOpen = OPEN_USER === u.id;
    const mode = u._editMode || u.accessMode || 'both';
    const modeCls = u.accessMode==='wireguard'?'wg':(u.accessMode==='hosts'?'ho':'');
    return \`
    <div class="user-card">
      <div class="user-top">
        <div>
          <div style="font-weight:800;font-size:15px">👤 \${esc(u.name)}</div>
          <div class="sub">آخرین فعالیت: \${ago(u.lastSeenAt)}</div>
        </div>
        <div style="display:flex;gap:6px">
          <button class="btn btn-g" onclick="toggleEdit('\${esc(u.id)}')">⚙️ تنظیمات</button>
          <button class="btn btn-d" onclick="delUser('\${esc(u.id)}','\${esc(u.name)}')">حذف کامل</button>
        </div>
      </div>
      <div class="pills">
        <span class="pill \${modeCls}">\${modeLabel(u.accessMode)}</span>
        <span class="pill \${u.quotaExpired?'ex':''}">\${fmtVol(u)}</span>
        <span class="pill \${u.timeExpired?'ex':''}">\${fmtTime(u)}</span>
      </div>
      \${isOpen ? \`
      <div class="u-edit">
        <div class="lbl">سرویس مجاز کاربر (وایرگارد یا هاست):</div>
        <div class="mode-grid">
          <button class="mode-btn \${mode==='wireguard'?'sel':''}" data-umode="\${esc(u.id)}" data-val="wireguard" onclick="pickMode('\${esc(u.id)}','wireguard')">⚡ فقط وایرگارد</button>
          <button class="mode-btn \${mode==='hosts'?'sel':''}" data-umode="\${esc(u.id)}" data-val="hosts" onclick="pickMode('\${esc(u.id)}','hosts')">🛡 فقط هاست</button>
          <button class="mode-btn \${mode==='both'?'sel':''}" data-umode="\${esc(u.id)}" data-val="both" onclick="pickMode('\${esc(u.id)}','both')">⚡🛡 هر دو</button>
        </div>
        <div class="two-col">
          <div>
            <div class="lbl">حجم مجاز (گیگابایت • 0 = نامحدود):</div>
            <input id="gb_\${esc(u.id)}" class="in" type="number" min="0" step="0.5" value="\${u.totalGb||0}">
            <div class="chips">
              <button class="chip" onclick="setFieldVal('gb_\${esc(u.id)}',0)">نامحدود</button>
              <button class="chip" onclick="setFieldVal('gb_\${esc(u.id)}',10)">10GB</button>
              <button class="chip" onclick="setFieldVal('gb_\${esc(u.id)}',30)">30GB</button>
              <button class="chip" onclick="setFieldVal('gb_\${esc(u.id)}',50)">50GB</button>
              <button class="chip" onclick="setFieldVal('gb_\${esc(u.id)}',100)">100GB</button>
            </div>
          </div>
          <div>
            <div class="lbl">مدت زمان از الان (روز • 0 = نامحدود):</div>
            <input id="day_\${esc(u.id)}" class="in" type="number" min="0" value="\${remDaysInt(u)}">
            <div class="chips">
              <button class="chip" onclick="setFieldVal('day_\${esc(u.id)}',0)">نامحدود</button>
              <button class="chip" onclick="setFieldVal('day_\${esc(u.id)}',7)">7 روز</button>
              <button class="chip" onclick="setFieldVal('day_\${esc(u.id)}',15)">15 روز</button>
              <button class="chip" onclick="setFieldVal('day_\${esc(u.id)}',30)">30 روز</button>
              <button class="chip" onclick="setFieldVal('day_\${esc(u.id)}',60)">60 روز</button>
            </div>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin:10px 0">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:#CBD5E1;cursor:pointer">
            <input id="rst_\${esc(u.id)}" class="chk" type="checkbox"> صفر کردن حجم مصرفی
          </label>
          <button class="btn btn-p" onclick="saveUser('\${esc(u.id)}')">💾 ذخیره برای کاربر</button>
        </div>
      </div>\` : ''}
    </div>\`;
  }).join('');
}

function renderAll(){
  renderUsers();
  renderCountries('wireguard', 'wgList');
  renderCountries('hosts', 'hostsList');
  const u = DATA.update || {};
  document.getElementById('updForce').checked = !!u.forceUpdate;
  document.getElementById('updMinCode').value = u.minVersionCode || 11;
  document.getElementById('updVerName').value = u.latestVersionName || '2.9.0';
  document.getElementById('updTgUrl').value = u.telegramUrl || 'https://t.me/AT_server';
  document.getElementById('updMsg').value = u.message || '';
}

function renderCountries(sec, elId){
  const list = (DATA.countries && DATA.countries[sec]) || [];
  const opts = [['online','🟢 فعال'],['busy','🟠 شلوغ'],['maintenance','🟡 بروزرسانی'],['offline','🔴 غیرفعال']];
  document.getElementById(elId).innerHTML = list.map(c=>\`
    <div class="c-block">
      <div class="c-title">\${esc(c.flag)} \${esc(c.nameFa)} (\${esc(c.code)})</div>
      <div class="st-grid">
        \${opts.map(([k,lbl])=>\`<button class="st \${c.status===k?'on-'+k:''}" onclick="setCountry('\${sec}','\${c.code}','\${k}')">\${lbl}</button>\`).join('')}
      </div>
    </div>\`).join('');
}

async function addUser(){
  const inp = document.getElementById('newUserIn');
  const name = inp.value.trim(); if(!name) return;
  const r = await api('/api/admin/users',{method:'POST',body:JSON.stringify({name})});
  if(r.ok){inp.value=''; OPEN_USER = r.user.id; showToast('کاربر اضافه شد — سرویس، حجم و زمان را تنظیم کنید'); loadDash();}
}

async function saveUser(id){
  const u = DATA.users.find(x=>x.id===id); if(!u) return;
  const payload = {
    accessMode: u._editMode || u.accessMode || 'both',
    totalGb: Number(document.getElementById('gb_'+id).value) || 0,
    durationDays: Number(document.getElementById('day_'+id).value) || 0,
    resetUsage: !!document.getElementById('rst_'+id).checked
  };
  const r = await api('/api/admin/users/'+encodeURIComponent(id),{method:'PUT',body:JSON.stringify(payload)});
  if(r.ok){ showToast('تنظیمات سرویس، حجم و زمان کاربر ذخیره شد'); OPEN_USER=''; loadDash(); }
  else showToast(r.error||'خطا');
}

async function delUser(id, name){
  if(!confirm('کاربر «'+name+'» به‌طور کامل حذف و از برنامه اخراج شود؟')) return;
  const r = await api('/api/admin/users/'+encodeURIComponent(id),{method:'DELETE'});
  if(r.ok){showToast('کاربر به‌طور کامل حذف شد'); loadDash();}
}

async function setCountry(section, code, status){
  const r = await api('/api/admin/countries',{method:'PUT',body:JSON.stringify({section,code,status})});
  if(r.ok){DATA.countries = r.countries; renderAll(); showToast('وضعیت ثبت شد');}
}

async function saveUpdate(){
  const payload = {
    forceUpdate: document.getElementById('updForce').checked,
    minVersionCode: Number(document.getElementById('updMinCode').value) || 10,
    latestVersionName: document.getElementById('updVerName').value.trim(),
    telegramUrl: document.getElementById('updTgUrl').value.trim() || 'https://t.me/AT_server',
    message: document.getElementById('updMsg').value.trim()
  };
  const r = await api('/api/admin/update',{method:'PUT',body:JSON.stringify(payload)});
  if(r.ok){DATA.update = r.update; showToast('تنظیمات آپدیت اجباری ذخیره شد');}
  else showToast(r.error||'خطا در ذخیره');
}

if(PASS){
  document.getElementById('loginBox').classList.add('hidden');
  document.getElementById('appBox').classList.remove('hidden');
  document.getElementById('refBtn').classList.remove('hidden');
  document.getElementById('outBtn').classList.remove('hidden');
  loadDash();
}
</script>
</body>
</html>`;
}
