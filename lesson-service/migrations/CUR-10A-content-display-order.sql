-- Additive migration. Apply to the intended database before deploying CUR-10A backend.
-- NULL preserves legacy ordering. New/imported content can specify explicit positions.
ALTER TABLE public.contents ADD COLUMN IF NOT EXISTS "displayOrder" integer;
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.contents'::regclass AND conname='contents_display_order_positive') THEN
    ALTER TABLE public.contents ADD CONSTRAINT contents_display_order_positive CHECK ("displayOrder" IS NULL OR "displayOrder" > 0);
  END IF;
END $migration$;
CREATE UNIQUE INDEX IF NOT EXISTS contents_lesson_display_order_uq ON public.contents ("lessonId", "displayOrder") WHERE "displayOrder" IS NOT NULL;
