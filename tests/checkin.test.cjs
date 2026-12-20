const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const read = name => fs.readFileSync(path.join(__dirname,"..",name),"utf8");
function db(fetch) {
  const map = new Map();
  const context = {
    window:{APP_CONFIG:{SUPABASE_URL:"https://staging.example.invalid",SUPABASE_ANON_KEY:"fake-publishable"}},
    sessionStorage:{getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},
    localStorage:{getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)},
    fetch, AbortController, setTimeout, clearTimeout, TextEncoder, crypto
  };
  vm.runInNewContext(read("js/identity.js"),context);
  vm.runInNewContext(read("js/db.js"),context);
  return context.window.CheckinDB;
}
const reply = (data, status=200) => ({ok:status<300,status,text:async()=>JSON.stringify(data)});
function auth(meta) {
  return reply({access_token:"test-user-token",expires_in:3600,user:{app_metadata:meta}});
}
test("development build is disconnected", () => {
  const window = {};
  vm.runInNewContext(read("js/config.js"), {window});
  assert.equal(window.APP_CONFIG.SUPABASE_URL,"");
  assert.equal(window.APP_CONFIG.SUPABASE_ANON_KEY,"");
});
test("business date follows Beijing midnight", () => {
  const d=db(()=>{throw Error("unexpected request");});
  assert.equal(d.getLocalDateKey("2026-12-20T15:59:59Z"),"2026-12-20");
  assert.equal(d.getLocalDateKey("2026-12-20T16:00:00Z"),"2026-12-21");
});
test("sign-in and submit use the correct authentication and only the position sample", async () => {
  let sent;
  const d=db(async (url,opts)=>{
    if(url.includes("/auth/")) {
      assert.equal(opts.headers.apikey,"fake-publishable");
      assert.equal(opts.headers.Authorization,undefined);
      return auth({checkin_name:"示例用户",checkin_username:"示例用户"});
    }
    assert.match(url,/rpc\/submit_checkin$/); sent=opts;
    return reply({status:"signed",location_name:"测试签到点"});
  });
  await d.userLogin("示例用户","test-password");
  const result=await d.submit({timestamp:1,coords:{latitude:35,longitude:135,accuracy:20}});
  assert.equal(result.status,"signed");
  assert.equal(sent.headers.Authorization,"Bearer test-user-token");
  assert.deepEqual(Object.keys(JSON.parse(sent.body)).sort(),["p_accuracy","p_device_token","p_lat","p_lng","p_observed_at"]);
});
test("member username stays locked after logout and transfer codes are only sent to binding RPC", async () => {
  let bindCalls = 0;
  const d=db(async (url,opts)=>{
    const body=JSON.parse(opts.body);
    if(url.includes("/auth/")) {
      assert.match(body.email,/^u-[0-9a-f]{56}@checkin\.example\.com$/);
      return auth({checkin_username:"测试甲",checkin_name:"测试甲"});
    }
    assert.match(url,/bind_checkin_device$/);
    assert.match(body.p_device_token,/^[0-9a-f]{64}$/);
    bindCalls++;
    if (bindCalls===1) { assert.equal(body.p_transfer_code,null);return reply({status:"transfer_required"}); }
    assert.equal(body.p_transfer_code,"f".repeat(32));return reply({status:"bound"});
  });
  await d.userLogin("测试甲","test-password");
  assert.equal((await d.bindDevice()).status,"transfer_required");
  assert.equal((await d.bindDevice("f".repeat(32))).status,"bound");
  d.userLogout();
  assert.equal(d.boundUsername(),"测试甲");
  await assert.rejects(d.userLogin("测试乙","different-password"),/已绑定/);
});
test("non-admin cannot enter the admin dashboard", async () => {
  const d=db(async()=>auth({checkin_name:"示例用户"}));
  await assert.rejects(d.adminLogin("x@example.invalid","test-password"),/管理员/);
  assert.equal(d.getAdminSession(),null);
});
test("config errors never silently turn into a default site", async () => {
  const d=db(async url=>url.includes("/auth/") ? auth({is_admin:true}) : reply({},503));
  await d.adminLogin("x@example.invalid","test-password");
  await assert.rejects(d.getSettings(),/请求失败/);
});
test("admin query carries filters through every page, including small pages", async () => {
  let calls=0;
  const d=db(async (url,opts)=>{
    if(url.includes("/auth/")) return auth({is_admin:true});
    const b=JSON.parse(opts.body);
    assert.deepEqual([b.p_from,b.p_to,b.p_name],["2026-12-20","2026-12-22","示例"]);
    assert.equal(b.p_before_id,calls === 0 ? null : String(calls));
    calls++;
    return reply(calls<=2 ? [{id:String(calls),created_at:"2026-12-20T10:00:00Z",checkin_date:"2026-12-20"}] : []);
  });
  await d.adminLogin("x@example.invalid","test-password");
  const result=await d.listRecords({from:"2026-12-20",to:"2026-12-22",name:"示例"});
  assert.equal(result.length,2);
  assert.equal(calls,3);
});
function geo() {
  const callbacks = {}, timers = new Map();
  let seq=0;
  const window={};
  vm.runInNewContext(read("js/geo.js"),{
    window,navigator:{geolocation:{
      watchPosition:(ok,err)=>{callbacks.watch=ok; callbacks.error=err; return 1;},
      getCurrentPosition:(ok,err,opts)=>{callbacks.low=ok;callbacks.opts=opts;},
      clearWatch:()=>{}
    }},setTimeout:(fn,ms)=>{timers.set(++seq,{fn,ms}); return seq;},clearTimeout:id=>timers.delete(id)
  });
  return {geo:window.CheckinGeo,callbacks,run:ms=>[...timers.values()].find(x=>x.ms===ms).fn()};
}
const position = (accuracy, age=0) => ({timestamp:Date.now()-age,coords:{latitude:35,longitude:135,accuracy}});
test("coarse fallback does not settle before a fresh accuracy fix", async () => {
  const g=geo(); const pending=g.geo.getBestPosition();
  g.run(3500); assert.equal(g.callbacks.opts.maximumAge,15000);
  g.callbacks.low(position(180)); g.callbacks.watch(position(15));
  assert.equal((await pending).coords.accuracy,15);
});
test("stale cached positions and an overly coarse fix are not accepted", async () => {
  const g=geo(); const pending=g.geo.getBestPosition();
  g.run(3500); g.callbacks.low(position(8,180000)); g.callbacks.watch(position(160));
  g.run(12000);
  await assert.rejects(pending,e=>e.code===4);
});
test("service worker does not intercept admin, config, or third-party pages", () => {
  const listeners={};
  vm.runInNewContext(read("sw.js"),{
    self:{registration:{scope:"https://site.example/check-in/"},addEventListener:(k,fn)=>listeners[k]=fn},URL,Set
  });
  for(const u of ["https://site.example/check-in/admin.html","https://site.example/check-in/js/config.js",
                  "https://elsewhere.example/check-in/index.html"]) {
    listeners.fetch({request:{method:"GET",url:u},respondWith:()=>assert.fail("cached non-static route")});
  }
});
test("Excel labels stay plain escaped inline strings inside the generated zip", async () => {
  let blob, filename;
  const document={body:{appendChild(){},removeChild(){}},createElement:()=>({click(){filename=this.download;}})};
  const window={};
  vm.runInNewContext(read("js/excel.js"),{window,document,Blob,TextEncoder,Date,setTimeout:()=>0,
    URL:{createObjectURL(b){blob=b;return "blob:test";},revokeObjectURL(){}}});
  window.ExcelExporter.exportToXlsx({filename:"测试",columns:[{header:"姓名"}],rows:[["示例 & 示例"]]});
  assert.equal(filename,"测试.xlsx");
  const bytes=Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.readUInt32LE(),0x04034b50);
  assert.match(bytes.toString(),/t="inlineStr"/);
  assert.match(bytes.toString(),/示例 &amp; 示例/);
});
