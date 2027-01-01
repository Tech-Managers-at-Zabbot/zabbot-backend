const test = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "../src");

function load(relativePath, stubs) {
  const filename = path.join(root, relativePath);
  const result = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error), []);
  const module = { exports: {} };
  const requireStub = name => {
    if (Object.hasOwn(stubs, name)) return stubs[name];
    throw Error("Unexpected module: " + name);
  };
  new Function("require", "module", "exports", result.outputText)(requireStub, module, module.exports);
  return module.exports;
}

const IN = Symbol("in");
const lessons = [
  {id:"hello", totalContents:9, courseId:"journey", title:"Say Hello"},
  {id:"care", totalContents:6, courseId:"journey", title:"Show You Care"},
  {id:"future", totalContents:12, courseId:"journey", title:"Future Step"},
  {id:"single", totalContents:2, courseId:"journey", title:"One Bite"},
];
const rows = [
  ...Array.from({length:7},()=>({lessonId:"hello",contentType:"normal",isGrammarRule:false})),
  ...Array.from({length:9},()=>({lessonId:"care",contentType:"normal",isGrammarRule:false})),
  {lessonId:"hello",contentType:"grammar_rule",isGrammarRule:true},
  {lessonId:"hello",contentType:"proverb",isGrammarRule:false},
  {lessonId:"care",contentType:"grammar_rule",isGrammarRule:true},
  {lessonId:"care",contentType:"proverb",isGrammarRule:false},
  {lessonId:"future",contentType:"normal",isGrammarRule:true},
  {lessonId:"single",contentType:"normal",isGrammarRule:false},
  {lessonId:"other",contentType:"normal",isGrammarRule:false},
];
const utilities = {
  errorUtilities:{withServiceErrorHandling: fn=>fn,createError:msg=>new Error(msg)},
  responseUtilities:{handleServicesResponse:(status,message,data)=>({status,message,data})},
};
let queries = [];
const Contents = {count: async options => {
  queries.push(options);
  assert.deepEqual(options.group, ["lessonId"]);
  assert.equal(options.where.contentType,"normal");
  assert.equal(options.where.isGrammarRule,false);
  const grouped = new Map();
  for(const row of rows) {
    if(options.where.lessonId[IN].includes(row.lessonId) && row.contentType==="normal" && row.isGrammarRule===false)
      grouped.set(row.lessonId,(grouped.get(row.lessonId)||0)+1);
  }
  return Array.from(grouped,([lessonId,count])=>({lessonId,count}));
}};
const repository = load("repositories/lesson.repository.ts",{
  sequelize:{Op:{in:IN}},
  "../../../shared/entities/lesson-service-entities/content/content":Contents,
  "../../../shared/entities/lesson-service-entities/lesson/lesson":{},
  "../../../shared/databaseTypes/lesson-service-types":{ContentType:{NORMAL:"normal"}},
  "../../../shared/utilities":utilities,
  "../../../shared/statusCodes/statusCodes.responses":{StatusCodes:{OK:200}},
});
const withVocabularyCounts = repository.withVocabularyCounts;

test("actual vocabulary rows supersede legacy totals, exclude grammar/proverb, and preserve metadata",async()=>{
  const result=await withVocabularyCounts(lessons);
  assert.deepEqual(result.map(x=>x.totalContents),[7,9,0,1]);
  assert.deepEqual(lessons.map(x=>x.totalContents),[9,6,12,2]);
  assert.equal(result[1].title,"Show You Care");
  assert.deepEqual(queries.at(-1).where.lessonId[IN],["hello","care","future","single"]);
});
test("empty list skips the database; duplicate lessons use one grouped count",async()=>{
  const n=queries.length;
  assert.deepEqual(await withVocabularyCounts([]),[]);
  assert.equal(queries.length,n);
  assert.deepEqual((await withVocabularyCounts([lessons[0],lessons[0]])).map(x=>x.totalContents),[7,7]);
  assert.deepEqual(queries.at(-1).where.lessonId[IN],["hello"]);
  assert.equal(queries.length,n+1);
});
test("future add/delete/type change automatically recomputes; no stored updates",async()=>{
  rows.push({lessonId:"future",contentType:"normal",isGrammarRule:false});
  try {
    assert.equal((await withVocabularyCounts([lessons[2]]))[0].totalContents,1);
    rows.at(-1).contentType="proverb";
    assert.equal((await withVocabularyCounts([lessons[2]]))[0].totalContents,0);
  } finally {rows.pop();}
});

