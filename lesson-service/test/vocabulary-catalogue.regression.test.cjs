const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),ts=require("typescript");
const root=path.resolve(__dirname,"../..");
function load(file,stubs){
 const r=ts.transpileModule(fs.readFileSync(path.join(root,file),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true},reportDiagnostics:true});assert.equal(r.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error).length,0);const module={exports:{}};new Function("require","module","exports",r.outputText)(name=>{if(Object.hasOwn(stubs,name))return stubs[name];throw Error(name);},module,module.exports);return module.exports;
}
test("one read-only query returns only vocabulary and includes inactive or unassigned records",async()=>{
 const rows=[{id:"active"},{id:"inactive"},{id:"unassigned"}];let captured;
 const {getVocabularyCatalogue,vocabularyCatalogueSql}=load("lesson-service/src/repositories/vocabulary-catalogue.repository.ts",{"sequelize":{QueryTypes:{SELECT:"SELECT"}},"../../../config/databases":{users_service_db:{query:async(sql,opts)=>{captured={sql,opts};return rows;}}}});
 assert.deepEqual(await getVocabularyCatalogue(),rows);
 assert.equal(captured.opts.type,"SELECT");
 assert.equal(captured.sql,vocabularyCatalogueSql);
 assert.match(captured.sql,/^\s*SELECT/);
 assert.match(captured.sql,/WHERE c\."contentType" = 'normal' AND c\."isGrammarRule" = false/);
 assert.match(captured.sql,/LEFT JOIN public\.lessons/);assert.match(captured.sql,/LEFT JOIN public\.courses/);
 assert.doesNotMatch(captured.sql,/\b(?:INSERT|UPDATE|DELETE|ALTER|DROP)\b|WHERE[^;]*"isActive"\s*=/i);
 assert.doesNotMatch(captured.sql,/audioUrl|filePath|quiz|userId/i);
 assert.match(captured.sql,/c\."displayOrder" NULLS LAST/);
});
test("ADMIN auth precedes the controller and private no-store is set; learner route is unchanged",()=>{
 const routes=[];const router={};for(const method of ["get","post","put","patch","delete"])router[method]=(...args)=>routes.push({method,args});
 const auth=()=>{},admin=()=>{},controller=()=>{};const controllers=new Proxy({}, {get:(_o,k)=>k==="getAdminVocabularyCatalogueController"?controller:()=>{}});
 const rolePermit=roles=>{assert.deepEqual(roles,["admin"]);return admin;};
 load("lesson-service/src/routes/lesson.route.ts",{"express":{Router:()=>router},"../controllers/lesson.controller":controllers,"../../../shared/middleware/authorization.middleware":{generalAuthFunction:auth,rolePermit},"multer":Object.assign(()=>({array:()=>()=>{}}),{memoryStorage:()=>({})}),"../../../shared/subscription-gating/requireLessonEntitlement":{requireLessonEntitlement:()=>{}}});
 const route=routes.find(r=>r.args[0]==="/admin/vocabulary-catalogue");
 assert.equal(route.method,"get");assert.equal(route.args[1],auth);assert.equal(route.args[2],admin);assert.equal(route.args[4],controller);
 let next=false;route.args[3]({}, {setHeader:(k,v)=>{assert.equal(k,"Cache-Control");assert.equal(v,"private, no-store");}},()=>{next=true});assert.equal(next,true);
 assert.ok(routes.some(r=>r.args[0]==="/lesson-with-contents/:lessonId"&&r.args[1]===auth));
});
