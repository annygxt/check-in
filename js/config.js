/**
 * 定位签到系统 - 全局配置文件（已连接 Supabase 云端数据库）
 */
window.APP_CONFIG = {
  // === Supabase 云数据库公开连接配置（前端安全 Publishable Key，受数据库 RLS 行级安全策略保护） ===
  SUPABASE_URL: "https://jgbibqsauduljgjibwuj.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_SJ8Sc9XT_vcuwb2FNQ0zcw_3il3bmH9",

  // === 可选：高德地图 Web服务 Key（留空即可免 Key 自动解析中文街道地名） ===
  AMAP_WEB_KEY: "",

  // === 默认兜底打卡点设置（实际以管理员在后台 admin.html 保存的云端配置为准） ===
  DEFAULT_SETTINGS: {
    locationName: "北京市东城区天安门广场（请在后台地图选定签到点）",
    targetLat: 39.9042,
    targetLng: 116.4074,
    radiusMeters: 200,
    allowedIps: ""
  },

  LOCAL_ADMIN_PASSWORD: "admin"
};
