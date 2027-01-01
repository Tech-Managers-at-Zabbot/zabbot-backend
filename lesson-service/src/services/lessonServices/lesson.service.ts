import { v4 } from "uuid";
import lessonRepositories, { withVocabularyCounts } from "../../repositories/lesson.repository";
import {
  errorUtilities,
  responseUtilities,
} from "../../../../shared/utilities";
import { StatusCodes } from "../../../../shared/statusCodes/statusCodes.responses";
import contentRepositories from "../../repositories/content.repository";
import { CourseResponses } from "../../responses/responses";
import quizRepositories from "../../repositories/quiz.repository";
import { uploadFile } from "../../../../shared/cloudinary/api";
import courseRepositories from "../../repositories/course.repository";
import { users_service_db } from "../../../../config/databases";
// import languageRepositories from "src/repositories/language.repository";

const getLessons = errorUtilities.withServiceErrorHandling(async () => {
  const lessons = await lessonRepositories.getLessons();
  return responseUtilities.handleServicesResponse(StatusCodes.OK, "", await withVocabularyCounts(lessons));
});

const getLesson = errorUtilities.withServiceErrorHandling(
  async (id: string) => {
    const lesson = await lessonRepositories.getLesson(id);
    if (!lesson) {
      throw errorUtilities.createError(`Lesson not found`, 404);
    }

    const [countedLesson] = await withVocabularyCounts([lesson]);
    return responseUtilities.handleServicesResponse(StatusCodes.OK, "", countedLesson);
  },
);

const getLessonsForLanguage = errorUtilities.withServiceErrorHandling(
  async (languageId: string) => {
    const getLanguageLessons =
      await lessonRepositories.getLanguageLessons(languageId);
    if (!getLanguageLessons) {
      throw errorUtilities.createError(
        CourseResponses.LESSONS_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }
    // Expose the parent Journey's ADMIN status so Step tiles can apply the
    // admin-disabled overlay even when an individual lesson remains active.
    // This only adds curriculum metadata; it does not authorize content.
    const courseIds = Array.from(
      new Set(getLanguageLessons.map((lesson: any) => lesson.courseId)),
    );
    const courses = await Promise.all(
      courseIds.map((id: string) => courseRepositories.getCourse(id)),
    );
    const courseById = new Map(
      courses.filter(Boolean).map((course: any) => [course.id, course]),
    );
    const countedLessons = await withVocabularyCounts(getLanguageLessons);
    const lessonsWithCourseAvailability = countedLessons.map((lesson: any) => ({
      ...lesson,
      course: courseById.get(lesson.courseId) || null,
    }));
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      CourseResponses.PROCESS_SUCCESSFUL,
      lessonsWithCourseAvailability,
    );
  },
);

const getLessonsForCourse = errorUtilities.withServiceErrorHandling(
  async (courseId: string) => {
    const getCourseLessons = await lessonRepositories.getLessons({ courseId });
    const course = await courseRepositories.getCourse(courseId);
    if (!getCourseLessons) {
      throw errorUtilities.createError(
        CourseResponses.LESSONS_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }

    // When gating is enabled, Journey browsing returns lesson metadata only.
    // Never include paid lesson contents in a tile listing response.
    // Access to an individual lesson's contents is checked separately.
    const enforce = process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE === "true";
    const countedLessons = await withVocabularyCounts(getCourseLessons);
    const getLessonsContents = enforce
      ? countedLessons.map((lesson: Record<string, any>) => ({
          course: course || null,
          ...lesson,
          contents: [],
        }))
      : await Promise.all(
          countedLessons.map(async (lesson: Record<string, any>) => {
            const contents = await contentRepositories.getLessonContents(lesson?.id);
            return {
              course: course || null,
              ...lesson,
              contents: contents || [],
            };
          }),
        );
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      CourseResponses.PROCESS_SUCCESSFUL,
      getLessonsContents,
    );
  },
);

const getLessonWithContents = errorUtilities.withServiceErrorHandling(
  async (lessonId: string) => {
    const lesson = await lessonRepositories.getLesson(lessonId);
    if (!lesson) {
      throw errorUtilities.createError(`Lesson not found`, 404);
    }

    const [countedLesson] = await withVocabularyCounts([lesson]);
    const contentsData = await contentRepositories.getLessonContents(lessonId);

    const contents = await Promise.all(
      contentsData.map(async (content: Record<string, any>) => {
        const contentFiles = await contentRepositories.getContentFiles(
          content.id,
        );
        return {
          ...content,
          files: contentFiles,
        };
      }),
    );

    const lessonQuizzesData = await quizRepositories.getQuizzes({ lessonId });
    // QuizRenderer receives lesson-detail data. Under server-side scoring,
    // never expose correct answers before server validation.
    const lessonQuizzes = process.env.ZABBOT_POINTS_V1_ENFORCE === "true"
      ? lessonQuizzesData.map(({ correctOption, correctAnswer, ...safe }) => safe)
      : lessonQuizzesData;

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      "Successful",
      { lesson: countedLesson, contents, lessonQuizzes },
    );
  },
);

