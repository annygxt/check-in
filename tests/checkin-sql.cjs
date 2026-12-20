// Optional database regression: npm install --no-save --no-package-lock @electric-sql/pglite
// Then run: node --test tests/checkin-sql.cjs
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {PGlite}=require("@electric-sql/pglite");
const sql=fs.readFileSync(path.join(__dirname,"..","supabase_init.sql"),"utf8");
const a="00000000-0000-4000-8000-000000000001";
const admin="00000000-0000-4000-8000-000000000003";
const b="00000000-0000-4000-8000-000000000002";
test("migration, least privilege, location validation, identity and admin report",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key, raw_app_meta_data jsonb);
    create function auth.jwt() returns jsonb language sql stable as
    'select coalesce(nullif(current_setting(''request.jwt.claims'',true),''''),''{}'')::jsonb';
    create function auth.uid() returns uuid language sql stable as
    'select (auth.jwt()->>''sub'')::uuid';
    grant usage on schema auth to anon, authenticated;
  `);
  await db.query("insert into auth.users values($1,$2),($3,$4),($5,$6)",
    [a,{checkin_username:"member_a",checkin_name:"示例同名"},b,{checkin_username:"member_b",checkin_name:"示例同名"},admin,{is_admin:true}]);
  await db.exec(sql);
  await db.exec("insert into public.checkin_records(user_name,checkin_date) values ('旧记录', '2026-01-01')");
  await db.exec(sql);
  const one=async(q,p=[]) => (await db.query(q,p)).rows[0];
  assert.equal((await one("select count(*)::int as n from public.checkin_records where user_id is null")).n,1);
  const rights=await one(`select
    has_function_privilege('anon','public.checkin_status(text)','execute') as status,
    has_function_privilege('anon','public.submit_checkin(double precision,double precision,double precision,timestamptz,text)','execute') as submit,
    has_table_privilege('anon','public.checkin_records','insert') as anon_write,
    has_table_privilege('authenticated','public.checkin_records','insert') as member_write,
    has_table_privilege('anon','public.checkin_settings','select') as settings`);
  assert.deepEqual(rights,{status:false,submit:false,anon_write:false,member_write:false,settings:false});
  const identity=async(id,meta) => {
    await db.exec("set role authenticated");
    await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id,app_metadata:meta})]);
  };
  const firstDevice="a".repeat(64), secondDevice="b".repeat(64), newDevice="c".repeat(64), code="d".repeat(32);
  let device=firstDevice;
  const bind=async(token=firstDevice, transfer=null)=>
    (await one("select public.bind_checkin_device($1,$2) as outcome",[token,transfer])).outcome;
  const submit=async(lat=0,lng=0,accuracy=10)=> (await one(
    "select public.submit_checkin($1,$2,$3,now(),$4) as outcome",[lat,lng,accuracy,device])).outcome;
  const status=async()=> (await one("select public.checkin_status($1) as outcome",[device])).outcome;
  await identity(a,{checkin_name:"示例同名",checkin_username:"member_a"});
  assert.deepEqual(await status(),{status:"device_required"});
  assert.deepEqual(await bind(),{status:"bound"});
  assert.deepEqual(await bind(secondDevice),{status:"other_device"});
  assert.deepEqual(await status(),{already_signed:false});
  assert.deepEqual(await submit(),{status:"not_configured"});
  await identity(admin,{is_admin:true});
  await db.exec("insert into public.checkin_settings (id,location_name,target_lat,target_lng,radius_meters,confirmed) values (1,'虚构签到点',0,0,100,true)");
  await identity(a,{checkin_name:"示例同名",checkin_username:"member_a"});
  assert.equal((await submit(0.003)).status,"outside");
  assert.equal((await submit(0.00085)).status,"position_uncertain");
  assert.equal((await submit(0,0,101)).status,"position_uncertain");
  const signed=await submit();
  assert.equal(signed.status,"signed");
  assert.equal(signed.location_name,"虚构签到点");
  assert.deepEqual(await status(),{already_signed:true});
  assert.deepEqual(await submit(),{status:"already_signed"});
  await identity(b,{checkin_name:"示例同名",checkin_username:"member_b"});
  assert.deepEqual(await bind(),{status:"device_taken"});
  assert.deepEqual(await bind(secondDevice),{status:"bound"});
  device=secondDevice;
  assert.deepEqual(await status(),{already_signed:false});
  assert.equal((await submit()).status,"signed");
  assert.equal((await one("select count(*)::int as n from public.admin_checkin_page(null,null,null,null,null,null,200)")).n,0);
  await identity(admin,{is_admin:true});
  const page=(await db.query("select id, checkin_date::text, created_at::text from public.admin_checkin_page(null,null,'示例',null,null,null,1)")).rows;
  assert.equal(page.length,1);
  const next=(await db.query("select * from public.admin_checkin_page(null,null,'示例',$1,$2,$3,1)",
    [page[0].checkin_date,page[0].created_at,page[0].id])).rows;
  assert.equal(next.length,1);
  assert.notEqual(next[0].id,page[0].id);
  assert.equal((await one("select count(*)::int as n from public.checkin_records where user_id is not null and lat is null and lng is null and user_address=''")).n,2);
  const roster=await db.query("select * from public.admin_checkin_members()");
  assert.equal(roster.rows.length,2);
  assert.equal((await one("select public.admin_reset_checkin_device($1,$2) as outcome",[a,code])).outcome.status,"pending");
  await identity(a,{checkin_name:"示例同名",checkin_username:"member_a"});
  device=firstDevice;
  assert.deepEqual(await submit(),{status:"device_required"});
  assert.deepEqual(await bind(newDevice),{status:"transfer_required"});
  assert.deepEqual(await bind(newDevice,code),{status:"bound"});
  assert.deepEqual(await bind(firstDevice,code),{status:"other_device"});
  device=newDevice;
  assert.deepEqual(await submit(),{status:"already_signed"});
  const days=await one(`select
     ((now() at time zone 'Asia/Shanghai')::date-1)::text as yesterday,
     (now() at time zone 'Asia/Shanghai')::date::text as today,
     ((now() at time zone 'Asia/Shanghai')::date+1)::text as tomorrow`);
  const correction=async(member,day,reason) => (await one("select public.admin_manual_checkin($1,$2,$3) as result",[member,day,reason])).result;
  assert.equal((await one("select has_function_privilege('anon','public.admin_manual_checkin(uuid,date,text)','execute') as can_call")).can_call,false);
  await assert.rejects(correction(a,days.yesterday,"已核实出勤"), e=>e.code==="42501");
  await identity(admin,{is_admin:true});
  assert.deepEqual(await correction(a,days.tomorrow,"已核实出勤"),{status:"invalid_date"});
  assert.deepEqual(await correction(a,days.yesterday,"   "),{status:"invalid_reason"});
  assert.deepEqual(await correction(admin,days.yesterday,"已核实出勤"),{status:"invalid_member"});
  assert.deepEqual(await correction(a,days.today,"已有正常签到"),{status:"already_signed"});
  assert.deepEqual(await correction(a,days.yesterday,"  已核实出勤  "),{status:"added"});
  assert.deepEqual(await correction(a,days.yesterday,"再次补签"),{status:"already_signed"});
  const record=await one("select id,verify_method,adjustment_reason,location_name from public.admin_checkin_page($1,$1,null,null,null,null,100)",[days.yesterday]);
  assert.equal(record.verify_method,"管理员补签");
  assert.equal(record.adjustment_reason,"已核实出勤");
  assert.equal(record.location_name,"");
  assert.equal((await one("select has_table_privilege('authenticated','public.checkin_manual_audit','delete') as can_delete")).can_delete,false);
  await db.query("delete from public.checkin_records where id=$1",[record.id]);
  await db.exec("reset role");
  assert.deepEqual(await one("select actor_id,member_id,reason from public.checkin_manual_audit where record_id=$1",[record.id]),
    {actor_id:admin,member_id:a,reason:"已核实出勤"});
 } finally { await db.close(); }
});
