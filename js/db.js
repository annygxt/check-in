/**
 * 核心数据与工具模块（同时支持 本地测试模式 & Supabase 云端正式模式）
 * 支持：每人每天只签到 1 次（保留当天最早记录，重复点击不产生多余数据）。
 */
(function () {
  const LS_SETTINGS_KEY = "checkin_app_settings_v1";
  const LS_RECORDS_KEY = "checkin_app_records_v1";
  const LS_ADMIN_SESSION_KEY = "checkin_app_admin_session_v1";
  const LS_USER_NAME_KEY = "checkin_user_name_v1";

  function getConfig() {
    return window.APP_CONFIG || {};
  }

  function isCloudMode() {
    const cfg = getConfig();
    return Boolean(
      cfg.SUPABASE_URL &&
      cfg.SUPABASE_ANON_KEY &&
      cfg.SUPABASE_URL.startsWith("http")
    );
  }

  function cleanBaseUrl() {
    return (getConfig().SUPABASE_URL || "").replace(/\/+$/, "");
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  // 获取本地日期字符串 YYYY-MM-DD（用于按天判定“每人每天只签到 1 次”）
  function getLocalDateKey(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj || Date.now());
    if (isNaN(d.getTime())) {
      const now = new Date();
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // ==================== 用户本地姓名记忆 ====================
  function getSavedUserName() {
    return (localStorage.getItem(LS_USER_NAME_KEY) || "").trim();
  }

  function saveUserName(name) {
    const trimmed = (name || "").trim();
    if (trimmed) {
      localStorage.setItem(LS_USER_NAME_KEY, trimmed);
    } else {
      localStorage.removeItem(LS_USER_NAME_KEY);
    }
    return trimmed;
  }

  // ==================== Haversine 经纬度距离计算（单位：米） ====================
  function calculateDistanceMeters(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
  }

  // ==================== 设备类型识别 ====================
  function detectDeviceLabel() {
    const ua = navigator.userAgent || "";
    const isWeChat = /MicroMessenger/i.test(ua);
    let os = "其他设备";
    if (/iPhone|iPad|iPod/i.test(ua)) os = "苹果手机/iPad";
    else if (/Android/i.test(ua)) os = "安卓手机";
    else if (/Windows/i.test(ua)) os = "Windows 电脑";
    else if (/Macintosh|Mac OS X/i.test(ua)) os = "Mac 电脑";
    else if (/Linux/i.test(ua)) os = "Linux 电脑";
    return isWeChat ? `${os} (微信)` : os;
  }

  // ==================== 公网 IP 获取 ====================
  async function fetchPublicIp(timeoutMs = 2500) {
    const endpoints = [
      "https://api4.ipify.org?format=json",
      "https://api.ipify.org?format=json"
    ];
    for (const url of endpoints) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          if (data && data.ip) return String(data.ip).trim();
        }
      } catch (_) {}
    }
    return "";
  }

  // ==================== 读取打卡配置 ====================
  async function getSettings() {
    const defaults = Object.assign(
      {
        locationName: "默认打卡点",
        targetLat: 39.9042,
        targetLng: 116.4074,
        radiusMeters: 200,
        allowedIps: ""
      },
      getConfig().DEFAULT_SETTINGS || {}
    );

    if (!isCloudMode()) {
      try {
        const raw = localStorage.getItem(LS_SETTINGS_KEY);
        if (raw) {
          return Object.assign({}, defaults, JSON.parse(raw));
        }
      } catch (_) {}
      return defaults;
    }

    try {
      const cfg = getConfig();
      const res = await fetch(
        `${cleanBaseUrl()}/rest/v1/checkin_settings?id=eq.1&select=*`,
        {
          headers: {
            apikey: cfg.SUPABASE_ANON_KEY,
            Authorization: `Bearer ${cfg.SUPABASE_ANON_KEY}`
          },
          cache: "no-store"
        }
      );
      if (res.ok) {
        const rows = await res.json();
        if (rows && rows.length > 0) {
          const row = rows[0];
          return {
            locationName: row.location_name ?? defaults.locationName,
            targetLat: Number(row.target_lat ?? defaults.targetLat),
            targetLng: Number(row.target_lng ?? defaults.targetLng),
            radiusMeters: Number(row.radius_meters ?? defaults.radiusMeters),
            allowedIps: row.allowed_ips ?? defaults.allowedIps
          };
        }
      }
    } catch (err) {
      console.warn("读取云端配置失败，使用默认配置:", err);
    }
    return defaults;
  }

  // ==================== 保存打卡配置 ====================
  async function saveSettings(newSettings) {
    const normalized = {
      locationName: String(newSettings.locationName || "规定打卡点").trim(),
      targetLat: Number(newSettings.targetLat),
      targetLng: Number(newSettings.targetLng),
      radiusMeters: Math.max(10, Number(newSettings.radiusMeters) || 200),
      allowedIps: String(newSettings.allowedIps || "").trim()
    };

    if (!isCloudMode()) {
      localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(normalized));
      return normalized;
    }

    const token = getAdminToken();
    if (!token) throw new Error("管理员登录已过期，请重新登录");

    const cfg = getConfig();
    const payload = {
      id: 1,
      location_name: normalized.locationName,
      target_lat: normalized.targetLat,
      target_lng: normalized.targetLng,
      radius_meters: normalized.radiusMeters,
      allowed_ips: normalized.allowedIps,
      updated_at: new Date().toISOString()
    };

    const res = await fetch(`${cleanBaseUrl()}/rest/v1/checkin_settings`, {
      method: "POST",
      headers: {
        apikey: cfg.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=representation"
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`保存云端配置失败 (${res.status}): ${errText}`);
    }
    return normalized;
  }

  // 本地记录读取与自动按“姓名+日期”去重（保留当天最早那条）
  function getLocalRecordsDeduplicated() {
    try {
      const raw = localStorage.getItem(LS_RECORDS_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];

      // 按时间从早到晚排序，去重保留当天最早一条，再恢复从新到旧展示顺序
      const asc = [...arr].sort(
        (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
      const seen = new Set();
      const kept = [];
      for (const r of asc) {
        const dKey = r.checkin_date || getLocalDateKey(r.created_at);
        r.checkin_date = dKey;
        const uniqueKey = `${String(r.user_name || "").trim().toLowerCase()}__${dKey}`;
        if (!seen.has(uniqueKey)) {
          seen.add(uniqueKey);
          kept.push(r);
        }
      }
      kept.reverse();
      if (kept.length !== arr.length) {
        localStorage.setItem(LS_RECORDS_KEY, JSON.stringify(kept));
      }
      return kept;
    } catch (_) {
      return [];
    }
  }

  // ==================== 检查某人今天是否已经签到过 ====================
  async function checkAlreadySignedToday(userName) {
    const cleanName = String(userName || "").trim();
    if (!cleanName) return { signed: false, record: null };
    const todayKey = getLocalDateKey(new Date());

    if (!isCloudMode()) {
      const list = getLocalRecordsDeduplicated();
      const found = list.find(
        (r) =>
          String(r.user_name || "").trim().toLowerCase() === cleanName.toLowerCase() &&
          (r.checkin_date || getLocalDateKey(r.created_at)) === todayKey
      );
      return { signed: Boolean(found), record: found || null };
    }

    // 云端模式：调用安全 RPC 函数 check_user_signed_today（只返回该用户今日布尔状态与最早签到时间，不暴露他人数据）
    try {
      const cfg = getConfig();
      const res = await fetch(`${cleanBaseUrl()}/rest/v1/rpc/check_user_signed_today`, {
        method: "POST",
        headers: {
          apikey: cfg.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${cfg.SUPABASE_ANON_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          p_user_name: cleanName,
          p_checkin_date: todayKey
        })
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.signed) {
          return {
            signed: true,
            record: {
              user_name: cleanName,
              created_at: data.created_at || null,
              location_name: data.location_name || "",
              user_address: data.user_address || ""
            }
          };
        }
      }
    } catch (_) {
      // 若网络抖动或尚未创建 RPC，交由后续 INSERT 唯一索引兜底拦截
    }
    return { signed: false, record: null };
  }

  // ==================== 提交签到成功记录（每人每天只允许 1 条） ====================
  async function submitSuccessRecord(record) {
    const now = new Date();
    const nowIso = now.toISOString();
    const todayKey = getLocalDateKey(now);
    const cleanName = String(record.userName || "").trim();

    const entry = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      user_name: cleanName,
      checkin_date: todayKey,
      lat: record.lat != null ? Number(record.lat) : null,
      lng: record.lng != null ? Number(record.lng) : null,
      distance_meters: record.distanceMeters != null ? Number(record.distanceMeters) : null,
      accuracy_meters:
        record.accuracyMeters != null ? Math.round(Number(record.accuracyMeters)) : null,
      verify_method: record.verifyMethod || "定位距离校验",
      location_name: record.locationName || "",
      user_address: record.userAddress || "",
      device: record.device || detectDeviceLabel(),
      created_at: nowIso
    };

    if (!isCloudMode()) {
      const list = getLocalRecordsDeduplicated();
      const existing = list.find(
        (r) =>
          String(r.user_name || "").trim().toLowerCase() === cleanName.toLowerCase() &&
          (r.checkin_date || getLocalDateKey(r.created_at)) === todayKey
      );
      if (existing) {
        return { alreadySigned: true, record: existing };
      }
      list.unshift(entry);
      localStorage.setItem(LS_RECORDS_KEY, JSON.stringify(list));
      return { alreadySigned: false, record: entry };
    }

    const cfg = getConfig();
    const cloudPayload = {
      user_name: entry.user_name,
      checkin_date: entry.checkin_date,
      lat: entry.lat,
      lng: entry.lng,
      distance_meters: entry.distance_meters,
      accuracy_meters: entry.accuracy_meters,
      verify_method: entry.verify_method,
      location_name: entry.location_name,
      user_address: entry.user_address,
      device: entry.device
    };

    const res = await fetch(`${cleanBaseUrl()}/rest/v1/checkin_records`, {
      method: "POST",
      headers: {
        apikey: cfg.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${cfg.SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal"
      },
      body: JSON.stringify(cloudPayload)
    });

    // 数据库唯一索引冲突 (409 / 23505)：说明今天已经签过到了，直接返回 alreadySigned: true，不报错也不产生重复数据
    if (res.status === 409) {
      return { alreadySigned: true, record: entry };
    }

    if (!res.ok) {
      const errText = await res.text();
      if (errText.includes("23505") || errText.includes("idx_unique_user_daily_checkin")) {
        return { alreadySigned: true, record: entry };
      }
      throw new Error(`云端写入失败 (${res.status}): ${errText}`);
    }
    return { alreadySigned: false, record: entry };
  }

  // ==================== 管理员鉴权与记录查询 ====================
  function getAdminSession() {
    try {
      const raw = sessionStorage.getItem(LS_ADMIN_SESSION_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw);
      const expectedMode = isCloudMode() ? "cloud" : "local";
      if (session.mode !== expectedMode || (session.expiresAt && Date.now() > session.expiresAt)) {
        sessionStorage.removeItem(LS_ADMIN_SESSION_KEY);
        return null;
      }
      return session;
    } catch (_) {
      return null;
    }
  }

  function getAdminToken() {
    const s = getAdminSession();
    return s ? s.accessToken : "";
  }

  async function adminLogin(email, password) {
    if (!isCloudMode()) {
      const expected = (getConfig().LOCAL_ADMIN_PASSWORD || "admin").trim();
      if (password !== expected) {
        throw new Error("本地管理员密码不正确（默认密码为 admin）");
      }
      const session = {
        mode: "local",
        email: "本地管理员",
        accessToken: "local-token",
        expiresAt: Date.now() + 12 * 3600 * 1000
      };
      sessionStorage.setItem(LS_ADMIN_SESSION_KEY, JSON.stringify(session));
      return session;
    }

    const cfg = getConfig();
    const res = await fetch(
      `${cleanBaseUrl()}/auth/v1/token?grant_type=password`,
      {
        method: "POST",
        headers: {
          apikey: cfg.SUPABASE_ANON_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email: email.trim(), password })
      }
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error_description || data.msg || "账号或密码错误");
    }

    const session = {
      mode: "cloud",
      email: (data.user && data.user.email) || email.trim(),
      accessToken: data.access_token,
      expiresAt: Date.now() + ((data.expires_in || 3600) - 60) * 1000
    };
    sessionStorage.setItem(LS_ADMIN_SESSION_KEY, JSON.stringify(session));
    return session;
  }

  function adminLogout() {
    sessionStorage.removeItem(LS_ADMIN_SESSION_KEY);
  }

  async function listRecords() {
    if (!isCloudMode()) {
      return getLocalRecordsDeduplicated();
    }

    const token = getAdminToken();
    if (!token) throw new Error("请先登录管理员账号");

    const cfg = getConfig();
    const res = await fetch(
      `${cleanBaseUrl()}/rest/v1/checkin_records?select=*&order=created_at.desc&limit=5000`,
      {
        headers: {
          apikey: cfg.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`
        },
        cache: "no-store"
      }
    );

    if (res.status === 401 || res.status === 403) {
      adminLogout();
      throw new Error("登录状态已过期，请重新登录");
    }
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`拉取签到数据失败 (${res.status}): ${errText}`);
    }
    return await res.json();
  }

  async function deleteRecord(id) {
    if (!isCloudMode()) {
      const list = getLocalRecordsDeduplicated().filter(
        (r) => String(r.id) !== String(id)
      );
      localStorage.setItem(LS_RECORDS_KEY, JSON.stringify(list));
      return;
    }

    const token = getAdminToken();
    if (!token) throw new Error("请先登录管理员账号");
    const cfg = getConfig();
    const res = await fetch(
      `${cleanBaseUrl()}/rest/v1/checkin_records?id=eq.${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: {
          apikey: cfg.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`
        }
      }
    );
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`删除失败 (${res.status}): ${errText}`);
    }
  }

  window.CheckinDB = {
    isCloudMode,
    getLocalDateKey,
    getSavedUserName,
    saveUserName,
    calculateDistanceMeters,
    detectDeviceLabel,
    fetchPublicIp,
    getSettings,
    saveSettings,
    checkAlreadySignedToday,
    submitSuccessRecord,
    getAdminSession,
    adminLogin,
    adminLogout,
    listRecords,
    deleteRecord
  };
})();
