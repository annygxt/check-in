(() => {
  "use strict";
  const config = window.APP_CONFIG || {};
  const base = String(config.SUPABASE_URL || "").replace(/\/+$/, "");
  const apiKey = config.SUPABASE_ANON_KEY;
  const storage = { user: "checkin_user_session_v2", admin: "checkin_admin_session_v2" };
  const zone = "Asia/Shanghai";
  const dayFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit"
  });
  function getLocalDateKey(input = Date.now()) {
    const date = new Date(input);
    if (!Number.isFinite(date.getTime())) return "";
    const parts = Object.fromEntries(dayFormat.formatToParts(date).map(x => [x.type, x.value]));
    return parts.year + "-" + parts.month + "-" + parts.day;
  }
  const isCloudMode = () => Boolean(base.startsWith("https://") && apiKey);
  function getSession(kind) {
    try {
      const value = JSON.parse(sessionStorage.getItem(storage[kind]) || "null");
      if (value && value.accessToken && value.expiresAt > Date.now()) return value;
    } catch (_) {}
    logout(kind);
    return null;
  }
  function logout(kind) {
    try { sessionStorage.removeItem(storage[kind]); } catch (_) {}
  }
  async function request(path, {kind, method = "GET", body, prefer, token, signal} = {}) {
    if (!isCloudMode()) throw new Error("尚未配置签到服务");
    const auth = token || (kind && getSession(kind)?.accessToken);
    if (kind && !auth) throw Object.assign(new Error("登录已过期，请重新登录"), {status: 401});
    const headers = {apikey: apiKey};
    if (auth) headers.Authorization = "Bearer " + auth;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, {once: true});
    try {
      const res = await fetch(base + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal, cache: "no-store"
      });
      if (!res.ok) {
        if (res.status === 401 && kind) logout(kind);
        throw Object.assign(new Error(res.status === 401 ? "登录无效或已过期" :
          res.status === 403 ? "没有执行此操作的权限" : "请求失败，请稍后重试"), {status: res.status});
      }
      if (res.status === 204) return null;
      const raw = await res.text();
      return raw ? JSON.parse(raw) : null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  async function login(kind, email, password) {
    const data = await request("/auth/v1/token?grant_type=password", {
      method: "POST", body: {email: email.trim(), password}
    });
    if (!data?.access_token) throw new Error("登录失败");
    const meta = data.user?.app_metadata || {};
    const name = typeof meta.checkin_name === "string" ? meta.checkin_name.trim().slice(0, 80) : "";
    if (kind === "admin" && meta.is_admin !== true) throw new Error("该账号没有管理员权限");
    if (kind === "user" && (data.user?.is_anonymous || !name)) throw new Error("该账号尚未加入签到名单");
    const session = {
      email: data.user?.email || email.trim(), name,
      accessToken: data.access_token,
      expiresAt: Date.now() + Math.max(0, Number(data.expires_in || 3600) - 30) * 1000
    };
    sessionStorage.setItem(storage[kind], JSON.stringify(session));
    return session;
  }
  const submit = pos => request("/rest/v1/rpc/submit_checkin", {
    kind: "user", method: "POST", body: {
      p_lat: pos.coords.latitude, p_lng: pos.coords.longitude,
      p_accuracy: pos.coords.accuracy, p_observed_at: new Date(pos.timestamp).toISOString()
    }
  });
  function normalizeSettings(fields) {
    const locationName = String(fields.locationName || "").trim();
    const lat = String(fields.targetLat ?? "").trim();
    const lng = String(fields.targetLng ?? "").trim();
    const targetLat = Number(lat), targetLng = Number(lng);
    const radiusMeters = Number(fields.radiusMeters);
    if (!locationName || locationName.length > 120 || !lat || !lng ||
        !Number.isFinite(targetLat) || Math.abs(targetLat) > 90 ||
        !Number.isFinite(targetLng) || Math.abs(targetLng) > 180 ||
        !Number.isInteger(radiusMeters) || radiusMeters < 10 || radiusMeters > 5000) {
      throw new Error("请填写地点、有效经纬度和 10–5000 米的整数半径");
    }
    return {locationName, targetLat, targetLng, radiusMeters, confirmed: true};
  }
  async function getSettings() {
    const rows = await request("/rest/v1/checkin_settings?id=eq.1&select=location_name,target_lat,target_lng,radius_meters,confirmed",{kind:"admin"});
    const row = rows?.[0];
    return row ? {locationName:row.location_name,targetLat:row.target_lat,targetLng:row.target_lng,
      radiusMeters:row.radius_meters,confirmed:row.confirmed} : null;
  }
  async function saveSettings(fields) {
    const s = normalizeSettings(fields);
    await request("/rest/v1/checkin_settings", {kind:"admin",method:"POST",
      prefer:"resolution=merge-duplicates,return=minimal",body:{
        id:1,location_name:s.locationName,target_lat:s.targetLat,target_lng:s.targetLng,
        radius_meters:s.radiusMeters,confirmed:true,updated_at:new Date().toISOString()
      }});
    return s;
  }
  const pageSize = 200;
  async function listRecords({from = "", to = "", name = "", signal} = {}) {
    const all = [];
    let cursor = null;
    while (true) {
      // Keyset pagination: imports/new submissions cannot shift existing page offsets.
      const rows = await request("/rest/v1/rpc/admin_checkin_page", {
        kind:"admin", method:"POST", signal, body:{
          p_from:from || null, p_to:to || null, p_name:name || null,
          p_before_date:cursor?.checkin_date || null,
          p_before_time:cursor?.created_at || null,
          p_before_id:cursor?.id || null, p_limit:pageSize
        }
      });
      if (!Array.isArray(rows)) throw new Error("后台返回了意外的记录格式");
      if (!rows.length) return all;
      const last = rows[rows.length - 1];
      if (!last.id || !last.checkin_date || !last.created_at || last.id === cursor?.id) {
        throw new Error("分页游标无效，请重试");
      }
      all.push(...rows);
      cursor = last;
    }
  }
  async function deleteRecord(id) {
    const result = await request("/rest/v1/checkin_records?id=eq." + encodeURIComponent(id) + "&select=id",
      {kind:"admin",method:"DELETE",prefer:"return=representation"});
    if (!Array.isArray(result) || result.length !== 1) throw new Error("未删除记录，可能已经删除或没有权限");
  }
  window.CheckinDB = {
    isCloudMode, getLocalDateKey, getSettings, saveSettings, listRecords, deleteRecord,
    userLogin: (e,p) => login("user",e,p), adminLogin: (e,p) => login("admin",e,p),
    getUserSession: () => getSession("user"), getAdminSession: () => getSession("admin"),
    userLogout: () => logout("user"), adminLogout: () => logout("admin"), submit,
    checkStatus: () => request("/rest/v1/rpc/checkin_status",{kind:"user",method:"POST",body:{}})
  };
})();
