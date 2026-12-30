import { QueryTypes } from "sequelize";
import { users_service_db } from "../../../config/databases";

interface VocabularyCatalogueRow {
  id: string;
  languageId: string;
  journeyId: string | null;
  journeyTitle: string | null;
  journeyActive: boolean | null;
  stepId: string | null;
  stepTitle: string | null;
  stepNumber: number | null;
  stepActive: boolean | null;
  customText: string | null;
  phrases: Array<{ english: string | null; yoruba: string | null }>;
}

// Read-only ADMIN projection. Never select learner data, media URLs or quiz answers.
// LEFT JOIN retains unmapped legacy vocabulary for inspection without changing it.
export const vocabularyCatalogueSql = `
SELECT c.id, c."languageId", j.id AS "journeyId", j.title AS "journeyTitle",
       j."isActive" AS "journeyActive", s.id AS "stepId", s.title AS "stepTitle",
       s."orderNumber" AS "stepNumber", s."isActive" AS "stepActive",
       c."customText",
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('english', p.value->>'englishTranslation', 'yoruba', p.value->>'yorubaText') ORDER BY p.ordinality)
         FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(c."ededunPhrases"::jsonb) = 'array'
                THEN c."ededunPhrases"::jsonb ELSE '[]'::jsonb END
         ) WITH ORDINALITY AS p(value, ordinality)
         WHERE jsonb_typeof(p.value) = 'object'
       ), '[]'::jsonb) AS phrases
FROM public.contents c
LEFT JOIN public.lessons s ON s.id = c."lessonId"
LEFT JOIN public.courses j ON j.id = s."courseId"
WHERE c."contentType" = 'normal' AND c."isGrammarRule" = false
ORDER BY j."orderNumber" NULLS LAST, j.id, s."orderNumber" NULLS LAST, s.id,
         c."displayOrder" NULLS LAST, c."createdAt", c.id
`;

export async function getVocabularyCatalogue(): Promise<VocabularyCatalogueRow[]> {
  return users_service_db.query<VocabularyCatalogueRow>(vocabularyCatalogueSql, {
    type: QueryTypes.SELECT,
  });
}
