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
