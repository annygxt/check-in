// Optional database regression: npm install --no-save --no-package-lock @electric-sql/pglite
// Then run: node --test tests/checkin-sql.cjs
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {PGlite}=require("@electric-sql/pglite");
const sql=fs.readFileSync(path.join(__dirname,"..","supabase_init.sql"),"utf8");
const a="00000000-0000-4000-8000-000000000001";
const b="00000000-0000-4000-8000-000000000002";
test("migration, least privilege, location validation, identity and admin report",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as
    'select coalesce(nullif(current_setting(''request.jwt.claims'',true),''''),''{}'')::jsonb';
    create function auth.uid() returns uuid language sql stable as
    'select (auth.jwt()->>''sub'')::uuid';
    grant usage on schema auth to anon, authenticated;
  `);
  await db.exec(sql);
  await db.exec("insert into public.checkin_records(user_name,checkin_date) values ('旧记录', '2026-01-01')");
  await db.exec(sql);
  const one=async(q,p=[]) => (await db.query(q,p)).rows[0];
  assert.equal((await one("select count(*)::int as n from public.checkin_records where user_id is null")).n,1);
  const rights=await one(`select
    has_function_privilege('anon','public.checkin_status()','execute') as status,
    has_function_privilege('anon','public.submit_checkin(double precision,double precision,double precision,timestamptz)','execute') as submit,
    has_table_privilege('anon','public.checkin_records','insert') as anon_write,
    has_table_privilege('authenticated','public.checkin_records','insert') as member_write,
    has_table_privilege('anon','public.checkin_settings','select') as settings`);
  assert.deepEqual(rights,{status:false,submit:false,anon_write:false,member_write:false,settings:false});
  const identity=async(id,meta) => {
    await db.exec("set role authenticated");
    await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id,app_metadata:meta})]);
  };
  const submit=async(lat=0,lng=0,accuracy=10)=> (await one(
    "select public.submit_checkin($1,$2,$3,now()) as outcome",[lat,lng,accuracy])).outcome;
  const status=async()=> (await one("select public.checkin_status() as outcome")).outcome;
  await identity(a,{checkin_name:"示例同名"});
  assert.deepEqual(await status(),{already_signed:false});
  assert.deepEqual(await submit(),{status:"not_configured"});
  await identity(a,{is_admin:true,checkin_name:"示例同名"});
  await db.exec("insert into public.checkin_settings (id,location_name,target_lat,target_lng,radius_meters,confirmed) values (1,'虚构签到点',0,0,100,true)");
  await identity(a,{checkin_name:"示例同名"});
  assert.equal((await submit(0.003)).status,"outside");
  assert.equal((await submit(0.00085)).status,"position_uncertain");
  assert.equal((await submit(0,0,101)).status,"position_uncertain");
  const signed=await submit();
  assert.equal(signed.status,"signed");
  assert.equal(signed.location_name,"虚构签到点");
  assert.deepEqual(await status(),{already_signed:true});
  assert.deepEqual(await submit(),{status:"already_signed"});
  await identity(b,{checkin_name:"示例同名"});
  assert.deepEqual(await status(),{already_signed:false});
  assert.equal((await submit()).status,"signed");
  assert.equal((await one("select count(*)::int as n from public.admin_checkin_page(null,null,null,null,null,null,200)")).n,0);
  await identity(a,{is_admin:true});
  const page=(await db.query("select id, checkin_date::text, created_at::text from public.admin_checkin_page(null,null,'示例',null,null,null,1)")).rows;
  assert.equal(page.length,1);
  const next=(await db.query("select * from public.admin_checkin_page(null,null,'示例',$1,$2,$3,1)",
    [page[0].checkin_date,page[0].created_at,page[0].id])).rows;
  assert.equal(next.length,1);
  assert.notEqual(next[0].id,page[0].id);
  assert.equal((await one("select count(*)::int as n from public.checkin_records where user_id is not null and lat is null and lng is null and user_address=''")).n,2);
 } finally { await db.close(); }
});
