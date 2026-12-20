const {test}=require("node:test");
const assert=require("node:assert/strict");
const {stripTypeScriptTypes}=require("node:module");
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
const read=p=>fs.readFileSync(path.join(root,p),"utf8");
const origin="https://test.example.invalid";
const id="00000000-0000-4000-8000-000000000001";
async function edge(fakeFetch) {
  const shared=await import("../supabase/functions/_shared/identity.mjs");
  let handler;
  const deno={env:{get:key=>({SUPABASE_URL:"https://auth.example.invalid",SUPABASE_ANON_KEY:"public-key",
     SUPABASE_SERVICE_ROLE_KEY:"server-only",CHECKIN_APP_ORIGINS:origin})[key]},serve:fn=>{handler=fn;}};
  const code=stripTypeScriptTypes(read("supabase/functions/checkin-members/index.ts").replace(/^import .*?;\n/m,""));
  new Function("Deno","fetch","normalizeCheckinUsername","checkinAlias",code)(deno,fakeFetch,shared.normalizeCheckinUsername,shared.checkinAlias);
  return handler;
}
const req=(body,orig=origin,authorization="Bearer verified-test")=>new Request(origin+"/member-api",{
  method:"POST",headers:{origin:orig,authorization,"Content-Type":"application/json"},body:JSON.stringify(body)
});
test("only an authenticated administrator may provision username accounts; no email is sent",async()=>{
  let role=false, created;
  const fn=await edge(async (url,opts)=>{
    if(url.endsWith("/auth/v1/user")) return Response.json({app_metadata:{is_admin:role}});
    assert.match(url,/\/auth\/v1\/admin\/users$/);
    assert.equal(opts.headers.Authorization,"Bearer server-only");
    created=JSON.parse(opts.body);
    return Response.json({id});
  });
  assert.equal((await fn(req({action:"create"}))).status,403);
  assert.equal(created,undefined);
  role=true;
  assert.equal((await fn(req({action:"create",username:"测试成员",displayName:"示例",password:"fake-only-password"}))).status,201);
  assert.match(created.email,/^u-[a-f0-9]{56}@checkin\.example\.com$/);
  assert.equal(created.email_confirm,true);
  assert.deepEqual(created.app_metadata,{checkin_username:"测试成员",checkin_name:"示例",is_admin:false});
  assert.equal((await fn(req({}, "https://different.example.invalid"))).status,403);
});
test("password reset cannot target an administrator",async()=>{
  let puts=0;
  const fn=await edge(async (url,opts)=>{
    if(url.endsWith("/auth/v1/user")) return Response.json({app_metadata:{is_admin:true}});
    if(opts.method==="PUT") { puts++; return Response.json({}); }
    return Response.json({app_metadata:{is_admin:true}});
  });
  assert.equal((await fn(req({action:"reset_password",memberId:id,password:"fake-only-password"}))).status,403);
  assert.equal(puts,0);
});
test("browser and Edge identity mapping use the same normalization and alias",async()=>{
  const shared=await import("../supabase/functions/_shared/identity.mjs");
  const window={};
  new Function("window",read("js/identity.js"))(window);
  for (const input of ["  测试甲  "," Ａｌｉｃｅ-1 "]) {
    const normalized=shared.normalizeCheckinUsername(input);
    assert.equal(window.CheckinIdentity.normalizeCheckinUsername(input),normalized);
    assert.equal(await window.CheckinIdentity.checkinAlias(normalized),await shared.checkinAlias(normalized));
  }
});
