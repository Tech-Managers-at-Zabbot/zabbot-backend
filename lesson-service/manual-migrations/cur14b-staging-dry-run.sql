-- CUR-14B manual STAGING dry run only. Not a Flyway migration. Never run in production.
-- Verify Neon branch staging (br-icy-leaf-a5k3n6r7), project tight-sun-05980469,
-- direct compute ep-frosty-cell-a5pz5yvo, database users-db before execution.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DO $guard$
BEGIN
  IF current_database() <> 'users-db' OR to_regclass('public.zabbot_curriculum_staging_guard') IS NULL THEN
    RAISE EXCEPTION 'CUR-14B requires the verified staging database';
  END IF;
  IF (SELECT count(*) FROM public.zabbot_curriculum_staging_guard
      WHERE environment = 'STAGING_ONLY' AND token ~ '^[a-f0-9]{64}$') <> 1 THEN
    RAISE EXCEPTION 'Staging marker missing or invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND ((table_name='lessons' AND column_name='foundationVocabularyEnabled')
        OR (table_name='contents' AND column_name='wordBreakdownEnabled')))
    OR to_regclass('public.foundation_words') IS NOT NULL
    OR to_regclass('public.foundation_word_media') IS NOT NULL
    OR to_regclass('public.lesson_foundation_words') IS NOT NULL
    OR to_regclass('public.bite_word_breakdowns') IS NOT NULL THEN
    RAISE EXCEPTION 'CUR-14B objects already exist; inspect before any rerun';
  END IF;