function validatePlannedBiteCount(value: unknown) {
  if (value !== undefined && value !== null &&
      (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 250)) {
    throw errorUtilities.createError("Planned Bite count must be a whole number between 1 and 250", 400);
  }
}

const createLesson = errorUtilities.withServiceErrorHandling(
  async (lessonData: Record<string, any>) => {
    validatePlannedBiteCount(lessonData.plannedBiteCount);
    const { contents, languageId } = lessonData;
    const payload = {
      ...lessonData,
      id: v4(),
      createdAt: new Date(),
      lessonOutcomes: lessonData.outcomes,
      lessonObjectives: lessonData.objectives,
      estimatedDuration: lessonData.estimatedDuration || 0,
    };
    const newLesson = await lessonRepositories.addLesson(payload);
    if (contents && contents.length > 0) {
      for (const contentData of contents) {
        // Create content
        const newContentData = {
          id: v4(),
          lessonId: newLesson.id,
          translation: contentData.translation,
          isGrammarRule: false,
          languageId,
          sourceType: contentData.sourceType,
          customText: contentData.customText,
          ededunPhrases: contentData.ededunPhrases,
          createdAt: new Date(),
        };

        await contentRepositories.createContent(newContentData);

        // Create content files
        if (contentData.contentFiles && contentData.contentFiles.length > 0) {
          for (const fileData of contentData.contentFiles) {
            const contentFileData = {
              id: v4(),
              contentId: newContentData.id,
              contentType: fileData.contentType,
              filePath: fileData.filePath,
              description: fileData.description || null,
              createdAt: new Date(),
            };

            await contentRepositories.createContentFile(contentFileData);
          }
        }
      }
    }
    return responseUtilities.handleServicesResponse(
      StatusCodes.Created,
      "Lesson created successfully",
      newLesson,
    );
  },
);

const updateLesson = errorUtilities.withServiceErrorHandling(
  async (id: string, lessonData: Record<string, any>) => {
    validatePlannedBiteCount(lessonData.plannedBiteCount);
    const lesson = await lessonRepositories.getLesson(id);
    if (!lesson) throw errorUtilities.createError(`Lesson not found`, 404);

    lesson.updatedAt = new Date();
    lesson.title = lessonData.title;
    lesson.description = lessonData.description;

    const updatedLesson = await lessonRepositories.updateLesson({
      ...lesson,
      ...lessonData,
    });

    return updatedLesson;
  },
);

const changeLessonStatus = errorUtilities.withServiceErrorHandling(
  async (id: string, isActive?: boolean | string) => {
    if (isActive === undefined || isActive === null) {
      throw errorUtilities.createError("Lesson isActive is required", 400);
    }

    const normalizedStatus =
      typeof isActive === "string"
        ? isActive.toLowerCase() === "true"
        : Boolean(isActive);

    const updatedLesson = await lessonRepositories.updateLessonStatus(
      id,
      normalizedStatus,
    );

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      "Lesson status updated successfully",
      updatedLesson,
    );
  },
);

const updateLessonImageService = errorUtilities.withServiceErrorHandling(
  async (lessonId: string, mediaType: string, files: Record<string, any>[]) => {
    const lesson = await lessonRepositories.getLesson(lessonId);
    if (!lesson) {
      throw errorUtilities.createError(`Lesson not found`, 404);
    }
    const category = "lesson-images";
    const uploadCourseImage: any = await uploadFile(category, mediaType, files);
    if (uploadCourseImage.status === "invalid") {
      throw errorUtilities.createError(
        uploadCourseImage.message,
        StatusCodes.BadRequest,
      );
    } else if (uploadCourseImage.status === "error") {
      throw errorUtilities.createError(
        uploadCourseImage.message,
        StatusCodes.InternalServerError,
      );
    }
    const successfulUploads = uploadCourseImage.data.successful;

    const updateData = {
      lessonImg: successfulUploads[0].secure_url,
    };
    const update = await lessonRepositories.newUpdateLesson(
      lessonId,
      updateData,
    );

    if (!update) {
      throw errorUtilities.createError(
        "Unable to update Lesson Image",
        StatusCodes.BadRequest,
      );
    }
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      "Lesson image updated successfully",
      update,
    );
  },
);

const deleteLesson = errorUtilities.withServiceErrorHandling(
  async (id: string) => {
    const lesson = await lessonRepositories.getLesson(id);
    if (!lesson) {
      throw errorUtilities.createError(
        CourseResponses.LESSON_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }

    await users_service_db.transaction(async (transaction) => {
      await contentRepositories.deleteContentsByLessonIds([id], transaction);
      await quizRepositories.deleteQuizzesByLessonId(id, transaction);
      await lessonRepositories.deleteLesson(id, transaction);
    });

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      CourseResponses.PROCESS_SUCCESSFUL,
      null,
    );
  },
);

export default {
  getLessons,
  getLesson,
  createLesson,
  updateLesson,
  changeLessonStatus,
  deleteLesson,
  getLessonWithContents,
  getLessonsForLanguage,
  getLessonsForCourse,
  updateLessonImageService,
};
