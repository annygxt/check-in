(() => {
  "use strict";
  const $=id=>document.getElementById(id);
  const labels={bound:"已绑定",unbound:"未绑定",pending:"等待换机",expired:"换机码过期"};
  let generation=0, target=null, hideTimer;
  const roster=new Map();
  function notice(msg) { $("membersNotice").textContent=msg; }
  function hideCode() {
    clearTimeout(hideTimer);
    $("transferSecret").classList.add("hidden");
    $("transferValue").value="";
  }
  function closePasswordForm() {
    target=null;
    $("resetPasswordForm").classList.add("hidden");
    $("replacementPassword").value="";
  }
  function clearManual() {
    roster.clear();
    const option=document.createElement("option");
    option.textContent="请选择成员"; option.value="";
    $("manualMember").replaceChildren(option);
    $("manualMember").disabled=true;
    $("submitManualCheckin").disabled=true;
  }
  function renderManualChoices(rows) {
    const selected=$("manualMember").value;
    clearManual();
    for (const member of rows) {
      roster.set(member.id,member);
      const option=document.createElement("option");
      option.value=member.id;
      option.textContent=member.display_name+"（"+member.username+"）";
      $("manualMember").appendChild(option);
    }
    if(roster.has(selected)) $("manualMember").value=selected;
    $("manualMember").disabled=rows.length===0;
    $("submitManualCheckin").disabled=rows.length===0;
    $("manualDate").max=CheckinDB.getLocalDateKey();
    if(!$("manualDate").value) $("manualDate").value=$("manualDate").max;
  }
  function clear() {
    generation++;
    notice("");
    hideCode();
    closePasswordForm();
    $("addMemberForm").reset();
    $("memberRows").replaceChildren();
    $("manualCheckinForm").reset();
    $("manualCheckinPanel").open=false;
    $("manualCheckinNotice").textContent="";
    clearManual();
  }
  function button(tr,name,action) {
    const td=document.createElement("td"), btn=document.createElement("button");
    btn.type="button"; btn.className="btn btn-outline"; btn.textContent=name;
    btn.addEventListener("click",()=>action(btn)); td.appendChild(btn); tr.appendChild(td);
  }
  async function load() {
    const requestId=++generation;
    if(!CheckinDB.getAdminSession())return;
    try {
      const rows=await CheckinDB.listMembers();
      if (requestId!==generation) return;
      const tbody=$("memberRows"); tbody.replaceChildren();
      renderManualChoices(rows);
      if (!rows.length) notice("暂无用户名成员。");
      for (const member of rows) {
        const tr=document.createElement("tr");
        for (const value of [member.username,member.display_name,labels[member.device_state]||"未知"]) {
          const td=document.createElement("td"); td.textContent=value; tr.appendChild(td);
        }
        button(tr,"解绑并发换机码",async btn=>{
          if (!confirm("确认解绑「"+member.display_name+"」？旧设备将不能继续签到。")) return;
          btn.disabled=true; hideCode();
          const op=generation;
          try {
            const v=await CheckinDB.resetDevice(member.id);
            if (op!==generation || !CheckinDB.getAdminSession()) return;
            $("transferValue").value=v.code;
            $("transferSecret").classList.remove("hidden");
            hideTimer=setTimeout(hideCode,30*60*1000);
            notice("已解绑。请把换机码单独给该成员；绑定成功后无法再次使用。");
            await load();
          } catch(e) { if(op===generation) notice(e.message); }
          finally { btn.disabled=false; }
        });
        button(tr,"重置密码",()=>{
          target=member;
          $("resetPasswordLabel").textContent="为「"+member.display_name+"」设置新的登录密码";
          $("resetPasswordForm").classList.remove("hidden");
          $("replacementPassword").focus();
        });
        tbody.appendChild(tr);
      }
    } catch(e) {
      if(requestId===generation) { $("memberRows").replaceChildren(); clearManual(); notice(e.message); }
    }
  }
  $("reloadMembers").addEventListener("click",()=>{notice("");load();});
  $("clearTransfer").addEventListener("click",hideCode);
  $("cancelPasswordReset").addEventListener("click",closePasswordForm);
  $("addMemberForm").addEventListener("submit",async e=>{
    e.preventDefault();
    const form=e.currentTarget, btn=form.querySelector("button"), op=generation;
    btn.disabled=true;notice("");
    try {
      await CheckinDB.memberAction({action:"create",username:$("memberUsername").value,
        displayName:$("memberDisplayName").value,password:$("newMemberPassword").value});
      if(op!==generation || !CheckinDB.getAdminSession()) return;
      form.reset();notice("成员已新增。请私下发放初始密码。");await load();
    } catch(err) {if(op===generation) notice(err.message);}
    finally {btn.disabled=false;}
  });
  $("resetPasswordForm").addEventListener("submit",async e=>{
    e.preventDefault();
    const member=target;
    if (!member || !confirm("确认重置「"+member.display_name+"」的密码？设备绑定不会自动变更。")) return;
    const btn=e.currentTarget.querySelector("button"), op=generation; btn.disabled=true;
    try {
      await CheckinDB.memberAction({action:"reset_password",memberId:member.id,password:$("replacementPassword").value});
      if(op===generation){notice("密码已重置。请私下发放新密码。");closePasswordForm();}
    } catch(err) {if(op===generation)notice(err.message);}
    finally{btn.disabled=false;}
  });
  $("manualCheckinForm").addEventListener("submit",async e=>{
    e.preventDefault();
    const member=roster.get($("manualMember").value);
    const date=$("manualDate").value, reason=$("manualReason").value.trim();
    const message=$("manualCheckinNotice");
    if(!member || !date || [...reason].length<3) {message.textContent="请选择成员和日期，并填写至少 3 个字的原因。";return;}
    if(!confirm("确认给「"+member.display_name+"」补签 "+date+"（北京时间）？此记录会标注为管理员补签。")) return;
    const btn=$("submitManualCheckin");
    const op=generation;
    btn.disabled=true;
    message.textContent="正在提交…";
    try {
      const result=await CheckinDB.manualCheckin(member.id,date,reason);
      if(op!==generation || !CheckinDB.getAdminSession())return;
      if(result?.status==="added") {
        message.textContent=member.display_name+"："+date+" 已补签。";
        $("manualReason").value="";
        window.dispatchEvent(new CustomEvent("checkin:adjusted",{detail:{date}}));
      } else {
        const errors={
          already_signed:"该成员当天已经有签到记录，没有重复补签。",
          legacy_review:"这一天有同名旧记录且未绑定账号，请先人工核对；未新增记录。",
          invalid_member:"成员不存在或不在签到名单，请刷新后重试。",
          invalid_date:"不能补签未来日期，请核对北京时间。",
          invalid_reason:"请填写 3–200 个字的简短原因，不要换行。"
        };
        message.textContent=errors[result?.status]||"未确认补签，请先刷新记录再重试。";
      }
    } catch(err) {if(op===generation) message.textContent=err.message;}
    finally {if(op===generation)btn.disabled=!roster.size;}
  });
  window.CheckinMembers={load,clear};
})();