END $guard$;
LOCK TABLE public.courses, public.lessons, public.contents, public.quizzes, public.content_files IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE cur14b_before ON COMMIT DROP AS
SELECT 'lessons' AS relation, count(*) AS n, md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) AS fingerprint FROM public.lessons t
UNION ALL SELECT 'contents', count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) FROM public.contents t
UNION ALL SELECT 'courses', count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) FROM public.courses t
UNION ALL SELECT 'quizzes', count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) FROM public.quizzes t
UNION ALL SELECT 'content_files', count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) FROM public.content_files t;
ALTER TABLE public.lessons ADD COLUMN "foundationVocabularyEnabled" boolean NOT NULL DEFAULT false;
ALTER TABLE public.contents ADD COLUMN "wordBreakdownEnabled" boolean NOT NULL DEFAULT false;
CREATE TABLE public.foundation_words (
  id uuid PRIMARY KEY,
  "languageId" uuid NOT NULL REFERENCES public.languages(id) ON DELETE RESTRICT,
  "stableKey" varchar(100) NOT NULL CHECK ("stableKey" ~ '^[a-z0-9][a-z0-9_-]{0,99}$'),
  "yorubaText" varchar(500) NOT NULL CHECK (length(trim("yorubaText")) > 0),
  "englishGloss" varchar(500) NOT NULL CHECK (length(trim("englishGloss")) > 0),
  "senseKey" varchar(100) NOT NULL CHECK (length(trim("senseKey")) > 0),
  "phoneticGuide" varchar(500) NOT NULL DEFAULT '',
  tones jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tones) = 'array' AND tones <@ '["Do","Re","Mi"]'::jsonb),
  "searchKey" text NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  "reviewEvidence" text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("languageId","stableKey"),
  CHECK(status <> 'approved' OR length(trim("reviewEvidence")) > 0)
);
CREATE TABLE public.foundation_word_media (
  id uuid PRIMARY KEY,
  "wordId" uuid NOT NULL REFERENCES public.foundation_words(id) ON DELETE RESTRICT,
  kind varchar(10) NOT NULL CHECK (kind IN ('image','audio')),
  voice varchar(12) NOT NULL CHECK (voice IN ('none','male','female','unspecified')),
  url text NOT NULL CHECK (url LIKE 'https://res.cloudinary.com/dgotesgcy/%'),
  sha256 varchar(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  "sourceType" varchar(20) NOT NULL CHECK ("sourceType" IN ('manual','flashcard','para','bite')),
  "sourceId" uuid,
  attribution text NOT NULL DEFAULT '',
  status varchar(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','rejected')),
  "reviewEvidence" text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("wordId",url),
  CHECK ((kind='image' AND voice='none') OR (kind='audio' AND voice<>'none')),
  CHECK (("sourceType"='manual' AND "sourceId" IS NULL) OR ("sourceType"<>'manual' AND "sourceId" IS NOT NULL)),
  CHECK (status='draft' OR length(trim("reviewEvidence"))>0)
);
CREATE TABLE public.lesson_foundation_words (
  "lessonId" uuid NOT NULL REFERENCES public.lessons(id) ON DELETE RESTRICT,
  "wordId" uuid NOT NULL REFERENCES public.foundation_words(id) ON DELETE RESTRICT,
  "displayOrder" integer NOT NULL CHECK ("displayOrder">0),
  approved boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("lessonId","wordId"), UNIQUE ("lessonId","displayOrder")
);
CREATE TABLE public.bite_word_breakdowns (
  "contentId" uuid NOT NULL REFERENCES public.contents(id) ON DELETE RESTRICT,
  "wordId" uuid NOT NULL REFERENCES public.foundation_words(id) ON DELETE RESTRICT,
  "position" integer NOT NULL CHECK ("position">0),
  "surfaceForm" varchar(500) NOT NULL CHECK(length(trim("surfaceForm"))>0),
  "contextGloss" varchar(500) NOT NULL DEFAULT '',
  approved boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("contentId","position")
);
CREATE INDEX foundation_words_language_status_idx ON public.foundation_words("languageId",status);
CREATE INDEX lesson_foundation_words_word_idx ON public.lesson_foundation_words("wordId");
CREATE INDEX bite_word_breakdowns_word_idx ON public.bite_word_breakdowns("wordId");
CREATE TEMP TABLE cur14b_after ON COMMIT DROP AS
SELECT 'lessons' AS relation, count(*) AS n, md5(coalesce(jsonb_agg(to_jsonb(t)-'foundationVocabularyEnabled' ORDER BY id)::text,'[]')) AS fingerprint FROM public.lessons t
UNION ALL SELECT 'contents', count(*),md5(coalesce(jsonb_agg(to_jsonb(t)-'wordBreakdownEnabled' ORDER BY id)::text,'[]')) FROM public.contents t
UNION ALL SELECT 'courses', count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) FROM public.courses t
UNION ALL SELECT 'quizzes', count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) FROM public.quizzes t
UNION ALL SELECT 'content_files', count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]')) FROM public.content_files t;
DO $verify$
BEGIN
  IF EXISTS (SELECT * FROM cur14b_before EXCEPT SELECT * FROM cur14b_after)
     OR EXISTS (SELECT * FROM cur14b_after EXCEPT SELECT * FROM cur14b_before) THEN
      RAISE EXCEPTION 'Existing curriculum fingerprint changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.lessons WHERE "foundationVocabularyEnabled")
      OR EXISTS (SELECT 1 FROM public.contents WHERE "wordBreakdownEnabled")
      OR EXISTS (SELECT 1 FROM public.foundation_words)
      OR EXISTS (SELECT 1 FROM public.foundation_word_media)
      OR EXISTS (SELECT 1 FROM public.lesson_foundation_words)
      OR EXISTS (SELECT 1 FROM public.bite_word_breakdowns) THEN
      RAISE EXCEPTION 'New controls must be disabled and tables empty';
  END IF;
END $verify$;
SELECT b.relation,b.n,b.fingerprint, (b.fingerprint=a.fingerprint AND b.n=a.n) AS preserved
FROM cur14b_before b JOIN cur14b_after a USING(relation) ORDER BY relation;
SELECT 'CUR-14B STAGING DRY RUN PASS; ROLLBACK follows' AS result;
ROLLBACK;
