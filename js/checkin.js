(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const views = ["nameSetupView", "transferView", "locatingView", "successView", "errorView"];
  let busy = false;
  function show(id, state) {
    for (const view of views) $(view).classList.toggle("hidden",view !== id);
    const card = $("checkinCard");
    card.classList.remove("state-success","state-error");
    if (state) card.classList.add(state);
  }
  function showLogin(message = "") {
    $("topUserBar").classList.add("hidden");
    $("userPassword").value = "";
    $("loginNotice").textContent = message;
    try {
      const locked = CheckinDB.boundUsername();
      $("userName").readOnly = Boolean(locked);
      if (locked) $("userName").value = locked;
    } catch (_) { $("loginNotice").textContent = "当前浏览器无法保存设备绑定，请使用普通窗口"; }
    $("loginSubmitBtn").disabled = !CheckinDB.isCloudMode();
    show("nameSetupView");
  }
  function success(session, result) {
    const dupe = result.status === "already_signed";
    $("okTitle").textContent = dupe ? "今日已签到" : "签到成功";
    $("okBadge").textContent = dupe ? "无需重复提交" : "已完成今日签到";
    $("okName").textContent = session.name;
    $("okAddrRow").classList.toggle("hidden", dupe);
    $("okTime").parentElement.classList.toggle("hidden", dupe);
    $("okAddr").textContent = dupe ? "" : (result.location_name || "");
    $("okTime").textContent = dupe || !result.created_at ? "" : new Date(result.created_at)
      .toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}) + "（北京时间）";
    show("successView","state-success");
  }
  async function checkin(transferCode) {
    if (busy) return;
    const session = CheckinDB.getUserSession();
    if (!session) { showLogin(CheckinDB.isCloudMode() ? "" : "签到服务尚未配置"); return; }
    busy = true;
    $("changeNameBtn").disabled = true;
    $("topUserBar").classList.remove("hidden");
    $("currentUserNameText").textContent = session.name;
    show("locatingView");
    try {
      const binding = await CheckinDB.bindDevice(transferCode);
      if (binding?.status === "transfer_required") {
        $("transferNotice").textContent = transferCode ? "换机码不正确，请核对后再试。" : "请输入管理员给你的一次性换机码。";
        show("transferView");
        return;
      }
      if (binding?.status === "transfer_expired") throw new Error("换机码已过期，请联系管理员重新生成");
      if (binding?.status === "other_device") throw new Error("此账号已绑定另一台设备，请联系管理员解绑");
      if (binding?.status === "device_taken") throw new Error("此浏览器已绑定其他成员，不能切换账号");
      if (binding?.status !== "bound") throw new Error("未能完成设备绑定，请重试");
      const state = await CheckinDB.checkStatus();
      if (state?.status === "device_required") throw new Error("设备绑定已变更，请联系管理员");
      if (state?.already_signed === true) { success(session,{status:"already_signed"}); return; }
      if (state?.already_signed !== false) throw new Error("暂时无法确认签到状态");
      const pos = await CheckinGeo.getBestPosition();
      const result = await CheckinDB.submit(pos);
      if (result?.status === "signed" || result?.status === "already_signed") { success(session,result); return; }
      const messages = {
        outside:"你不在签到范围内，请到签到地点后重试。",
        position_uncertain:"当前位置接近边界或定位不够准，请移到开阔处重试。",
        not_configured:"管理员尚未确认签到地点，请联系管理员。",
        not_enrolled:"该账号尚未加入签到名单，请联系管理员。",
        device_required:"设备绑定已变更，请联系管理员。"
      };
      throw new Error(messages[result?.status] || "服务器没有确认签到，请重试");
    } catch (err) {
      if (err.status === 401) { showLogin("登录已过期，请重新登录"); return; }
      $("errTitle").textContent = "未完成签到";
      $("errUserAddr").textContent = err.code ? CheckinGeo.formatGeoErrorMessage(err) :
        err.name === "AbortError" ? "连接超时，请重试" : (err.message || "请重试");
      show("errorView","state-error");
    } finally { busy = false; $("changeNameBtn").disabled = false; }
  }
  $("nameForm").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = $("loginSubmitBtn");
    btn.disabled = true;
    $("loginNotice").textContent = "";
    try {
      await CheckinDB.userLogin($("userName").value,$("userPassword").value);
      $("userPassword").value = "";
      await checkin();
    } catch (err) { showLogin(err.message || "登录失败"); }
    finally { btn.disabled = !CheckinDB.isCloudMode(); }
  });
  $("changeNameBtn").addEventListener("click", () => {
    CheckinDB.userLogout();
    showLogin();
  });
  $("retryBtn").addEventListener("click",() => checkin());
  $("transferForm").addEventListener("submit", e => {
    e.preventDefault();
    const code = $("transferCode").value.trim().toLowerCase();
    $("transferCode").value = "";
    if (!/^[0-9a-f]{32}$/.test(code)) {
      $("transferNotice").textContent = "请粘贴完整的 32 位换机码。";
      return;
    }
    checkin(code);
  });
  let installEvent;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvent=e; });
  $("installAppBtn").addEventListener("click", async () => {
    if (installEvent) { await installEvent.prompt(); installEvent=undefined; }
    else $("installTip").classList.toggle("hidden");
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  checkin();
})();
