import express, { Request, Response, NextFunction } from "express";
import { QueryTypes, Transaction } from "sequelize";
import { createHash, randomUUID } from "crypto";
import { users_service_db } from "../../../config/databases";
import { generalAuthFunction, rolePermit } from "../../../shared/middleware/authorization.middleware";

import { deriveFoundationGuide } from "./foundation-phonetic";

const router = express.Router();
router.use(generalAuthFunction, rolePermit(["admin"]), (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "private, no-store"); next();
});

class Invalid extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const requireThat = (ok: unknown, message: string, status = 400) => { if (!ok) throw new Invalid(message, status); };
const uuid = (v: unknown): string => {
  requireThat(typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v), "Invalid identifier");
  return String(v).toLowerCase();
};
const str = (v: unknown, max: number, required = true): string => {
  requireThat(typeof v === "string", "Invalid text");
  const s = String(v).normalize("NFC").trim();
  requireThat(s.length <= max && (!required || !!s) && !/[\u0000-\u001f<>]/.test(s), "Invalid text length or characters");
  return s;
};
const bool = (v: unknown): boolean => { requireThat(typeof v === "boolean", "Expected a Boolean"); return v === true; };
const integer = (v: unknown): number => { requireThat(typeof v === "number" && Number.isSafeInteger(v) && v > 0, "Invalid version"); return Number(v); };
const list = (v: unknown): unknown[] => { requireThat(Array.isArray(v) && v.length <= 100, "Expected at most 100 items"); return v as unknown[]; };
const obj = (v: unknown): Record<string, unknown> => { requireThat(v && typeof v === "object" && !Array.isArray(v), "Invalid request"); return v as Record<string, unknown>; };
const oneOf = (v: unknown, options: string[]): string => { requireThat(typeof v === "string" && options.includes(v), "Invalid option"); return String(v); };
export const searchKey = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Bind = Record<string, string | number | boolean | null>;
type Row = Record<string, any>;
const rows = (sql: string, bind: Bind = {}, transaction?: Transaction): Promise<Row[]> =>
  users_service_db.query<Row>(sql, { bind, transaction, type: QueryTypes.SELECT });
const execute = (sql: string, bind: Bind, transaction: Transaction) =>
  users_service_db.query(sql, { bind, transaction });
const one = async (sql: string, bind: Bind, t?: Transaction) => {
  const result = await rows(sql, bind, t); requireThat(result.length === 1, "Record not found", 404); return result[0];
};
// Keep all foundation changes serialized and atomic. Parent locks also protect
// against concurrent legacy edits/deletes. No learner endpoints in CUR-14B.
const mutate = <T>(fn: (t: Transaction) => Promise<T>) => users_service_db.transaction(async t => {
  await rows("SELECT pg_advisory_xact_lock(14002026)", {}, t); return fn(t);
});
const wrap = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try { res.json({ data: await fn(req) }); }
  catch (e) {
    if (e instanceof Invalid) { res.status(e.status).json({ message: e.message }); return; }
    const code = (e as { parent?: { code?: string } })?.parent?.code;
    if (code === "23505" || code === "23503") { res.status(409).json({ message: "Duplicate or linked record. Refresh and review." }); return; }
    if (code === "42P01" || code === "42703") { res.status(503).json({ message: "Foundation Vocabulary migration has not been applied." }); return; }
    console.error("Foundation admin operation failed", code || "unknown");
    res.status(500).json({ message: "Unable to complete foundation operation." });
  }
};

