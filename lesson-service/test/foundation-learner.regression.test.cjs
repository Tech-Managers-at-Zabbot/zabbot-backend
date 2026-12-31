const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),ts=require("typescript");
const root=path.resolve(__dirname,"../..");
function load(file,stubs){const filename=path.join(root,file);const r=ts.transpileModule(fs.readFileSync(filename,"utf8"),{fileName:filename,compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true},reportDiagnostics:true});assert.deepEqual(r.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);const m={exports:{}};new Function("require","module","exports",r.outputText)(name=>{if(Object.hasOwn(stubs,name))return stubs[name];throw Error("Unexpected "+name);},m,m.exports);return m.exports;}
const free="2dfcd37e-364e-4490-a8ef-7e3b18caa6c6",premium="a8a8a8a8-1111-4111-8111-111111111111",inactive="a8a8a8a8-2222-4222-8222-222222222222",inactiveJourney="a8a8a8a8-3333-4333-8333-333333333333",missing="a8a8a8a8-4444-4444-8444-444444444444";
const lessons={[free]:{id:free,isActive:true,courseId:"active"},[premium]:{id:premium,isActive:true,courseId:"active"},[inactive]:{id:inactive,isActive:false,courseId:"active"},[inactiveJourney]:{id:inactiveJourney,isActive:true,courseId:"disabled"}};
let entitlementCalls=[],readCalls=[],queryCalls=[],queryResult=[],queryFails=false;
const freePreview=load("shared/subscription-gating/freePreview.ts",{});
const guard=load("shared/subscription-gating/requireLessonEntitlement.ts",{"../entities/lesson-service-entities/lesson/lesson":{findByPk:async id=>lessons[id]??null},"../entities/lesson-service-entities/course/course":{findByPk:async id=>({isActive:id==="active"})},"./getUserEntitlement":{getUserEntitlement:async id=>{entitlementCalls.push(id);if(id==="outage")throw Error("mock");return{hasAccess:id==="paid"};}},"./freePreview":freePreview}).requireLessonEntitlement;
const repo=load("lesson-service/src/repositories/foundation-learner.repository.ts",{"sequelize":{QueryTypes:{SELECT:"SELECT"}},"../../../config/databases":{users_service_db:{query:async(sql,options)=>{queryCalls.push({sql,options});return queryResult;}}}});
const auth=(req,res,next)=>{if(!req.identity){res.status(401).json({code:"LOGIN_REQUIRED"});return;}req.user={userId:req.identity,role:req.role};next();};
const controllerRepo={getLearnerFoundationVocabulary:async id=>{readCalls.push(id);if(queryFails)throw Error("mock");return repo.getLearnerFoundationVocabulary(id);},getLearnerBiteBreakdown:async(id,bite)=>{readCalls.push([id,bite]);if(queryFails)throw Error("mock");return repo.getLearnerBiteBreakdown(id,bite);}};
const routes=[];
load("lesson-service/src/routes/foundation-learner.route.ts",{"express":{Router:()=>({get:(...args)=>routes.push(args)})},"../../../shared/middleware/authorization.middleware":{generalAuthFunction:auth},"../../../shared/subscription-gating/requireLessonEntitlement":{requireLessonEntitlement:guard},"../repositories/foundation-learner.repository":controllerRepo});
async function request(id,identity,role="user",query={},contentId){let status=200,body,headers={},done=false;const r={params:{lessonId:id,...(contentId===undefined?{}:{contentId})},identity,role,query};const res={setHeader:(k,v)=>headers[k]=v,vary:v=>headers.Vary=v,status:n=>{status=n;return res;},json:v=>{body=v;done=true;return res;}};const handlers=routes[contentId===undefined?0:1].slice(1);async function invoke(i){if(done||i>=handlers.length)return;let nextPromise;await handlers[i](r,res,()=>{nextPromise=invoke(i+1);return nextPromise;});await nextPromise;}await invoke(0);return {status,body,headers};}
const reset=()=>{entitlementCalls=[];readCalls=[];queryCalls=[];queryResult=[];queryFails=false;};
test("new endpoint is GET-only, unconditional real guard, no-store even when denied",async()=>{assert.equal(routes.length,2);assert.equal(routes[0][0],"/:lessonId/foundation-vocabulary");assert.equal(routes[0][2],auth);assert.equal(routes[0][4],guard);const rootSource=fs.readFileSync(path.join(root,"lesson-service/src/routes/index.ts"),"utf8");assert.match(rootSource,/rootRouter.use\('\/lessons', foundationLearnerRouter\)/);reset();const result=await request(free,undefined);assert.equal(result.status,401);assert.equal(result.headers["Cache-Control"],"private, no-store");assert.deepEqual(readCalls,[]);});
test("free preview only exact active Step; paid may access active premium",async()=>{reset();assert.equal((await request(free,"free")).status,200);assert.equal((await request(premium,"free","user",{lessonId:free})).status,403);assert.equal((await request(premium,"expired")).status,403);assert.equal((await request(premium,"paid")).status,200);assert.deepEqual(readCalls,[free,premium]);assert.deepEqual(entitlementCalls,["free","expired","paid"]);});
test("inactive Step/Journey denied to admin and subscriber; valid admin can inspect active Step",async()=>{reset();assert.equal((await request(inactive,"paid")).status,403);assert.equal((await request(inactiveJourney,"admin","admin")).status,403);assert.equal((await request(premium,"admin","admin")).status,200);assert.deepEqual(readCalls,[premium]);assert.deepEqual(entitlementCalls,[]);});
test("malformed ID and nonexistent Step fail closed before repository; entitlement outage denies",async()=>{reset();assert.equal((await request("not-uuid","paid")).status,400);assert.equal((await request(missing,"paid")).status,404);assert.equal((await request(premium,"outage")).status,503);assert.deepEqual(readCalls,[]);});
test("projection is a scoped read with enabled flag, active parents, approved same-language word/link/media, approved audio",async()=>{reset();const result=await request(premium,"paid","user",{lessonId:free,wordId:"different"});assert.deepEqual(result.body,{data:{lessonId:premium,words:[]}});assert.equal(queryCalls.length,1);const {sql,options}=queryCalls[0];assert.deepEqual(options,{bind:{lessonId:premium},type:"SELECT"});for(const pattern of [/^\s*SELECT/,/a\."lessonId"=l\.id AND a\.approved=true/,/w\."languageId"=l\."languageId" AND w\.status='approved'/,/m\."wordId"=w\.id AND m\.status='approved'/,/l\.id=\$lessonId/,/l\."isActive"=true AND c\."isActive"=true/,/l\."foundationVocabularyEnabled"=true/,/HAVING count\(\*\) FILTER \(WHERE m\.kind='audio'\)>0/,/ORDER BY a\."displayOrder",w\.id/])assert.match(sql,pattern);assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b|reviewEvidence|sha256|sourceId|sourceType|stableKey|searchKey|version/i);});
test("eligible rows pass through with scoped envelope; repository outage does not masquerade as empty",async()=>{reset();queryResult=[{id:"word",yorubaText:"Ilé",englishGloss:"House",media:[{voice:"female"}]}];assert.deepEqual((await request(premium,"paid")).body,{data:{lessonId:premium,words:queryResult}});queryFails=true;const error=await request(premium,"paid");assert.equal(error.status,503);assert.equal(error.body.code,"FOUNDATION_UNAVAILABLE");assert.equal(error.body.data,undefined);});


