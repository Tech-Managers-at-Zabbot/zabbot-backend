import { isFreePreviewLesson } from "./freePreview";

/** Canonical lesson and course activation is checked before this policy. */
export function quizCanSkipPaidEntitlement(
  role: string | undefined,
  canonicalLessonId: string,
): boolean {
  return role === "admin" || isFreePreviewLesson(canonicalLessonId);
}
