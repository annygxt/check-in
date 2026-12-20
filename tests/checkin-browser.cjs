// Optional Chromium smoke run: install playwright-core, set CHROMIUM_PATH if needed.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {chromium}=require("playwright-core");
const fs=require("node:fs/promises");
const http=require("node:http");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
test("Chromium: user signs in, checks in, retries safely; admin can export",async()=>{
 const server=http.createServer(async(req,res)=>{
  const file=path.resolve(root,"."+req.url.split("?")[0]);
  if (!file.startsWith(root+path.sep)) {res.writeHead(404).end();return;}
  try{
   const ext=path.extname(file);
   const types={".html":"text/html",".js":"application/javascript",".css":"text/css",".json":"application/json",".svg":"image/svg+xml",".png":"image/png"};
   res.setHeader("Content-Type",types[ext]||"application/octet-stream");
   res.end(await fs.readFile(file));
  }catch{res.writeHead(404).end();}
 });
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const host="http://127.0.0.1:"+server.address().port;
 let browser;
 try {
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",headless:true});
  const ctx=await browser.newContext({acceptDownloads:true,serviceWorkers:"block",geolocation:{latitude:35,longitude:135,accuracy:8},permissions:["geolocation"]});
  let signed=false,calls=0,manual=null;
  const record={id:"00000000-0000-4000-8000-000000000001",user_name:"示例甲",location_name:"测试门厅",created_at:"2026-12-20T07:34:00.000Z",checkin_date:"2026-12-20"};
  await ctx.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(url.origin===host) {
    if(url.pathname==="/js/config.js") return route.fulfill({contentType:"application/javascript",body:
       'window.APP_CONFIG={SUPABASE_URL:"https://stage.example.invalid",SUPABASE_ANON_KEY:"test"}'});
    return route.continue();
   }
   if(url.hostname!=="stage.example.invalid") return route.abort();
   const headers={"access-control-allow-origin":host,"access-control-allow-headers":"apikey,authorization,content-type","access-control-allow-methods":"GET,POST,OPTIONS"};
   if(route.request().method()==="OPTIONS") return route.fulfill({status:204,headers});
   const body=route.request().postDataJSON();
   const send=json=>route.fulfill({status:200,json,headers});
   if(url.pathname==="/auth/v1/token") return send({access_token:"dev-token",expires_in:3600,
      user:{app_metadata:body.email.startsWith("admin")?{is_admin:true}:{checkin_name:"示例甲",checkin_username:"示例甲"}}});
   if(url.pathname.endsWith("/bind_checkin_device")) return send({status:"bound"});
   if(url.pathname.endsWith("/admin_checkin_members")) return send(body.p_after?[]:[
      {id:"00000000-0000-4000-8000-000000000002",username:"漏签乙",display_name:"测试乙",device_state:"unbound"}
   ]);
   if(url.pathname.endsWith("/admin_manual_checkin")) {
     assert.deepEqual(body,{p_member:"00000000-0000-4000-8000-000000000002",
       p_day:"2026-01-02",p_reason:"已核实出勤"});
     manual={id:body.p_member,user_name:"测试乙",checkin_date:body.p_day,created_at:"2026-12-20T08:00:00Z",verify_method:"管理员补签",adjustment_reason:body.p_reason};
     return send({status:"added"});
   }
   if(url.pathname.endsWith("/checkin_status")) return send({already_signed:signed});
   if(url.pathname.endsWith("/submit_checkin")) {calls++; signed=true;return send({status:"signed",...record});}
   if(url.pathname.endsWith("/admin_checkin_page")) return send(body.p_before_id?[]:body.p_from==="2026-01-02"?(manual?[manual]:[]):[record]);
   if(url.pathname.endsWith("/checkin_settings")) return send([{location_name:"测试门厅",target_lat:35,target_lng:135,radius_meters:100,confirmed:true}]);
   return route.fulfill({status:404,body:"Unexpected mock route"});
  });
  const page=await ctx.newPage();
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(host+"/index.html");
  await page.getByLabel("用户名",{exact:true}).fill("示例甲");
  await page.getByLabel("密码",{exact:true}).fill("fictional-password");
  await page.getByRole("button",{name:"登录并签到"}).click();
  await page.getByRole("heading",{name:"签到成功"}).waitFor({timeout:5000});
  await page.reload();
  await page.getByRole("heading",{name:"今日已签到"}).waitFor({timeout:5000});
  assert.equal(await page.locator("#okAddrRow").isVisible(),false);
  assert.equal(calls,1);
  await page.goto(host+"/admin.html");
  await page.locator("#adminEmail").fill("admin@example.invalid");
  await page.locator("#adminPassword").fill("fictional-password");
  await page.getByRole("button",{name:"登录",exact:true}).click();
  await page.getByText("示例甲",{exact:true}).waitFor({timeout:5000});
  await page.getByText("管理员补签",{exact:true}).click();
  await page.getByLabel("漏签成员").selectOption({label:"测试乙（漏签乙）"});
  await page.getByLabel("补签日期（北京时间）").fill("2026-01-02");
  await page.getByLabel("补签原因",{exact:true}).fill("已核实出勤");
  page.once("dialog",d=>d.accept());
  await page.getByRole("button",{name:"确认补签"}).click();
  await page.getByText("测试乙：2026-01-02 已补签。").waitFor({timeout:5000});
  await page.getByText("管理员补签：已核实出勤",{exact:true}).waitFor({timeout:5000});
  const [download]=await Promise.all([page.waitForEvent("download",{timeout:5000}),page.getByRole("button",{name:"导出 Excel"}).click()]);
  assert.match(download.suggestedFilename(),/\.xlsx$/);
  const exported=await fs.readFile(await download.path());
  assert.match(exported.toString(),/管理员补签/);
  assert.match(exported.toString(),/已核实出勤/);
  await page.getByRole("button",{name:"退出",exact:true}).click();
  await page.getByRole("heading",{name:"管理员登录"}).waitFor({timeout:5000});
  assert.equal(await page.locator("#recordsTbody tr").count(),0);
  assert.deepEqual(errors,[]);
 } finally { if(browser)await browser.close(); await new Promise(r=>server.close(r)); }
});
