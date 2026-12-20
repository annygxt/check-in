(() => {
  "use strict";
  const $=id=>document.getElementById(id);
  const labels={bound:"已绑定",unbound:"未绑定",pending:"等待换机",expired:"换机码过期"};
  let generation=0, target=null, hideTimer;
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
  function clear() {
    generation++;
    notice("");
    hideCode();
    closePasswordForm();
    $("addMemberForm").reset();
    $("memberRows").replaceChildren();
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
      if(requestId===generation) { $("memberRows").replaceChildren(); notice(e.message); }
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
  window.CheckinMembers={load,clear};
})();
