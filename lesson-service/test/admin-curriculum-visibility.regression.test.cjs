const test = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
function load(file, stubs) {
  const filename = path.join(root, file);
  const result = ts.transpileModule(fs.readFileSync(filename,"utf8"), {fileName:filename, compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true},reportDiagnostics:true});
  assert.deepEqual(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
  const module={exports:{}};
  new Function("require","module","exports",result.outputText)(name=>{ if(Object.hasOwn(stubs,name))return stubs[name];throw Error("Unexpected module "+name); },module,module.exports);
  return module.exports;
}
const auth = load("shared/middleware/authorization.middleware.ts",{
  jsonwebtoken:{verify: token=>({userId:token,role:"admin"})}, // claims deliberately overstate privilege
  "../entities/user-service-entities/users/users.entities":{findOne:async ({where})=>where.id==="missing"?null:({id:where.id,role:where.id==="admin"?"admin":"user",isActive:true,isBlocked:where.id==="blocked",isVerified:true,refreshToken:"session"})},
  "../../config/config":{APP_JWT_SECRET:"fixture"},
  "./passwordSessionVersion":{isCurrentPasswordSession:()=>true}
});
const lessons={inactive:{id:"inactive",courseId:"journey",isActive:false},active:{id:"active",courseId:"journey",isActive:true},empty:{id:"empty",courseId:"journey",isActive:false}};
const fixtureRows=Array.from({length:35},(_,i)=>({id:"content-"+i,customText:"Draft "+i,files:[]}));
const entitlement=load("shared/subscription-gating/requireLessonEntitlement.ts",{
  "../entities/lesson-service-entities/course/course":{findByPk:async()=>({isActive:true})},
  "../entities/lesson-service-entities/lesson/lesson":{findByPk:async id=>lessons[id]},
  "./getUserEntitlement":{getUserEntitlement:async id=>({hasAccess:id==="paid"})},
  "./freePreview":{isFreePreviewLesson:()=>false}
});
function routes(flag) {
  const handlers=new Map();
  const router={};for(const method of ["get","post","put","patch","delete"])router[method]=(url,...chain)=>handlers.set(method+" "+url,chain);
  const controller=new Proxy({}, {get:(_,name)=>name==="getLessonWithContentsController"?(req,res)=>lessons[req.params.lessonId]?res.status(200).json({data:{lesson:lessons[req.params.lessonId],contents:req.params.lessonId==="inactive"?fixtureRows:[]}}):res.status(404).json({}):()=>{}});
  const multer=Object.assign(()=>({array:()=>()=>{}}),{memoryStorage:()=>({})});
  const before=process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE;
  process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE=String(flag);
  try{load("lesson-service/src/routes/lesson.route.ts",{express:{Router:()=>router},"../controllers/lesson.controller":controller,"../../../shared/middleware/authorization.middleware":auth,multer,"../../../shared/subscription-gating/requireLessonEntitlement":entitlement});}finally{if(before===undefined)delete process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE;else process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE=before;}
  return handlers;
}
const adminPath="get /admin/lesson-with-contents/:lessonId",learnerPath="get /lesson-with-contents/:lessonId";
async function request(flag,route,id,token) {
  const handlers=routes(flag).get(route);assert.ok(handlers);
  const req={params:{lessonId:id},headers:token?{authorization:"Bearer "+token}:{}};
  const response={code:200,headers:{},body:null,status(code){this.code=code;return this;},json(body){this.body=body;return this;},setHeader(k,v){this.headers[k]=v;}};
  async function run(i){if(i>=handlers.length)return;let pending;await handlers[i](req,response,()=>{pending=run(i+1);return pending;});await pending;}
  await run(0);return response;
}
test("ADMIN sees 35 inactive drafts including missing media, without activating lesson",async()=>{const r=await request(true,adminPath,"inactive","admin");assert.equal(r.code,200);assert.equal(r.body.data.contents.length,35);assert.ok(r.body.data.contents.every(b=>b.files.length===0));assert.equal(r.body.data.lesson.isActive,false);assert.equal(r.headers["Cache-Control"],"private, no-store");});
test("ADMIN endpoint remains role protected with enforcement on AND off",async()=>{for(const flag of [true,false])for(const token of ["paid","free","blocked","missing",undefined]){const r=await request(flag,adminPath,"inactive",token);assert.ok([401,403].includes(r.code));assert.equal(r.body?.data,undefined);}});
test("forged admin claim does not override database user role",async()=>{const r=await request(true,adminPath,"inactive","paid");assert.equal(r.code,401);});
test("learner route continues denying inactive curriculum to paid users and admins",async()=>{for(const token of ["paid","admin","free"]){const r=await request(true,learnerPath,"inactive",token);assert.equal(r.code,403);assert.equal(r.body.code,"CURRICULUM_UNAVAILABLE");}});
test("learner route preserves active entitlement behavior",async()=>{assert.equal((await request(true,learnerPath,"active","paid")).code,200);assert.equal((await request(true,learnerPath,"active","free")).body.code,"SUBSCRIPTION_REQUIRED");});
test("ADMIN distinguishes genuine empty result and missing lesson",async()=>{const empty=await request(true,adminPath,"empty","admin");assert.equal(empty.code,200);assert.deepEqual(empty.body.data.contents,[]);assert.equal((await request(true,adminPath,"missing","admin")).code,404);});
test("new endpoint is GET only and uses actual role middleware",()=>{const rs=routes(true);assert.equal(rs.get(adminPath)[0],auth.generalAuthFunction);assert.equal(rs.get(adminPath).length,4);assert.ok(![...rs.keys()].some(k=>k!=="get /admin/lesson-with-contents/:lessonId"&&k.includes("/admin/lesson-with-contents")));});
