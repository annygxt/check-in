(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const dateKey = CheckinDB.getLocalDateKey;
  const clock = new Intl.DateTimeFormat("en-GB",{
    timeZone:"Asia/Shanghai",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"
  });
  const time = value => Number.isFinite(new Date(value).getTime()) && value ? clock.format(new Date(value)) : "";
  const perPage = 50;
  let lifecycle = 0, filterTimer, toastTimer, request, records = [], page = 0, ready = false, map;
  function toast(msg) {
    $("toast").textContent = msg;
    $("toast").classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $("toast").classList.remove("show"),2400);
  }
  function showLogin(msg = "") {
    lifecycle++;
    CheckinMembers.clear();
    request?.abort();
    clearTimeout(filterTimer);
    records = [];
    ready = false;
    $("recordsTbody").replaceChildren();
    for (const id of ["cfgLocationName","cfgLat","cfgLng","filterName","filterDateFrom","filterDateTo"]) $(id).value="";
    $("statRule").textContent = "--"; $("statToday").textContent = "--"; $("statFiltered").textContent = "--";
    $("listNotice").textContent = "";
    $("dashboardShell").classList.add("hidden");
    $("loginShell").classList.remove("hidden");
    $("adminPassword").value = "";
    $("loginError").textContent = msg;
    $("loginError").classList.toggle("hidden",!msg);
    $("loginSubmitBtn").disabled = !CheckinDB.isCloudMode();
    if (map) { map.map.remove(); map = null; }
    $("exportExcelBtn").disabled = true;
  }
  function authError(error) {
    if (error.status !== 401) return false;
    CheckinDB.adminLogout();
    showLogin("登录已过期，请重新登录");
    return true;
  }
  function coordinates(lat,lng,pan = false) {
    $("cfgLat").value = lat;
    $("cfgLng").value = lng;
    if (pan) map?.setWgsCenter(lat,lng,Number($("cfgRadius").value) || 200);
  }
  function rule(s) {
    $("statRule").textContent = s?.confirmed ? s.locationName + "（" + s.radiusMeters + " 米）" : "尚未确认";
  }
  async function loadSettings() {
    const generation = lifecycle;
    try {
      const s = await CheckinDB.getSettings();
      if (generation !== lifecycle) return;
      $("cfgLocationName").value = s?.locationName || "";
      $("cfgRadius").value = s?.radiusMeters || 200;
      coordinates(s?.targetLat ?? "",s?.targetLng ?? "");
      rule(s);
      if (typeof L !== "undefined" && !map) {
        map = CheckinGeo.createAdminPickerMap("adminMapContainer",{
          lat:s?.targetLat ?? 35,lng:s?.targetLng ?? 105,radiusMeters:s?.radiusMeters || 200,
          onPick:({lat,lng}) => coordinates(lat,lng)
        });
      }
    } catch (e) {
      if (generation === lifecycle && !authError(e)) toast("未能读取设置，请先刷新页面");
    }
  }
  function cells(tr, values) {
    for (const value of values) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
  }
  function paint() {
    page = Math.max(0,Math.min(page,Math.ceil(records.length/perPage)-1));
    $("recordsTbody").replaceChildren();
    const start = page * perPage;
    records.slice(start,start+perPage).forEach((r,i) => {
      const tr = document.createElement("tr");
      const manual=r.verify_method==="管理员补签", day=r.checkin_date || dateKey(r.created_at);
      const stamp=manual ? day+"（补签于 "+dateKey(r.created_at)+" "+time(r.created_at)+"）" : day+" "+time(r.created_at);
      cells(tr,[start+i+1,r.user_name || "—",stamp,
        r.location_name || "—",manual ? "管理员补签："+r.adjustment_reason : (r.verify_method || "—")]);
      const td = document.createElement("td"), button = document.createElement("button");
      button.type = "button"; button.textContent = "删除"; button.className = "btn btn-danger-outline";
      button.addEventListener("click",async () => {
        if (!confirm("确定删除 " + r.user_name + " 的记录吗？")) return;
        button.disabled = true;
        try { await CheckinDB.deleteRecord(r.id); await Promise.all([loadRecords(),loadToday()]); }
        catch(e) { if (!authError(e)) toast(e.message); button.disabled = false; }
      });
      td.appendChild(button); tr.appendChild(td); $("recordsTbody").appendChild(tr);
    });
    $("emptyState").classList.toggle("hidden",!ready || records.length > 0);
    $("prevRecordsBtn").disabled = !ready || page < 1;
    $("nextRecordsBtn").disabled = !ready || start + perPage >= records.length;
    $("pageLabel").textContent = ready && records.length ? (page+1) + " / " + Math.ceil(records.length/perPage) : "";
    $("statFiltered").textContent = ready ? String(records.length) : "—";
    $("exportExcelBtn").disabled = !ready || !records.length;
  }
  async function loadRecords() {
    request?.abort();
    const current = new AbortController();
    request = current;
    const generation = lifecycle;
    const from = $("filterDateFrom").value, to = $("filterDateTo").value;
    records = []; ready = false; page = 0; paint();
    if (from && to && from > to) { $("listNotice").textContent = "起始日期不能晚于结束日期"; return; }
    $("listNotice").textContent = "正在读取记录…";
    try {
      const result = await CheckinDB.listRecords({from,to,name:$("filterName").value.trim(),signal:current.signal});
      if (request !== current || generation !== lifecycle || current.signal.aborted) return;
      records = result; ready = true; $("listNotice").textContent = ""; paint();
    } catch (e) {
      if (request !== current || generation !== lifecycle || current.signal.aborted || authError(e)) return;
      $("listNotice").textContent = "读取未完成，已停止导出。请刷新后重试。";
    }
  }
  async function loadToday() {
    const generation = lifecycle;
    const today = dateKey();
    try {
      const rows = await CheckinDB.listRecords({from:today,to:today});
      if (generation === lifecycle) $("statToday").textContent = rows.length + " 人";
    } catch (e) {
      if (generation === lifecycle && !authError(e)) $("statToday").textContent = "读取失败";
    }
  }
  function dashboard() {
    lifecycle++;
    $("loginShell").classList.add("hidden");
    $("dashboardShell").classList.remove("hidden");
    return Promise.all([loadSettings(),loadRecords(),loadToday(),CheckinMembers.load()]);
  }
  $("loginForm").addEventListener("submit",async e => {
    e.preventDefault();
    const btn = $("loginSubmitBtn"); btn.disabled = true;
    try { await CheckinDB.adminLogin($("adminEmail").value,$("adminPassword").value); $("adminPassword").value = ""; await dashboard(); }
    catch(e) { showLogin(e.message || "管理员登录失败"); }
    finally { btn.disabled = !CheckinDB.isCloudMode(); }
  });
  $("logoutBtn").addEventListener("click",() => {CheckinDB.adminLogout();showLogin();});
  $("cfgRadius").addEventListener("input",() => {
    const radius = Number($("cfgRadius").value);
    if (radius >= 10 && radius <= 5000) map?.setRadius(radius);
  });
  $("useMyLocationBtn").addEventListener("click",async () => {
    const btn = $("useMyLocationBtn"), generation = lifecycle;
    btn.disabled = true;
    try {
      const pos = await CheckinGeo.getBestPosition({maxAccuracy:50});
      if (generation === lifecycle) coordinates(pos.coords.latitude,pos.coords.longitude,true);
    } catch(e) { if (generation === lifecycle) toast(CheckinGeo.formatGeoErrorMessage(e)); }
    finally { btn.disabled = false; }
  });
  $("settingsForm").addEventListener("submit",async e => {
    e.preventDefault();
    const btn = $("saveSettingsBtn"), generation = lifecycle;
    btn.disabled = true;
    try {
      const s = await CheckinDB.saveSettings({locationName:$("cfgLocationName").value,
        targetLat:$("cfgLat").value,targetLng:$("cfgLng").value,radiusMeters:$("cfgRadius").value});
      if (generation === lifecycle) {
        rule(s); map?.setWgsCenter(s.targetLat,s.targetLng,s.radiusMeters); toast("签到点已确认");
      }
    } catch(e) { if (generation === lifecycle && !authError(e)) toast(e.message); }
    finally { btn.disabled = false; }
  });
  for (const id of ["filterName","filterDateFrom","filterDateTo"]) $(id).addEventListener("input",() => {
    clearTimeout(filterTimer); request?.abort();
    records=[]; ready=false; paint();
    filterTimer = setTimeout(loadRecords,300);
  });
  $("filterTodayBtn").addEventListener("click",() => {
    clearTimeout(filterTimer); $("filterDateFrom").value = $("filterDateTo").value = dateKey(); loadRecords();
  });
  $("filterResetBtn").addEventListener("click",() => {
    clearTimeout(filterTimer); $("filterDateFrom").value = $("filterDateTo").value = $("filterName").value = ""; loadRecords();
  });
  $("prevRecordsBtn").addEventListener("click",() => {page--;paint();});
  $("nextRecordsBtn").addEventListener("click",() => {page++;paint();});
  $("refreshBtn").addEventListener("click",() => {clearTimeout(filterTimer);return Promise.all([loadSettings(),loadRecords(),loadToday()]);});
  window.addEventListener("checkin:adjusted", e => {
    clearTimeout(filterTimer);
    $("filterDateFrom").value=$("filterDateTo").value=e.detail.date;
    $("filterName").value="";
    Promise.all([loadRecords(),loadToday()]);
  });
  $("exportExcelBtn").addEventListener("click",() => {
    if (!ready || !records.length) return;
    const columns = ["序号","姓名","考勤日期（北京）","实际记录时间（北京）","签到地点","方式","补签原因"].map((header,i) => ({header,width:[8,22,22,28,36,18,42][i]}));
    ExcelExporter.exportToXlsx({filename:"签到汇总_"+dateKey()+".xlsx",sheetName:"签到记录",columns,
      rows:records.map((r,i) => [i+1,r.user_name || "",r.checkin_date || dateKey(r.created_at),
        dateKey(r.created_at)+" "+time(r.created_at),r.location_name || "",r.verify_method || "",r.adjustment_reason || ""])});
  });
  if (CheckinDB.getAdminSession()) dashboard();
  else showLogin(CheckinDB.isCloudMode() ? "" : "管理服务尚未配置");
})();
