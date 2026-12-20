import { normalizeCheckinUsername, checkinAlias } from "../_shared/identity.mjs";

const url = Deno.env.get("SUPABASE_URL") || "";
const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const allowed = new Set((Deno.env.get("CHECKIN_APP_ORIGINS") || "").split(",").map(s=>s.trim()).filter(Boolean));
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

Deno.serve(async req => {
  const origin = req.headers.get("origin") || "";
  const cors = {
    "Access-Control-Allow-Origin": allowed.has(origin) ? origin : "null",
    "Access-Control-Allow-Headers":"authorization, apikey, content-type",
    "Access-Control-Allow-Methods":"POST, OPTIONS",
    "Cache-Control":"no-store", "Vary":"Origin"
  };
  const send = (status: number, message: string) => new Response(JSON.stringify({message}),{
    status, headers:{...cors,"Content-Type":"application/json"}
  });
  if (!allowed.has(origin)) return send(403,"此来源未获授权");
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers:cors});
  if (req.method !== "POST") return send(405,"不支持此操作");
  if (!url || !anon || !service) return send(503,"成员管理服务尚未配置");
  const token = req.headers.get("authorization") || "";
  if (!/^Bearer [^\s]+$/.test(token)) return send(401,"请重新登录");
  const adminHeaders = {apikey:service,Authorization:"Bearer "+service,"Content-Type":"application/json"};
  try {
    // Check the current Auth user server-side; never trust a role from request JSON or unverified JWT text.
    const me = await fetch(url+"/auth/v1/user",{headers:{apikey:anon,Authorization:token},signal:AbortSignal.timeout(8000)});
    if (!me.ok) return send(me.status === 401 || me.status === 403 ? 401 : 502,"无法确认管理员身份");
    const caller = await me.json();
    if (caller.is_anonymous || caller.app_metadata?.is_admin !== true) return send(403,"仅管理员可操作");
    const raw = await req.text();
    if (raw.length > 4096) return send(413,"请求过长");
    let data;
    try { data = JSON.parse(raw); } catch { return send(400,"请求格式无效"); }
    if (!data || !["create","reset_password"].includes(data.action)) return send(400,"未知操作");
    if (typeof data.password !== "string" || data.password.length<12 || new TextEncoder().encode(data.password).length>72) {
      return send(400,"密码至少 12 个字符，且不能超过 72 字节");
    }
    if (data.action === "create") {
      let username: string;
      try { username=normalizeCheckinUsername(data.username); } catch (e) {return send(400,(e as Error).message);}
      const name = typeof data.displayName === "string" ? data.displayName.trim() : "";
      if (!name || [...name].length>60 || /[\p{Cc}\p{Cf}]/u.test(name)) return send(400,"请填写有效的成员姓名");
      const res=await fetch(url+"/auth/v1/admin/users",{
        method:"POST",headers:adminHeaders,signal:AbortSignal.timeout(8000),
        body:JSON.stringify({email:await checkinAlias(username),email_confirm:true,password:data.password,
          app_metadata:{checkin_username:username,checkin_name:name,is_admin:false}})
      });
      if (!res.ok) {
        const err=await res.json().catch(()=>({}));
        if (res.status === 422 && ["email_exists","user_already_exists"].includes(err.error_code ?? err.code))
          return send(409,"用户名已存在");
        return send(res.status>=500?502:400,res.status===429?"操作太频繁，请稍后再试":"未能新增成员，请检查用户名和密码要求");
      }
      return send(201,"成员已新增");
    }

    if (typeof data.memberId !== "string" || !uuid.test(data.memberId)) return send(400,"成员标识无效");
    const path=url+"/auth/v1/admin/users/"+data.memberId;
    const check=await fetch(path,{headers:adminHeaders,signal:AbortSignal.timeout(8000)});
    if (!check.ok) return send(check.status===404?404:502,"无法确认成员");
    const target=await check.json();
    if (target.is_anonymous || target.app_metadata?.is_admin === true || !target.app_metadata?.checkin_username) {
      return send(403,"这里只能重置普通签到成员");
    }
    const res=await fetch(path,{
      method:"PUT",headers:adminHeaders,signal:AbortSignal.timeout(8000),body:JSON.stringify({password:data.password})
    });
    return res.ok ? send(200,"成员密码已重置") : send(res.status>=500?502:400,"密码重置未完成");
  } catch {
    return send(502,"成员管理请求未完成，请先刷新名单再操作");
  }
});
