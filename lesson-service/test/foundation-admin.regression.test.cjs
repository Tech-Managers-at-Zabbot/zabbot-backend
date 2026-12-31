const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),ts=require("typescript");
const route=path.resolve(__dirname,"../src/routes/foundation-admin.route.ts");
const migration=fs.readFileSync(path.resolve(__dirname,"../manual-migrations/cur14b-staging-dry-run.sql"),"utf8");
const handlers={},middleware=[];
let query, statements=[];
const auth=()=>{}, admin=()=>{};
const router={use:(...a)=>middleware.push(a),get:(p,h)=>handlers["GET "+p]=h,post:(p,h)=>handlers["POST "+p]=h,put:(p,h)=>handlers["PUT "+p]=h};
const db={query:async(sql,opts)=>{statements.push(sql);return query(sql,opts);},transaction:async fn=>fn({})};
const src=fs.readFileSync(route,"utf8");
const compiled=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
const mod={exports:{}};
const phonetic={exports:{}};
new Function("module","exports",ts.transpileModule(fs.readFileSync(path.join(path.dirname(route),"foundation-phonetic.ts"),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText)(phonetic,phonetic.exports);
new Function("require","module","exports",compiled)(name=>({
  "./foundation-phonetic":phonetic.exports, express:{Router:()=>router},sequelize:{QueryTypes:{SELECT:"SELECT"}},crypto:require("node:crypto"),
  "../../../config/databases":{users_service_db:db},
  "../../../shared/middleware/authorization.middleware":{generalAuthFunction:auth,rolePermit:roles=>{assert.deepEqual(roles,["admin"]);return admin;}}
}[name]||(()=>{throw Error(name)})()),mod,mod.exports);
const {searchKey,mediaUrl,fingerprint}=mod.exports;
const id="a8a8a8a8-1111-4111-8111-111111111111",other="a8a8a8a8-2222-4222-8222-222222222222",lang="a8a8a8a8-3333-4333-8333-333333333333";
async function call(method,params={},body={},q={}){let status=200,result;await handlers[method]({params,body,query:q},{status:n=>{status=n;return {json:v=>result=v}},json:v=>result=v});return {status,result};}
test("all admin handlers follow authentication and admin role check",()=>{assert.equal(middleware[0][0],auth);assert.equal(middleware[0][1],admin);assert.equal(Object.keys(handlers).length,13);});
test("search normalizes accents, not stored identity; strict Cloudinary delivery URLs",()=>{assert.equal(searchKey("Ọmọ Ìwé"),"omo iwe");assert.equal(mediaUrl("https://res.cloudinary.com/dgotesgcy/video/upload/v1/audio.mp3","audio"),"https://res.cloudinary.com/dgotesgcy/video/upload/v1/audio.mp3");for(const u of ["http://res.cloudinary.com/dgotesgcy/video/upload/x","https://other.example/a","https://res.cloudinary.com/other/video/upload/a"])assert.throws(()=>mediaUrl(u,"audio"));});
test("word approval requires approved audio and does not write on rejection",async()=>{statements=[];query=sql=>sql.includes("pg_advisory")?[]:sql.includes("FOR UPDATE")?[{id,version:1}]:[];const r=await call("PUT /words/:id/status",{id},{version:1,status:"approved",reviewEvidence:"Reviewed"});assert.equal(r.status,409);assert.ok(!statements.some(s=>s.startsWith("UPDATE")));});
test("disabled Step accepts empty assignments, enabling empty is rejected; stale revisions rejected",async()=>{const parent={id,languageId:lang,enabled:false};const revision=fingerprint({enabled:false,links:[]});query=sql=>sql.includes("FROM public.lessons WHERE")?[parent]:[];statements=[];let r=await call("PUT /steps/:id",{id},{enabled:true,links:[],revision});assert.equal(r.status,400);assert.ok(!statements.some(s=>s.startsWith("DELETE")));r=await call("PUT /steps/:id",{id},{enabled:false,links:[],revision:"0".repeat(64)});assert.equal(r.status,409);r=await call("PUT /steps/:id",{id},{enabled:false,links:[],revision});assert.equal(r.status,200);assert.ok(statements.some(s=>s.startsWith('UPDATE public.lessons SET "foundationVocabularyEnabled"')));});
test("cross-language association rejected before writes",async()=>{const parent={id,languageId:lang,enabled:false};query=sql=>sql.includes("FROM public.lessons WHERE")?[parent]:sql.includes("FROM public.foundation_words WHERE")?[{id:other,languageId:other,status:"approved"}]:[];statements=[];const r=await call("PUT /steps/:id",{id},{enabled:false,links:[{wordId:other,approved:false}],revision:fingerprint({enabled:false,links:[]})});assert.equal(r.status,400);assert.ok(!statements.some(s=>s.startsWith("DELETE")||s.startsWith("UPDATE")));});
test("dry run guarded, additive, no existing-row data mutations and ends rollback",()=>{assert.match(migration,/STAGING_ONLY/);assert.match(migration,/foundationVocabularyEnabled" boolean NOT NULL DEFAULT false/);assert.match(migration,/wordBreakdownEnabled" boolean NOT NULL DEFAULT false/);assert.match(migration,/Existing curriculum fingerprint changed/);assert.match(migration,/ROLLBACK;\s*$/);assert.doesNotMatch(migration,/\bCOMMIT;|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE public\./i);});
test("new word with blank or omitted stable key is generated; mixed-case tones canonicalized",()=>{
 const {wordFields}=mod.exports;
 const payload={languageId:lang,yorubaText:"Ilé",englishGloss:"House",senseKey:"general",phoneticGuide:"",tones:["RE","mi","dO"]};
 const d=wordFields({...payload,stableKey:""},id);
 assert.match(d.stableKey,/^house-general-[a-f0-9]{32}$/);
 assert.equal(d.tones,'["Re","Mi","Do"]');
 assert.equal(wordFields(payload,id).stableKey,d.stableKey);
 assert.notEqual(wordFields(payload,other).stableKey,d.stableKey);
 assert.equal(wordFields({...payload,stableKey:"house-general"},id).stableKey,"house-general");
 assert.throws(()=>wordFields({...payload,stableKey:""},undefined),/Stable key/);
 assert.throws(()=>wordFields({...payload,tones:["FA"]},id),/Tones must be/);
 assert.throws(()=>wordFields({...payload,englishGloss:""},id),/English meaning/);
});
test("existing stable key remains immutable even if wording changes",async()=>{
 query=sql=>sql.includes("pg_advisory")?[]:sql.includes("FOR UPDATE")?[{id,version:1,status:"draft",languageId:lang,stableKey:"keep-me"}]:[];
 statements=[];
 const payload={languageId:lang,stableKey:"new-id",yorubaText:"Ilé",englishGloss:"Home",senseKey:"general",tones:["RE","MI"],version:1};
 const r=await call("PUT /words/:id",{id},payload);
 assert.equal(r.status,409);assert.ok(!statements.some(s=>s.startsWith("UPDATE")));
});


test("automatic phonetic guide agrees with spelling, tone sequence and language",()=>{
 const {deriveFoundationGuide}=phonetic.exports;
 assert.equal(deriveFoundationGuide("Yorùbá","Ilé",["Re","Mi"]),"ee-lay");
 assert.equal(deriveFoundationGuide("Yoruba","Ilé",["Mi","Re"]),"");
 assert.equal(deriveFoundationGuide("Yoruba","ILE",["Re","Mi"]),"");
 assert.equal(deriveFoundationGuide("English","Ilé",["Re","Mi"]),"");
});
test("unchanged approved word save does not demote word or media",async()=>{
 const old={id,version:1,status:"approved",languageId:lang,stableKey:"keep-me",yorubaText:"Ilé",englishGloss:"House",senseKey:"general",phoneticGuide:"ee-lay",tones:["Re","Mi"]};
 query=sql=>sql.includes("pg_advisory")?[]:sql.includes("FROM public.foundation_words WHERE")?[old]:sql.includes("FROM public.languages")?[{title:"Yoruba"}]:sql.includes("count(*)")?[{count:0}]:[];
 statements=[];
 const r=await call("PUT /words/:id",{id},{...old});
 assert.equal(r.status,200);assert.ok(!statements.some(s=>s.startsWith("UPDATE")));
});
test("media picker is read-only and removes blocked or invalid delivery URLs",async()=>{
 const good="https://res.cloudinary.com/dgotesgcy/video/upload/v1/good.mp3",bad="https://res.cloudinary.com/dgotesgcy/video/upload/v1/bad.mp3";
 query=sql=>sql.includes("FROM public.languages")?[{title:"Yoruba"}]:sql.includes("WITH candidates")?[{url:good},{url:bad},{url:"https://evil.example/file.mp3"}]:[{id:"6e260b49-089e-4932-bb92-27a7cb97fdb9",maleVoice:bad}];
 statements=[];
 const r=await call("GET /media-sources",{}, {},{languageId:lang,kind:"audio",voice:"male",q:"house"});
 assert.equal(r.status,200);assert.deepEqual(r.result.data,[{url:good}]);assert.ok(!statements.some(s=>/^UPDATE|^INSERT|^DELETE/.test(s)));
});


test("archived words excluded before pagination and count, explicit inclusion is read-only",async()=>{
 const records=[{id,status:"approved"},{id:other,status:"archived"}];let binds=[];
 query=(sql,opts)=>{
  assert.match(sql,/w.status<>'archived'/);binds.push(opts.bind);
  const visible=records.filter(w=>opts.bind.includeArchived||w.status!=="archived");
  return sql.includes("AS total")?[{total:visible.length}]:visible;
 };
 statements=[];let r=await call("GET /words",{}, {},{});
 assert.equal(r.status,200);assert.equal(r.result.data.total,1);assert.deepEqual(r.result.data.items,[records[0]]);
 assert.equal(binds[0].includeArchived,false);assert.equal(binds[1].includeArchived,false);
 r=await call("GET /words",{}, {},{includeArchived:"true",page:"2",q:"house",languageId:lang});
 assert.equal(r.status,200);assert.equal(r.result.data.total,2);assert.equal(binds[2].offset,25);assert.equal(binds[2].language,lang);assert.equal(binds[3].includeArchived,true);
 r=await call("GET /words",{}, {},{includeArchived:"bad"});assert.equal(r.status,400);
 assert.ok(statements.every(s=>s.startsWith("SELECT")));
});
