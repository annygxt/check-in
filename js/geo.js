/**
 * 地理编码与可视化地图模块 (js/geo.js)
 * 功能：
 * 1. WGS-84 (浏览器标准 GPS) <-> GCJ-02 (国内高德地图坐标系) 双向精准转换，消除国内地图 400 米偏移
 * 2. 经纬度自动转自然中文具体地点名称（逆地理编码，带本地缓存，免 Key 开箱即用，亦支持可选高德 Key）
 * 3. 中文地名搜索（管理员输入地名/建筑名即可在地图上定位选点）
 * 4. 管理员可视化地图点击/拖拽选点 + 签到有效半径圈实时预览
 * 5. 用户端“我的当前位置 vs 规定签到范围圈”直观对比小地图
 */
(function () {
  const ADDR_CACHE_KEY = "checkin_addr_cache_v1";
  const PI = Math.PI;
  const AXIS = 6378245.0;
  const EE = 0.00669342162296594323;

  // ==================== 1. WGS-84 与 GCJ-02 (火星坐标) 精准互转 ====================
  function outOfChina(lat, lng) {
    return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }

  function transformLat(x, y) {
    let ret =
      -100.0 +
      2.0 * x +
      3.0 * y +
      0.2 * y * y +
      0.1 * x * y +
      0.2 * Math.sqrt(Math.abs(x));
    ret +=
      ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
    ret +=
      ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
    ret +=
      ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) /
      3.0;
    return ret;
  }

  function transformLng(x, y) {
    let ret =
      300.0 +
      x +
      2.0 * y +
      0.1 * x * x +
      0.1 * x * y +
      0.1 * Math.sqrt(Math.abs(x));
    ret +=
      ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
    ret +=
      ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
    ret +=
      ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) /
      3.0;
    return ret;
  }

  function delta(lat, lng) {
    let dLat = transformLat(lng - 105.0, lat - 35.0);
    let dLng = transformLng(lng - 105.0, lat - 35.0);
    const radLat = (lat / 180.0) * PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((AXIS * (1 - EE)) / (magic * sqrtMagic)) * PI);
    dLng = (dLng * 180.0) / ((AXIS / sqrtMagic) * Math.cos(radLat) * PI);
    return { dLat, dLng };
  }

  // GPS (WGS-84) -> 高德地图显示坐标 (GCJ-02)
  function wgs84ToGcj02(wgsLat, wgsLng) {
    const lat = Number(wgsLat);
    const lng = Number(wgsLng);
    if (outOfChina(lat, lng)) return [lat, lng];
    const d = delta(lat, lng);
    return [lat + d.dLat, lng + d.dLng];
  }

  // 高德地图点击坐标 (GCJ-02) -> 标准 GPS 存储坐标 (WGS-84)
  function gcj02ToWgs84(gcjLat, gcjLng) {
    const lat = Number(gcjLat);
    const lng = Number(gcjLng);
    if (outOfChina(lat, lng)) return [lat, lng];
    const d = delta(lat, lng);
    return [Number((lat - d.dLat).toFixed(6)), Number((lng - d.dLng).toFixed(6))];
  }

  // ==================== 2. 地址缓存 ====================
  function getAddrCache() {
    try {
      return JSON.parse(localStorage.getItem(ADDR_CACHE_KEY) || "{}");
    } catch (_) {
      return {};
    }
  }

  function setAddrCache(key, val) {
    try {
      const cache = getAddrCache();
      const keys = Object.keys(cache);
      if (keys.length > 300) {
        delete cache[keys[0]];
      }
      cache[key] = val;
      localStorage.setItem(ADDR_CACHE_KEY, JSON.stringify(cache));
    } catch (_) {}
  }

  // 将 Nominatim 结构化字段拼接为符合中文阅读习惯的具体地点名（省市区 + 路名门牌 + 具体建筑/地标）
  function formatNominatimChineseAddress(data) {
    if (!data) return "";
    const a = data.address || {};
    const city =
      a.city || a.municipality || a.Prefecture || a.town || a.county || a.state || "";
    const district =
      a.city_district || a.district || a.borough || a.county || a.suburb || "";
    const street = a.road || a.street || a.pedestrian || a.neighbourhood || a.quarter || "";
    const houseNo = a.house_number ? `${a.house_number}号` : "";
    const poi =
      data.name ||
      a.building ||
      a.amenity ||
      a.office ||
      a.university ||
      a.school ||
      a.commercial ||
      a.shop ||
      a.tourism ||
      a.residential ||
      a.village ||
      "";

    let base = "";
    if (city) base += city;
    if (district && district !== city) base += district;
    if (street) base += street + houseNo;

    if (poi && !base.includes(poi)) {
      return base ? `${base} · ${poi}` : poi;
    }
    if (base) return base;

    // 兜底：将英文逗号倒序翻转成中文顺序
    if (data.display_name) {
      const parts = data.display_name
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && !/^\d{5,6}$/.test(s) && s !== "中国" && s !== "China");
      return parts.slice(0, 3).reverse().join("");
    }
    return "";
  }

  // ==================== 3. 逆地理编码：经纬度 (WGS-84) -> 具体中文地点名称 ====================
  async function reverseGeocode(wgsLat, wgsLng) {
    if (wgsLat == null || wgsLng == null || isNaN(wgsLat) || isNaN(wgsLng)) {
      return "未知位置";
    }
    const lat = Number(wgsLat);
    const lng = Number(wgsLng);
    const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    const cached = getAddrCache()[cacheKey];
    if (cached) return cached;

    const amapKey = ((window.APP_CONFIG && window.APP_CONFIG.AMAP_WEB_KEY) || "").trim();

    // 通道 1：如果配置了高德 Web 服务 Key，优先调用高德精准建筑/POI 逆地理编码
    if (amapKey) {
      try {
        const [gLat, gLng] = wgs84ToGcj02(lat, lng);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        const res = await fetch(
          `https://restapi.amap.com/v3/geocode/regeo?key=${encodeURIComponent(
            amapKey
          )}&location=${gLng.toFixed(6)},${gLat.toFixed(6)}&extensions=all&radius=200`,
          { signal: controller.signal }
        );
        clearTimeout(timer);
        if (res.ok) {
          const json = await res.json();
          if (json && json.status === "1" && json.regeocode) {
            const fmt = json.regeocode.formatted_address || "";
            const pois = json.regeocode.pois || [];
            const full =
              pois.length > 0 && pois[0].name && !fmt.includes(pois[0].name)
                ? `${fmt}（${pois[0].name}附近）`
                : fmt;
            if (full) {
              setAddrCache(cacheKey, full);
              return full;
            }
          }
        }
      } catch (_) {}
    }

    // 通道 2（免 Key 默认）：OpenStreetMap Nominatim 中文街道/建筑级解析
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3800);
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(
          6
        )}&lon=${lng.toFixed(6)}&zoom=18&addressdetails=1&accept-language=zh-CN`,
        { signal: controller.signal }
      );
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const addr = formatNominatimChineseAddress(data);
        if (addr) {
          setAddrCache(cacheKey, addr);
          return addr;
        }
      }
    } catch (_) {}

    // 通道 3（全球高速 CDN 兜底）：BigDataCloud 免 Key 中文行政区/街道解析
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(
        `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(
          6
        )}&longitude=${lng.toFixed(6)}&localityLanguage=zh`,
        { signal: controller.signal }
      );
      clearTimeout(timer);
      if (res.ok) {
        const d = await res.json();
        const parts = [];
        if (d.principalSubdivision) parts.push(d.principalSubdivision);
        if (d.city && d.city !== d.principalSubdivision) parts.push(d.city);
        if (d.locality && !parts.includes(d.locality)) parts.push(d.locality);
        const text = parts.join("");
        if (text) {
          const finalAddr = `${text}附近`;
          setAddrCache(cacheKey, finalAddr);
          return finalAddr;
        }
      }
    } catch (_) {}

    return `位置 (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
  }

  // ==================== 4. 地名搜索：输入具体名称查找候选地点 ====================
  async function searchPlaces(keyword) {
    const q = String(keyword || "").trim();
    if (!q) return [];

    const amapKey = ((window.APP_CONFIG && window.APP_CONFIG.AMAP_WEB_KEY) || "").trim();
    if (amapKey) {
      try {
        const res = await fetch(
          `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(
            amapKey
          )}&keywords=${encodeURIComponent(q)}&offset=6&page=1&extensions=base`
        );
        if (res.ok) {
          const json = await res.json();
          if (json && json.status === "1" && Array.isArray(json.pois)) {
            return json.pois
              .filter((p) => p.location && p.location.includes(","))
              .map((p) => {
                const [gLng, gLat] = p.location.split(",").map(Number);
                const [wLat, wLng] = gcj02ToWgs84(gLat, gLng);
                return {
                  name: p.name,
                  address: `${p.pname || ""}${p.cityname || ""}${p.adname || ""}${
                    p.address || ""
                  }`,
                  lat: wLat,
                  lng: wLng
                };
              });
          }
        }
      } catch (_) {}
    }

    // 免 Key 默认搜索：Nominatim 中文地名/建筑搜索
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
        q
      )}&addressdetails=1&limit=6&accept-language=zh-CN`
    );
    if (!res.ok) throw new Error("搜索服务暂时繁忙，请直接在下方地图上拖动或点击选点");
    const list = await res.json();
    return (list || []).map((item) => {
      const formatted = formatNominatimChineseAddress(item);
      const shortName = item.name || formatted.split(" · ").pop() || q;
      return {
        name: shortName,
        address: formatted || item.display_name || "",
        lat: Number(Number(item.lat).toFixed(6)),
        lng: Number(Number(item.lon).toFixed(6))
      };
    });
  }

  // ==================== 5. 地图图层与自定义高清 SVG 标记 ====================
  function addChineseMapLayer(map) {
    // 高德中文街道/建筑高清瓦片（HTTPS 免 Key 直连，国内秒加载，含完整中文楼宇/道路/地铁名）
    const amapLayer = L.tileLayer(
      "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
      {
        subdomains: ["1", "2", "3", "4"],
        maxZoom: 18,
        minZoom: 3,
        attribution: "地图审图: 高德地图"
      }
    );
    amapLayer.addTo(map);
    return amapLayer;
  }

  function createTargetPinIcon() {
    return L.divIcon({
      className: "custom-map-pin",
      html: `<div style="width:34px;height:34px;filter:drop-shadow(0 3px 6px rgba(15,23,42,0.3));">
        <svg viewBox="0 0 36 36" width="34" height="34">
          <path d="M18 2C10.8 2 5 7.8 5 15c0 9.6 11.3 18.3 12.2 19a1.3 1.3 0 0 0 1.6 0C19.7 33.3 31 24.6 31 15c0-7.2-5.8-13-13-13z" fill="#2563eb" stroke="#ffffff" stroke-width="2"/>
          <circle cx="18" cy="14.5" r="5.5" fill="#10b981"/>
        </svg>
      </div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 33]
    });
  }

  function createUserDotIcon() {
    return L.divIcon({
      className: "custom-user-dot",
      html: `<div style="width:22px;height:22px;border-radius:50%;background:rgba(239,68,68,0.22);display:flex;align-items:center;justify-content:center;">
        <div style="width:12px;height:12px;border-radius:50%;background:#ef4444;border:2.5px solid #fff;box-shadow:0 2px 5px rgba(0,0,0,0.3);"></div>
      </div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11]
    });
  }

  // ==================== 6. 管理后台：可视化点击/拖拽选点与签到范围圈地图 ====================
  function createAdminPickerMap(containerId, opts) {
    if (typeof L === "undefined") return null;
    const initWgsLat = Number(opts.lat) || 39.9042;
    const initWgsLng = Number(opts.lng) || 116.4074;
    const initRadius = Number(opts.radiusMeters) || 200;

    const [gLat, gLng] = wgs84ToGcj02(initWgsLat, initWgsLng);
    const map = L.map(containerId, { zoomControl: true }).setView([gLat, gLng], 16);
    addChineseMapLayer(map);

    const marker = L.marker([gLat, gLng], {
      draggable: true,
      icon: createTargetPinIcon()
    }).addTo(map);

    const circle = L.circle([gLat, gLng], {
      radius: initRadius,
      color: "#10b981",
      weight: 2,
      fillColor: "#10b981",
      fillOpacity: 0.16
    }).addTo(map);

    async function handleGcjPicked(pickedGcjLat, pickedGcjLng) {
      marker.setLatLng([pickedGcjLat, pickedGcjLng]);
      circle.setLatLng([pickedGcjLat, pickedGcjLng]);
      const [wLat, wLng] = gcj02ToWgs84(pickedGcjLat, pickedGcjLng);
      if (opts.onPick) {
        opts.onPick({ lat: wLat, lng: wLng, resolving: true, address: "" });
      }
      const address = await reverseGeocode(wLat, wLng);
      if (opts.onPick) {
        opts.onPick({ lat: wLat, lng: wLng, resolving: false, address });
      }
    }

    map.on("click", (e) => {
      handleGcjPicked(e.latlng.lat, e.latlng.lng);
    });

    marker.on("dragend", () => {
      const pos = marker.getLatLng();
      handleGcjPicked(pos.lat, pos.lng);
    });

    return {
      map,
      setWgsCenter(wgsLat, wgsLng, radiusMeters, fly = true) {
        const [newGLat, newGLng] = wgs84ToGcj02(wgsLat, wgsLng);
        marker.setLatLng([newGLat, newGLng]);
        circle.setLatLng([newGLat, newGLng]);
        if (radiusMeters != null) circle.setRadius(Number(radiusMeters) || 200);
        if (fly) {
          map.setView([newGLat, newGLng], 16, { animate: true });
        }
      },
      setRadius(radiusMeters) {
        const r = Math.max(10, Number(radiusMeters) || 200);
        circle.setRadius(r);
      }
    };
  }

  // ==================== 7. 用户端：仅展示当前所在位置的简洁小地图（不展示与标准地点的差距） ====================
  let userSimpleMapInstance = null;

  function renderCurrentLocationMap(containerId, userLat, userLng) {
    if (typeof L === "undefined") return;
    const el = document.getElementById(containerId);
    if (!el) return;

    if (userSimpleMapInstance) {
      userSimpleMapInstance.remove();
      userSimpleMapInstance = null;
    }

    if (userLat == null || userLng == null) {
      el.classList.add("hidden");
      return;
    }
    el.classList.remove("hidden");

    const [uGLat, uGLng] = wgs84ToGcj02(userLat, userLng);
    const map = L.map(containerId, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false
    }).setView([uGLat, uGLng], 16);

    userSimpleMapInstance = map;
    addChineseMapLayer(map);
    L.marker([uGLat, uGLng], { icon: createUserDotIcon() }).addTo(map);

    setTimeout(() => map.invalidateSize(), 60);
  }

  // ==================== 8. 手机+电脑全兼容高可用定位（高精度 GPS + 室内基站/Wi-Fi 自动降级兜底） ====================
  function getBestPosition(options) {
    const opts = Object.assign(
      { desiredAccuracy: 40, sampleWindowMs: 2800, maxTimeoutMs: 11000 },
      options || {}
    );

    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject({ code: -1, message: "当前浏览器不支持定位" });
        return;
      }

      let bestPos = null;
      let lastErr = null;
      let settled = false;
      let watchId = null;
      let sampleTimer = null;
      let fallbackTimer = null;
      let hardTimer = null;

      function finish(pos, err) {
        if (settled) return;
        settled = true;
        if (watchId !== null) {
          try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
        }
        if (sampleTimer) clearTimeout(sampleTimer);
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (hardTimer) clearTimeout(hardTimer);
        if (pos) resolve(pos);
        else reject(err || { code: 3, message: "定位超时" });
      }

      function onPositionCandidate(pos) {
        if (!pos || !pos.coords) return;
        if (!bestPos || pos.coords.accuracy < bestPos.coords.accuracy) {
          bestPos = pos;
        }
        if (pos.coords.accuracy <= opts.desiredAccuracy) {
          finish(bestPos, null);
          return;
        }
        if (!sampleTimer) {
          sampleTimer = setTimeout(() => {
            finish(bestPos, null);
          }, opts.sampleWindowMs);
        }
      }

      // 室内兜底通道：启用 enableHighAccuracy: false（调用手机系统融合 Wi-Fi / 基站定位，解决室内收不到 GPS 卫星导致的超时失败）
      function triggerLowAccuracyFallback() {
        if (settled) return;
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (!bestPos || pos.coords.accuracy < bestPos.coords.accuracy) {
              bestPos = pos;
            }
            finish(bestPos, null);
          },
          (err) => {
            lastErr = err;
            if (bestPos) finish(bestPos, null);
          },
          {
            enableHighAccuracy: false,
            timeout: 6000,
            maximumAge: 180000
          }
        );
      }

      hardTimer = setTimeout(() => {
        if (bestPos) finish(bestPos, null);
        else finish(null, lastErr || { code: 3, message: "定位超时" });
      }, opts.maxTimeoutMs);

      // 如果 3.5 秒内高精度 GPS 还没拿到卫星信号（典型室内场景），自动并行启动系统 Wi-Fi/基站融合定位
      fallbackTimer = setTimeout(triggerLowAccuracyFallback, 3500);

      // 主通道：优先尝试高精度 GPS（允许 15 秒内的系统新鲜定位缓存，避免安卓室内冷启动卡死）
      watchId = navigator.geolocation.watchPosition(
        onPositionCandidate,
        (err) => {
          lastErr = err;
          if (err && err.code === 1) {
            // code 1 = 权限被系统或浏览器明确拒绝，直接结束
            finish(null, err);
            return;
          }
          // code 2 / code 3（室内无 GPS 信号），立刻触发系统融合网络定位兜底
          triggerLowAccuracyFallback();
        },
        {
          enableHighAccuracy: true,
          timeout: 6500,
          maximumAge: 15000
        }
      );
    });
  }

  function formatGeoErrorMessage(err) {
    if (!err) return "定位失败，请重试";
    if (err.code === 1) {
      return "定位权限被拦截：除网页允许外，请检查手机【系统设置 -> 隐私/应用权限】是否允许该浏览器使用位置，并开启手机 GPS 总开关";
    }
    if (err.code === 2 || err.code === 3) {
      return "室内卫星信号弱或当前浏览器不支持国内网络定位（安卓 Chrome 在国内无法连谷歌定位服务，建议换用【微信】或【手机自带浏览器 / Safari】打开）";
    }
    return err.message || "定位失败，请重试";
  }

  window.CheckinGeo = {
    wgs84ToGcj02,
    gcj02ToWgs84,
    reverseGeocode,
    searchPlaces,
    createAdminPickerMap,
    renderCurrentLocationMap,
    getBestPosition,
    formatGeoErrorMessage
  };
})();