const readWord = async (id: string, t?: Transaction) => {
  const word = await one('SELECT * FROM public.foundation_words WHERE id=$id', {id}, t);
  const media = await rows('SELECT * FROM public.foundation_word_media WHERE "wordId"=$id ORDER BY "createdAt",id', {id}, t);
  const uses = await rows('SELECT l.id,l.title,c.title AS journey,a."displayOrder",a.approved FROM public.lesson_foundation_words a JOIN public.lessons l ON l.id=a."lessonId" LEFT JOIN public.courses c ON c.id=l."courseId" WHERE a."wordId"=$id ORDER BY c.title,l."orderNumber",l.id', {id}, t);
  const breakdownUses = await rows('SELECT count(*)::int AS count FROM public.bite_word_breakdowns WHERE "wordId"=$id', {id}, t);
  return {word,media,uses,breakdownCount:breakdownUses[0].count};
};
// Internal import/reconciliation identity; never regenerate on edit. The UUID
// suffix prevents two words with the same spelling/gloss/sense from colliding.
export const generatedStableKey=(gloss:string,sense:string,id:string):string=>{
  const stem=searchKey(gloss+"-"+sense).replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,60).replace(/-+$/g,"")||"word";
  return stem+"-"+id.replace(/-/g,"").toLowerCase();
};
const namedText=(value:unknown,max:number,label:string,required=true):string=>{
  try{return str(value,max,required);}
  catch{throw new Invalid(label+(required?" is required and must be":" must be")+" valid text (up to "+max+" characters).");}
};
export const wordFields = (v: unknown, newId?:string) => {
  const d = obj(v);
  const yorubaText = namedText(d.yorubaText,500,"Yorùbá"), englishGloss = namedText(d.englishGloss,500,"English meaning");
  const senseKey = namedText(d.senseKey,100,"Meaning / sense key");
  const enteredKey = namedText(d.stableKey ?? "",100,"Stable key",false);
  const stableKey = enteredKey || (newId ? generatedStableKey(englishGloss,senseKey,newId) : "");
  requireThat(/^[a-z0-9][a-z0-9_-]{0,99}$/.test(stableKey), "Stable key must use lowercase letters, digits, hyphens or underscores. Leave it blank only when creating a word.");
  const phoneticGuide = namedText(d.phoneticGuide ?? "",500,"Phonetic guide",false);
  const tones = list(d.tones).map(t => {
    const label=typeof t==="string"?t.trim().toLowerCase():"";
    requireThat(["do","re","mi"].includes(label),"Tones must be Do, Re or Mi (any capitalization).");
    return label[0].toUpperCase()+label.slice(1);
  });
  requireThat(tones.length > 0, "Enter at least one tonal indicator");
  return {languageId:uuid(d.languageId),stableKey,yorubaText,englishGloss,senseKey,phoneticGuide,tones:JSON.stringify(tones),searchKey:searchKey(yorubaText+" "+englishGloss+" "+stableKey+" "+senseKey)};
};
router.get("/languages", wrap(() => rows('SELECT id,title FROM public.languages ORDER BY title,id')));
router.get("/words", wrap(async req => {
  const q = typeof req.query.q === "string" ? searchKey(str(req.query.q,200,false)) : "";
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  requireThat(Number.isSafeInteger(page) && page >= 1 && page <= 10000, "Invalid page");
  const language = req.query.languageId ? uuid(req.query.languageId) : null;
  requireThat(req.query.includeArchived===undefined||req.query.includeArchived==="true"||req.query.includeArchived==="false","Invalid archived filter");
  const includeArchived=req.query.includeArchived==="true";
  // Filter before pagination and use the identical predicate for total count.
  const filter = 'WHERE ($language::uuid IS NULL OR w."languageId"=$language::uuid) AND strpos(w."searchKey",$q)>0 AND ($includeArchived::boolean OR w.status<>\'archived\')';
  // strpos(x,'') is 1, so empty search lists all.
  const found = await rows('SELECT w.id,w."languageId",w."stableKey",w."yorubaText",w."englishGloss",w."senseKey",w.status,w.version,(SELECT count(*)::int FROM public.lesson_foundation_words a WHERE a."wordId"=w.id) AS "stepCount" FROM public.foundation_words w '+filter+' ORDER BY w."searchKey",w.id LIMIT 25 OFFSET $offset', {language,q,includeArchived,offset:(page-1)*25});
  const count = await rows('SELECT count(*)::int AS total FROM public.foundation_words w '+filter,{language,q,includeArchived});
  return {items:found,total:count[0].total,page};
}));
router.get("/words/:id", wrap(req => readWord(uuid(req.params.id))));
router.post("/words", wrap(req => mutate(async t => {
  const id = randomUUID(), d = wordFields(req.body,id);
  const language=await one('SELECT id,title FROM public.languages WHERE id=$id FOR KEY SHARE',{id:d.languageId},t);
  d.phoneticGuide=deriveFoundationGuide(language.title,d.yorubaText,JSON.parse(d.tones));
  await execute('INSERT INTO public.foundation_words (id,"languageId","stableKey","yorubaText","englishGloss","senseKey","phoneticGuide",tones,"searchKey") VALUES ($id,$languageId,$stableKey,$yorubaText,$englishGloss,$senseKey,$phoneticGuide,$tones::jsonb,$searchKey)',{id,...d},t);
  return readWord(id,t);
})));
router.put("/words/:id", wrap(req => mutate(async t => {
  const id=uuid(req.params.id), d=wordFields(req.body), version=integer(obj(req.body).version);
  const old=await one('SELECT * FROM public.foundation_words WHERE id=$id FOR UPDATE',{id},t);
  requireThat(old.version===version,"Word changed; refresh",409);
  requireThat(old.status!=="archived" && old.languageId===d.languageId && old.stableKey===d.stableKey,"Archived words and identity fields cannot be edited",409);
  const sameSpelling=old.yorubaText===d.yorubaText && JSON.stringify(old.tones)===d.tones;
  const sameWord=sameSpelling && old.englishGloss===d.englishGloss && old.senseKey===d.senseKey;
  const language=await one('SELECT id,title FROM public.languages WHERE id=$id FOR KEY SHARE',{id:d.languageId},t);
  d.phoneticGuide=sameSpelling && old.phoneticGuide ? old.phoneticGuide : deriveFoundationGuide(language.title,d.yorubaText,JSON.parse(d.tones));
  if(sameWord) {
    // An unchanged save never withdraws approved media or a published word.
    if(old.status==="draft" && !old.phoneticGuide && d.phoneticGuide) {
      await execute('UPDATE public.foundation_words SET "phoneticGuide"=$phoneticGuide,version=version+1,"updatedAt"=now() WHERE id=$id',{id,phoneticGuide:d.phoneticGuide},t);
    }
    return readWord(id,t);
  }
  await execute('UPDATE public.foundation_words SET "yorubaText"=$yorubaText,"englishGloss"=$englishGloss,"senseKey"=$senseKey,"phoneticGuide"=$phoneticGuide,tones=$tones::jsonb,"searchKey"=$searchKey,status=\'draft\',"reviewEvidence"=\'\',version=version+1,"updatedAt"=now() WHERE id=$id',{id,...d},t);
  // A changed lexical form may invalidate the audio; require explicit re-review.
  await execute('UPDATE public.foundation_word_media SET status=\'draft\',"reviewEvidence"=\'\',version=version+1,"updatedAt"=now() WHERE "wordId"=$id AND status=\'approved\'',{id},t);
  return readWord(id,t);
})));
router.put("/words/:id/status", wrap(req => mutate(async t => {
  const id=uuid(req.params.id), d=obj(req.body), version=integer(d.version);
  const status=oneOf(d.status,["draft","approved","archived"]), evidence=str(d.reviewEvidence??"",2000,status==="approved");
  const old=await one('SELECT * FROM public.foundation_words WHERE id=$id FOR UPDATE',{id},t);
  requireThat(old.version===version,"Word changed; refresh",409);
  if(status==="approved") {
    const audio=await rows('SELECT id FROM public.foundation_word_media WHERE "wordId"=$id AND kind=\'audio\' AND status=\'approved\' LIMIT 1',{id},t);
    requireThat(audio.length>0,"Approve at least one validated pronunciation recording first",409);
  }
  if(status==="archived") {
    const uses=await rows('SELECT 1 FROM public.lesson_foundation_words WHERE "wordId"=$id UNION ALL SELECT 1 FROM public.bite_word_breakdowns WHERE "wordId"=$id LIMIT 1',{id},t);
    requireThat(!uses.length,"Unlink this word before archiving",409);
  }
  await execute('UPDATE public.foundation_words SET status=$status,"reviewEvidence"=$evidence,version=version+1,"updatedAt"=now() WHERE id=$id',{id,status,evidence},t);
  return readWord(id,t);
})));
const blockedMaleRefs=new Set(["6e260b49-089e-4932-bb92-27a7cb97fdb9","d0df27ba-a5c8-4992-93c8-8546ad24888e","59e722e7-c4ca-42ca-bab8-10af3840497e","51f7cc31-3a8a-4393-8f10-6ef2a91ad6d8","e790658f-0e72-46f0-a1ea-c766c3135427","9d55aed8-088a-4cd9-a2eb-658e1298abd2"]);
export const mediaUrl = (v: unknown, kind: string) => {
  const raw=str(v,2000); let url: URL;
  try { url=new URL(raw); } catch { throw new Invalid("Invalid media URL"); }
  const prefix=kind==="image"?"/dgotesgcy/image/upload/":"/dgotesgcy/video/upload/";
  requireThat(url.protocol==="https:" && url.hostname==="res.cloudinary.com" && !url.username && !url.password && !url.port && !url.search && !url.hash && url.pathname.startsWith(prefix), "Use the existing Zabbot Cloudinary delivery URL");
  return raw;
};
// Read-only, administrator-authorized picker. The attach endpoint independently
// validates source IDs, delivery URLs and rejected reference recordings.
router.get("/media-sources",wrap(async req=>{
  const languageId=uuid(req.query.languageId), kind=oneOf(req.query.kind,["image","audio"]);
  const voice=oneOf(req.query.voice,kind==="image"?["none"]:["female","male"]);
  const q=str(req.query.q??"",200,false).toLowerCase();
  requireThat(q.length>=2,"Enter at least two characters to search existing media");
  const language=await one('SELECT id,title FROM public.languages WHERE id=$id',{id:languageId});
  const candidates=await rows(`
    WITH candidates AS (
      SELECT 'bite' AS "sourceType",f.id::text AS "sourceId",f."filePath" AS url,
        regexp_replace(COALESCE(c."customText",''),'<[^>]*>',' ','g') AS label
      FROM public.content_files f JOIN public.contents c ON c.id=f."contentId"
      WHERE c."languageId"=$languageId::uuid AND f."contentType"::text=$kind AND c."contentType"='normal' AND NOT c."isGrammarRule"
      UNION ALL
      SELECT 'flashcard',f.id::text,a.url,concat_ws(' — ',f."englishWord",f."yorubaWord")
      FROM public.flashcards f
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN $kind='image' THEN jsonb_build_array(f.image) ELSE CASE WHEN jsonb_typeof(to_jsonb(f.audio))='array' THEN to_jsonb(f.audio) ELSE '[]'::jsonb END END
      ) a(url)
      WHERE (lower(f.language) IN (lower($title),lower(($languageId::uuid)::text)) OR ($yoruba AND lower(f.language) IN ('yoruba','yorùbá')))
      UNION ALL
      SELECT 'para',p.id::text,CASE WHEN $voice='male' THEN p."maleVoice" ELSE p."femaleVoice" END,
        concat_ws(' — ',p."englishWord",p."yorubaWord")
      FROM public.reference_pronunciation p WHERE $yoruba::boolean AND $kind::text='audio'
    )
    SELECT "sourceType","sourceId",url,left(label,300) AS label FROM candidates
    WHERE url IS NOT NULL AND strpos(lower(label),$q)>0
    ORDER BY label,"sourceId",url LIMIT 100
  `,{languageId,kind,voice,q,title:language.title,yoruba:searchKey(language.title)==="yoruba"});
  const rejected=await rows('SELECT id,"maleVoice" FROM public.reference_pronunciation WHERE "maleVoice" IS NOT NULL');
  const blockedUrls=new Set(rejected.filter(r=>blockedMaleRefs.has(r.id)).map(r=>r.maleVoice));
  return candidates.filter(c=>{
    if(blockedUrls.has(c.url))return false;
    try{mediaUrl(c.url,kind);return true;}catch{return false;}
  }).slice(0,25);
}));
router.post("/words/:id/media", wrap(req => mutate(async t => {
  const wordId=uuid(req.params.id), d=obj(req.body), id=randomUUID();
  const owner=await one('SELECT * FROM public.foundation_words WHERE id=$id FOR UPDATE',{id:wordId},t);
  requireThat(owner.status!=="archived","Archived word",409);
  const kind=oneOf(d.kind,["image","audio"]), voice=oneOf(d.voice,kind==="image"?["none"]:["male","female","unspecified"]);
  const url=mediaUrl(d.url,kind), sha256=str(d.sha256,64).toLowerCase();
  requireThat(/^[0-9a-f]{64}$/.test(sha256),"Enter verified SHA-256");
  const sourceType=oneOf(d.sourceType,["manual","flashcard","para","bite"]), sourceId=sourceType==="manual"?null:uuid(d.sourceId);
  const attribution=str(d.attribution??"",1000,false);
  if(sourceType==="flashcard") {
    const source=await one('SELECT image,audio FROM public.flashcards WHERE id=$id',{id:sourceId},t);
    requireThat(kind==="image"?source.image===url:Array.isArray(source.audio)&&source.audio.includes(url),"URL does not match selected Flashcard");
  } else if(sourceType==="para") {
    requireThat(kind==="audio" && (voice==="male"||voice==="female"),"Select a specific Pàrà voice");
    requireThat(!(voice==="male" && blockedMaleRefs.has(sourceId!)),"This legacy male recording is not eligible for reuse");
    const source=await one('SELECT "maleVoice","femaleVoice" FROM public.reference_pronunciation WHERE id=$id',{id:sourceId},t);
    requireThat(source[voice==="male"?"maleVoice":"femaleVoice"]===url,"URL does not match selected reference");
  } else if(sourceType==="bite") {
    const source=await one('SELECT f."filePath",f."contentType",c."languageId" FROM public.content_files f JOIN public.contents c ON c.id=f."contentId" WHERE f.id=$id',{id:sourceId},t);
    requireThat(source.filePath===url && source.contentType===kind && source.languageId===owner.languageId,"Selected Bite media does not match");
  }
  // Block known rejected legacy voice URLs even if manually supplied.
  const rejected=await rows('SELECT id FROM public.reference_pronunciation WHERE "maleVoice"=$url',{url},t);
  requireThat(!rejected.some(row=>blockedMaleRefs.has(row.id)),"This legacy male recording is not eligible for reuse");
  await execute('INSERT INTO public.foundation_word_media (id,"wordId",kind,voice,url,sha256,"sourceType","sourceId",attribution) VALUES ($id,$wordId,$kind,$voice,$url,$sha256,$sourceType,$sourceId,$attribution)',{id,wordId,kind,voice,url,sha256,sourceType,sourceId,attribution},t);
  return readWord(wordId,t);
})));
router.put("/words/:id/media/:mediaId/status", wrap(req => mutate(async t => {
  const wordId=uuid(req.params.id), mediaId=uuid(req.params.mediaId), d=obj(req.body), version=integer(d.version);
  const status=oneOf(d.status,["draft","approved","rejected"]), evidence=str(d.reviewEvidence??"",2000,status!=="draft");
  const word=await one('SELECT * FROM public.foundation_words WHERE id=$id FOR UPDATE',{id:wordId},t);
  const media=await one('SELECT * FROM public.foundation_word_media WHERE id=$id AND "wordId"=$wordId FOR UPDATE',{id:mediaId,wordId},t);
  requireThat(word.status!=="archived" && media.version===version,"Record changed or archived; refresh",409);
  if(status!=="approved" && media.status==="approved" && media.kind==="audio" && word.status==="approved") {
    const others=await rows('SELECT id FROM public.foundation_word_media WHERE "wordId"=$wordId AND id<>$mediaId AND kind=\'audio\' AND status=\'approved\' LIMIT 1',{wordId,mediaId},t);
    requireThat(others.length>0,"Set the word to draft before withdrawing its last approved audio",409);
  }
  await execute('UPDATE public.foundation_word_media SET status=$status,"reviewEvidence"=$evidence,version=version+1,"updatedAt"=now() WHERE id=$mediaId AND "wordId"=$wordId',{mediaId,wordId,status,evidence},t);
  return readWord(wordId,t);
})));
type Link = { wordId:string; approved:boolean; surfaceForm?:string; contextGloss?:string };
type Scope = "step"|"bite";
const context = async (scope:Scope,id:string,t?:Transaction,lock=false) => {
  const parent=scope==="step"
    ? await one('SELECT id,title,"languageId","foundationVocabularyEnabled" AS enabled FROM public.lessons WHERE id=$id'+(lock?' FOR UPDATE':''),{id},t)
    : await one('SELECT c.id,c."lessonId",c."languageId",c."wordBreakdownEnabled" AS enabled,c."customText" AS title FROM public.contents c JOIN public.lessons l ON l.id=c."lessonId" AND l."languageId"=c."languageId" WHERE c.id=$id AND c."contentType"=\'normal\' AND NOT c."isGrammarRule"'+(lock?' FOR UPDATE OF c,l':''),{id},t);
  const links=scope==="step"
    ? await rows('SELECT a."wordId",a.approved,w."yorubaText",w."englishGloss",w.status FROM public.lesson_foundation_words a JOIN public.foundation_words w ON w.id=a."wordId" WHERE a."lessonId"=$id ORDER BY a."displayOrder"',{id},t)
    : await rows('SELECT a."wordId",a.approved,a."surfaceForm",a."contextGloss",w."yorubaText",w."englishGloss",w.status FROM public.bite_word_breakdowns a JOIN public.foundation_words w ON w.id=a."wordId" WHERE a."contentId"=$id ORDER BY a.position',{id},t);
  return {parent,links,revision:fingerprint({enabled:parent.enabled,links})};
};
const saveLinks = (scope:Scope) => wrap(req => mutate(async t => {
  const id=uuid(req.params.id), d=obj(req.body), enabled=bool(d.enabled), current=await context(scope,id,t,true);
  requireThat(str(d.revision,64)===current.revision,"Assignments changed; reload before editing",409);
  const links:Link[]=list(d.links).map(value=>{const a=obj(value);return {wordId:uuid(a.wordId),approved:bool(a.approved),...(scope==="bite"?{surfaceForm:str(a.surfaceForm,500),contextGloss:str(a.contextGloss??"",500,false)}:{})};});
  if(scope==="step") requireThat(new Set(links.map(a=>a.wordId)).size===links.length,"Duplicate Step word");
  let eligible = 0;
  for(const a of links) {
    const w=await one('SELECT id,"languageId",status FROM public.foundation_words WHERE id=$id FOR KEY SHARE',{id:a.wordId},t);
    requireThat(w.languageId===current.parent.languageId && w.status!=="archived","Word must be non-archived and in the same language");
    requireThat(!a.approved||w.status==="approved"||current.links.some(previous=>previous.wordId===a.wordId&&previous.approved),"Approve the master word before approving its use");
    if(a.approved&&w.status==="approved") eligible++;
  }
  requireThat(!enabled||eligible>0,"Enable only after at least one assignment has been approved");
  // Explicit Save replaces only this new association list, never existing Bites,
  // words or assets. Turning off retains entries. Serialize and compare revision.
  const sql=scope==="step"?'DELETE FROM public.lesson_foundation_words WHERE "lessonId"=$id':'DELETE FROM public.bite_word_breakdowns WHERE "contentId"=$id';
  await execute(sql,{id},t);
  for(let i=0;i<links.length;i++){
    const a=links[i], position=i+1;
    if(scope==="step") await execute('INSERT INTO public.lesson_foundation_words ("lessonId","wordId","displayOrder",approved) VALUES ($id,$wordId,$position,$approved)',{id,wordId:a.wordId,position,approved:a.approved},t);
    else await execute('INSERT INTO public.bite_word_breakdowns ("contentId","wordId",position,"surfaceForm","contextGloss",approved) VALUES ($id,$wordId,$position,$surfaceForm,$contextGloss,$approved)',{id,wordId:a.wordId,position,surfaceForm:a.surfaceForm!,contextGloss:a.contextGloss!,approved:a.approved},t);
  }
  await execute(scope==="step"?'UPDATE public.lessons SET "foundationVocabularyEnabled"=$enabled WHERE id=$id':'UPDATE public.contents SET "wordBreakdownEnabled"=$enabled WHERE id=$id',{enabled,id},t);
  return context(scope,id,t);
}));
router.get("/steps/:id",wrap(req=>context("step",uuid(req.params.id))));
router.put("/steps/:id",saveLinks("step"));
router.get("/bites/:id",wrap(req=>context("bite",uuid(req.params.id))));
router.put("/bites/:id",saveLinks("bite"));
export default router;