const repoMock = {__esModule:true,withVocabularyCounts,default:{
  getLessons:async()=>lessons,
  getLanguageLessons:async()=>lessons,
  getLesson:async id=>lessons.find(x=>x.id===id),
  getLessonsOnly:async()=>lessons,
}};
let reads=0;
const contentRepo = {getLessonContents:async id=>{reads++;return rows.filter(x=>x.lessonId===id)},getContentFiles:async()=>[]};
const courseRepo={getCourse:async()=>({id:"journey",isActive:true}),getCourseWithLanguageId:async()=>({id:"journey",isActive:true})};
const base={
  uuid:{v4:()=>""},
  "../../repositories/lesson.repository":repoMock,
  "../../repositories/content.repository":contentRepo,
  "../../repositories/course.repository":courseRepo,
  "../../repositories/quiz.repository":{getQuizzes:async()=>[]},
  "../../repositories/user-course.repository":{},
  "../../repositories/language.repository":{},
  "../../../../shared/utilities":utilities,
  "../../../../shared/statusCodes/statusCodes.responses":{StatusCodes:{OK:200}},
  "../../responses/responses":{CourseResponses:{PROCESS_SUCCESSFUL:"OK"}},
  "../../../../shared/cloudinary/api":{},
  "../../../../config/databases":{},
};
const service=load("services/lessonServices/lesson.service.ts",base).default;
const courseService=load("services/lessonServices/course.service.ts",base).default;
test("Home and Steps metadata share the count with the Step introduction and details",async()=>{
  const home=await service.getLessonsForLanguage("yoruba");
  assert.deepEqual(home.data.map(x=>x.totalContents),[7,9,0,1]);
  assert.equal(home.data[0].course.isActive,true);
  const detail=await service.getLessonWithContents("care");
  assert.equal(detail.data.lesson.totalContents,9);
  assert.equal(detail.data.contents.length,11);
  assert.equal((await service.getLesson("hello")).data.totalContents,7);
  assert.deepEqual((await service.getLessons()).data.map(x=>x.totalContents),[7,9,0,1]);
  assert.deepEqual((await courseService.getCourseWithLessonsService("yoruba")).data.lessons.map(x=>x.totalContents),[7,9,0,1]);
});
test("gated Journey listing includes counts but does not query or expose lesson contents",async()=>{
  const before=process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE;
  process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE="true";
  const n=reads;
  try {
    const result=await service.getLessonsForCourse("journey");
    assert.deepEqual(result.data.map(x=>x.totalContents),[7,9,0,1]);
    assert.ok(result.data.every(x=>x.contents.length===0));
    assert.equal(reads,n);
  } finally {
    if(before===undefined)delete process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE;
    else process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE=before;
  }
});

test("inactive plan remains separate from actual vocabulary counts", async () => {
  const sample = {...lessons[2], isActive:false, plannedBiteCount:20};
  const [inactive] = await withVocabularyCounts([sample]);
  assert.equal(inactive.plannedBiteCount,20);
  assert.equal(inactive.totalContents,0);
  const [active] = await withVocabularyCounts([{...sample,isActive:true}]);
  assert.equal(active.totalContents,0);
});

test("Journey read queries calculate durations from all Steps without an active filter", async () => {
  const seen = [];
  const repo = load("repositories/course.repository.ts", {
    sequelize: {literal: value => ({sql:value})},
    "../../../shared/utilities": utilities,
    "../../../shared/entities/lesson-service-entities/course/course": {
      findAll: async options => {seen.push(options);return [];},
      findOne: async options => {seen.push(options);return null;},
    },
  }).default;
  await repo.getCourses({languageId:"yoruba"});
  await repo.getCourse("journey");
  await repo.getCourseWithLanguageId("yoruba");
  for (const query of seen) {
    assert.deepEqual(query.attributes.exclude,["estimatedDuration"]);
    const [expr, alias] = query.attributes.include[0];
    assert.equal(alias,"estimatedDuration");
    assert.match(expr.sql,/SUM\(l\."estimatedDuration"\)/);
    assert.match(expr.sql,/l\."courseId" = "Courses"\."id"/);
    assert.doesNotMatch(expr.sql,/isActive/);
  }
  await repo.getCourse("journey",["id","estimatedDuration"]);
  assert.equal(seen.at(-1).attributes[0],"id");
  assert.equal(seen.at(-1).attributes[1][1],"estimatedDuration");
  await repo.getCourse("journey",["id"]);
  assert.deepEqual(seen.at(-1).attributes,["id"]);
});
