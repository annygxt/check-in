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

    function handleGcjPicked(pickedGcjLat, pickedGcjLng) {
      marker.setLatLng([pickedGcjLat, pickedGcjLng]);
      circle.setLatLng([pickedGcjLat, pickedGcjLng]);
      const [lat, lng] = gcj02ToWgs84(pickedGcjLat, pickedGcjLng);
      opts.onPick?.({lat, lng});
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
  // ==================== 8. 手机+电脑全兼容高可用定位（高精度 GPS + 室内基站/Wi-Fi 自动降级兜底） ====================
  function getBestPosition(options = {}) {
    const {desiredAccuracy = 35, maxAccuracy = 100, maxTimeoutMs = 12000,
      maxAgeMs = 15000, sampleWindowMs = 3200} = options;
    return new Promise((resolve, reject) => {
      const service = navigator.geolocation;
      if (!service) { reject({code:-1,message:"当前浏览器不支持定位"}); return; }
      let best = null, watchId = null, ended = false, fallbackStarted = false;
      let sampleTimer, fallbackTimer, hardTimer, lastError;
      const fresh = p => p && Number.isFinite(p.timestamp) && p.timestamp >= Date.now() - maxAgeMs
        && p.timestamp <= Date.now() + 1000;
      function finish(error) {
        if (ended) return;
        ended = true;
        if (watchId !== null) service.clearWatch(watchId);
        [sampleTimer, fallbackTimer, hardTimer].forEach(clearTimeout);
        if (!error && fresh(best) && best.coords.accuracy <= maxAccuracy) resolve(best);
        else reject(error || (best ? {code:4,message:"定位精度不足，请靠近窗边或到室外重试"}
          : lastError || {code:3,message:"定位超时"}));
      }
      function candidate(pos) {
        if (ended || !fresh(pos) || !pos.coords) return;
        const {latitude, longitude, accuracy} = pos.coords;
        if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
            !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
            !Number.isFinite(accuracy) || accuracy <= 0) return;
        if (!fresh(best) || accuracy <= best.coords.accuracy) best = pos;
        if (accuracy <= desiredAccuracy) finish();
        else if (accuracy <= maxAccuracy && sampleTimer == null) {
          sampleTimer = setTimeout(() => { sampleTimer = undefined; if (fresh(best)) finish(); }, sampleWindowMs);
        }
      }
      function error(err) {
        if (ended) return;
        lastError = err;
        if (err?.code === 1) finish(err);
        else startFallback();
      }
      function startFallback() {
        if (ended || fallbackStarted) return;
        fallbackStarted = true;
        service.getCurrentPosition(candidate, error, {
          enableHighAccuracy:false, timeout:6000, maximumAge:maxAgeMs
        });
      }
      fallbackTimer = setTimeout(startFallback, 3500);
      hardTimer = setTimeout(() => finish(), maxTimeoutMs);
      watchId = service.watchPosition(candidate, error, {
        enableHighAccuracy:true, timeout:6500, maximumAge:Math.min(3000,maxAgeMs)
      });
      if (ended) service.clearWatch(watchId);
    });
  }

  function formatGeoErrorMessage(err) {
    if (!err) return "定位失败，请重试";
    if (err.code === 1) {
      return "定位权限被拦截：除网页允许外，请检查手机【系统设置 -> 隐私/应用权限】是否允许该浏览器使用位置，并开启手机 GPS 总开关";
    }
    if (err.code === 2 || err.code === 3) return "暂时无法获取位置，请移到开阔处后重试";
    return err.message || "定位失败，请重试";
  }

  window.CheckinGeo = {
    wgs84ToGcj02,
    gcj02ToWgs84,
    createAdminPickerMap,
    getBestPosition,
    formatGeoErrorMessage
  };
})();
