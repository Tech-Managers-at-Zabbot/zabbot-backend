import { Op, Transaction } from "sequelize";
import Contents from "../../../shared/entities/lesson-service-entities/content/content";
import { errorUtilities, responseUtilities } from "../../../shared/utilities";
import Lessons from "../../../shared/entities/lesson-service-entities/lesson/lesson";
import { ContentType, LessonAttributes } from "../../../shared/databaseTypes/lesson-service-types";
import { StatusCodes } from "../../../shared/statusCodes/statusCodes.responses";

// Counts used in learner-facing Step metadata only. Do not overwrite stored
// lesson totals, learner progress, or fetch protected curriculum text.
export async function withVocabularyCounts<T extends { id: string }>(
  lessons: T[],
): Promise<Array<T & { totalContents: number }>> {
  if (lessons.length === 0) return [];
  const ids = [...new Set(lessons.map((lesson) => lesson.id))];
  const rows = await Contents.count({
    where: {
      lessonId: { [Op.in]: ids },
      contentType: ContentType.NORMAL,
      isGrammarRule: false,
    },
    group: ["lessonId"],
  });
  const countByLesson = new Map(
    rows.map((row) => [String(row.lessonId), Number(row.count)]),
  );
  return lessons.map((lesson) => ({
    ...lesson,
    totalContents: countByLesson.get(lesson.id) ?? 0,
  }));
}

const lessonRepositories = {
  getLessons: async (filter?: { courseId?: string; isActive?: boolean }) => {
    try {
      const where: any = {};
      if (typeof filter?.courseId === "string") {
        where.courseId = filter.courseId;
      }
      if (typeof filter?.isActive === "boolean") {
        where.isActive = filter.isActive;
      }

      const lessons = await Lessons.findAll({
        where,
        raw: true,
        order: [["orderNumber", "ASC"]],
      });

      return lessons;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error Fetching lessons: ${error.message}`,
        500,
      );
    }
  },

  getLessonsOnly: async (courseId: string, transaction?: Transaction) => {
    try {
      const lessons = await Lessons.findAll({
        where: { courseId },
        order: [["orderNumber", "ASC"]],
        raw: true,
        transaction,
      });

      return lessons;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error Fetching lessons: ${error.message}`,
        500,
      );
    }
  },

  deleteLessonsByCourseId: async (
    courseId: string,
    transaction?: Transaction,
  ) => {
    try {
      await Lessons.destroy({ where: { courseId }, transaction });
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error deleting lessons: ${error.message}`,
        500,
      );
    }
  },

  deleteLesson: async (id: string, transaction?: Transaction) => {
    try {
      await Lessons.destroy({ where: { id }, transaction });
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error deleting lesson: ${error.message}`,
        500,
      );
    }
  },

  getLanguageLessons: async (languageId: string) => {
    try {
      const lessons = await Lessons.findAll({
        where: { languageId },
        order: [["orderNumber", "ASC"]],
        raw: true,
      });

      return lessons;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error Fetching lessons: ${error.message}`,
        500,
      );
    }
  },

  getLesson: async (id: string, attributes?: string[]) => {
    try {
      const lesson = await Lessons.findOne({
        where: { id },
        attributes: attributes ? attributes : undefined,
        raw: true,
      });

      return lesson;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error Fetching lesson: ${error.message}`,
        500,
      );
    }
  },

  addLesson: async (lessonData: any, transaction?: Transaction) => {
    try {
      // Create a new lesson
      const newLesson = await Lessons.create(lessonData, { transaction });

      return newLesson;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error creating a new lesson: ${error.message}`,
        500,
      );
    }
  },

  updateLesson: async (lessonData: any, transaction?: Transaction) => {
    try {
      // Update the language

      const lesson = await Lessons.findByPk(lessonData.id, { transaction });
      if (!lesson) throw new Error("Lesson not found");

      const updatedLesson = await lesson.update(lessonData, { transaction });

      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        "",
        updatedLesson,
      );
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error Updating lesson: ${error.message}`,
        500,
      );
    }
  },

  newUpdateLesson: async (
    lessonId: string,
    lessonData: Partial<LessonAttributes> | any,
    transaction?: Transaction,
  ) => {
    try {
      const [updatedCount, updatedLessons] = await Lessons.update(lessonData, {
        where: { id: lessonId },
        returning: true,
        transaction,
      });

      if (updatedCount === 0) {
        throw errorUtilities.createError(
          `Lesson not found or no changes applied`,
          400,
        );
      }

      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        "Lesson image updated successfully",
        updatedLessons[0],
      );
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error updating lessonx: ${error.message}`,
        500,
      );
    }
  },

  updateLessonStatus: async (
    id: string,
    status: boolean,
    transaction?: Transaction,
  ) => {
    try {
      const lesson = await Lessons.findByPk(id, { transaction });
      if (!lesson) {
        throw errorUtilities.createError("Lesson not found", 404);
      }

      const [updatedCount, [updatedLesson]] = await Lessons.update(
        { isActive: status },
        {
          where: { id },
          returning: true,
          transaction,
        },
      );

      if (updatedCount === 0) {
        throw errorUtilities.createError("Lesson status was not updated", 400);
      }

      return updatedLesson;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error updating lesson status: ${error.message}`,
        500,
      );
    }
  },
};

export default lessonRepositories;
