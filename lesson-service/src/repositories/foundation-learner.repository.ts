import { QueryTypes } from "sequelize";
import { users_service_db } from "../../../config/databases";

export type FoundationMedia = { id:string; kind:"image"|"audio"; voice:"none"|"male"|"female"|"unspecified"; url:string };
export type FoundationWord = { id:string; yorubaText:string; englishGloss:string; phoneticGuide:string; tones:string[]; displayOrder:number; media:FoundationMedia[] };

// A single scoped read. Recheck active Journey/Step in the same statement so a
// concurrent ADMIN disable cannot be bypassed with a stale entitlement check.
// Not a global dictionary: the assignment must belong to this exact Step.
// A word without an approved pronunciation is not learner-visible.
export const foundationLearnerSql = `
SELECT w.id, w."yorubaText", w."englishGloss", w."phoneticGuide", w.tones,
       a."displayOrder",
       jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'voice',m.voice,'url',m.url)
         ORDER BY m.kind, m.voice, m."createdAt",m.id) AS media
FROM public.lessons l
JOIN public.courses c ON c.id=l."courseId"
JOIN public.lesson_foundation_words a ON a."lessonId"=l.id AND a.approved=true
JOIN public.foundation_words w ON w.id=a."wordId" AND w."languageId"=l."languageId" AND w.status='approved'
JOIN public.foundation_word_media m ON m."wordId"=w.id AND m.status='approved'
  AND ((m.kind='audio' AND m.voice IN ('male','female','unspecified')
        AND m.url ~ '^https://res[.]cloudinary[.]com/dgotesgcy/video/upload/[^?#[:space:]]+$')
    OR (m.kind='image' AND m.voice='none'
        AND m.url ~ '^https://res[.]cloudinary[.]com/dgotesgcy/image/upload/[^?#[:space:]]+$'))
WHERE l.id=$lessonId AND l."isActive"=true AND c."isActive"=true
  AND l."foundationVocabularyEnabled"=true
GROUP BY w.id,w."yorubaText",w."englishGloss",w."phoneticGuide",w.tones,a."displayOrder"
HAVING count(*) FILTER (WHERE m.kind='audio')>0
ORDER BY a."displayOrder",w.id
LIMIT 100
`;

export function getLearnerFoundationVocabulary(lessonId:string):Promise<FoundationWord[]> {
  return users_service_db.query<FoundationWord>(foundationLearnerSql,{bind:{lessonId},type:QueryTypes.SELECT});
}


export type BiteBreakdownWord = FoundationWord & {surfaceForm:string;contextGloss:string};

// Independent per-Bite opt-in; a Step's practice switch is deliberately not
// consulted here. Scope to the exact normal Bite AND its entitled active Step.
// A base word may legitimately appear several times at separate positions.
export const biteBreakdownSql = `
SELECT w.id,w."yorubaText",w."englishGloss",w."phoneticGuide",w.tones,
       b.position AS "displayOrder",b."surfaceForm",b."contextGloss",
       jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'voice',m.voice,'url',m.url)
         ORDER BY m.kind,m.voice,m."createdAt",m.id) AS media
FROM public.lessons l
JOIN public.courses c ON c.id=l."courseId"
JOIN public.contents bite ON bite."lessonId"=l.id AND bite."languageId"=l."languageId"
  AND bite."contentType"='normal' AND NOT bite."isGrammarRule"
JOIN public.bite_word_breakdowns b ON b."contentId"=bite.id AND b.approved=true
JOIN public.foundation_words w ON w.id=b."wordId" AND w."languageId"=l."languageId" AND w.status='approved'
JOIN public.foundation_word_media m ON m."wordId"=w.id AND m.status='approved'
  AND ((m.kind='audio' AND m.voice IN ('male','female','unspecified')
        AND m.url ~ '^https://res[.]cloudinary[.]com/dgotesgcy/video/upload/[^?#[:space:]]+$')
    OR (m.kind='image' AND m.voice='none'
        AND m.url ~ '^https://res[.]cloudinary[.]com/dgotesgcy/image/upload/[^?#[:space:]]+$'))
WHERE l.id=$lessonId AND bite.id=$contentId AND l."isActive"=true AND c."isActive"=true
  AND bite."wordBreakdownEnabled"=true
GROUP BY w.id,w."yorubaText",w."englishGloss",w."phoneticGuide",w.tones,b.position,b."surfaceForm",b."contextGloss"
HAVING count(*) FILTER (WHERE m.kind='audio')>0
ORDER BY b.position,w.id
LIMIT 100
`;

export function getLearnerBiteBreakdown(lessonId:string,contentId:string):Promise<BiteBreakdownWord[]> {
  return users_service_db.query<BiteBreakdownWord>(biteBreakdownSql,{bind:{lessonId,contentId},type:QueryTypes.SELECT});
}