const bite="a8a8a8a8-5555-4555-8555-555555555555";
test("breakdown has unconditional auth, exact Step entitlement and both UUID guards",async()=>{
 reset();assert.equal(routes[1][0],"/:lessonId/bites/:contentId/word-breakdown");
 assert.equal(routes[1][2],auth);assert.equal(routes[1][5],guard);
 assert.equal((await request(free,undefined,"user",{},bite)).status,401);
 assert.equal((await request(premium,"free","user",{},bite)).status,403);
 assert.equal((await request(premium,"expired","user",{},bite)).status,403);
 assert.equal((await request(inactive,"paid","user",{},bite)).status,403);
 assert.equal((await request(inactiveJourney,"admin","admin",{},bite)).status,403);
 assert.equal((await request(premium,"paid","user",{},"bad-id")).status,400);
 assert.equal((await request("bad-id","paid","user",{},bite)).status,400);
 assert.deepEqual(readCalls,[]);
 assert.equal((await request(free,"free","user",{},bite)).status,200);
 assert.equal((await request(premium,"paid","user",{},bite)).status,200);
 assert.deepEqual(readCalls,[[free,bite],[premium,bite]]);
});
test("breakdown query scopes to exact normal Bite and active Step, independent of Step practice flag",async()=>{
 reset();const r=await request(premium,"paid","user",{lessonId:free,contentId:missing},bite);
 assert.deepEqual(r.body,{data:{lessonId:premium,contentId:bite,words:[]}});
 assert.equal(r.headers["Cache-Control"],"private, no-store");
 const {sql,options}=queryCalls[0];assert.deepEqual(options,{bind:{lessonId:premium,contentId:bite},type:"SELECT"});
 for(const pattern of [/^\s*SELECT/,/bite\."lessonId"=l.id/,/bite\."languageId"=l\."languageId"/,/bite\."contentType"='normal' AND NOT bite\."isGrammarRule"/,/b\."contentId"=bite.id AND b.approved=true/,/w\."languageId"=l\."languageId" AND w.status='approved'/,/m\."wordId"=w.id AND m.status='approved'/,/l.id=\$lessonId AND bite.id=\$contentId/,/l\."isActive"=true AND c\."isActive"=true/,/bite\."wordBreakdownEnabled"=true/,/HAVING count\(\*\) FILTER \(WHERE m.kind='audio'\)>0/,/ORDER BY b.position,w.id/])assert.match(sql,pattern);
 assert.doesNotMatch(sql,/foundationVocabularyEnabled|\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b|reviewEvidence|sha256|sourceId|sourceType|stableKey|searchKey|version/i);
});
test("breakdown response preserves ordered repeated words and rejects outage safely",async()=>{
 reset();queryResult=[{id:"word",displayOrder:1,surfaceForm:"ilé",contextGloss:"house"},{id:"word",displayOrder:3,surfaceForm:"ilé",contextGloss:"home"}];
 assert.deepEqual((await request(premium,"paid","user",{},bite)).body,{data:{lessonId:premium,contentId:bite,words:queryResult}});
 queryFails=true;const r=await request(premium,"paid","user",{},bite);assert.equal(r.status,503);assert.equal(r.body.data,undefined);
});
