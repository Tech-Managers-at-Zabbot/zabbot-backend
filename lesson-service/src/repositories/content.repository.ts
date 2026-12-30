import Contents from "../../../shared/entities/lesson-service-entities/content/content";
import { errorUtilities } from "../../../shared/utilities";
import ContentFiles from "../../../shared/entities/lesson-service-entities/contentFile/content-file";
import { Op, Sequelize, Transaction } from "sequelize";
import { users_service_db } from "../../../config/databases";

// Legacy priority and date are retained for unsequenced records. Explicit
// positions take precedence; null positions append in legacy order.
export function sortLessonContents<T extends { id: string; displayOrder?: number | null; contentType?: string; isGrammarRule?: boolean; createdAt?: Date | string }>(rows: T[]): T[] {
  const priority = (content: T) => content.contentType === "normal" ? 1 : content.isGrammarRule === true ? 2 : content.contentType === "proverbs" ? 3 : 4;
  return [...rows].sort((a, b) => {
    const ao = a.displayOrder ?? Number.MAX_SAFE_INTEGER;
    const bo = b.displayOrder ?? Number.MAX_SAFE_INTEGER;
    return ao - bo || priority(a) - priority(b) ||
      new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime() ||
      a.id.localeCompare(b.id);
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 2000 &&
    value.every(id => typeof id === "string" && UUID.test(id)) &&
    new Set(value).size === value.length;
}

const contentRepositories = {
  reorderLessonContents: async (lessonId: string, expectedOrder: unknown, orderedIds: unknown) => {
    if (!UUID.test(lessonId) || !validIds(expectedOrder) || !validIds(orderedIds) ||
        expectedOrder.length !== orderedIds.length || orderedIds.some(id => !expectedOrder.includes(id))) {
      throw errorUtilities.createError("Provide a complete, unique list of content IDs", 400);
    }

    return users_service_db.transaction(async transaction => {
      // Serialize order changes with inserts/deletes from older clients and
      // import scripts, as well as concurrent administrator reorder requests.
      await users_service_db.query("SET LOCAL lock_timeout = '5s'", { transaction });
      await users_service_db.query("LOCK TABLE public.contents IN SHARE ROW EXCLUSIVE MODE", { transaction });
      const rows = await Contents.findAll({ where: { lessonId }, raw: true, transaction });
      const actual = sortLessonContents(rows).map(content => content.id);
      if (actual.length !== expectedOrder.length || actual.some((id, i) => id !== expectedOrder[i])) {
        throw errorUtilities.createError("Content order changed. Refresh and try again.", 409);
      }
      // Clear only this lesson's positions to avoid unique-index collisions
      // during swaps. Both operations are atomic and preserve timestamps.
      await Contents.update({ displayOrder: null }, { where: { lessonId }, silent: true, transaction });
      for (const [i, id] of orderedIds.entries()) {
        const [count] = await Contents.update({ displayOrder: i + 1 }, { where: { id, lessonId }, silent: true, transaction });
        if (count !== 1) throw errorUtilities.createError("Content order changed. Refresh and try again.", 409);
      }
      return { orderedIds };
    });
  },

  // CRUD CONTENTS SESSION START
  getContents: async () => {
    try {
      const contents = await Contents.findAll();

      return contents;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error fetching contents ${error.message}`,
        500,
      );
    }
  },

  getContent: async (id: string) => {
    try {
      const content = await Contents.findByPk(id);
      return content;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error fetching content: ${error.message}`,
        500,
      );
    }
  },

  // getLessonContents: async (lessonId: string) => {
  //   try {
  //     const contents = await Contents.findAll({ where: { lessonId }, raw: true });
  //     return contents;

  //   } catch (error: any) {
  //     throw errorUtilities.createError(`Error fetching contents for this lesson: ${error.message}`, 500);
  //   }
  // },

  getLessonContents: async (lessonId: string) => {
    try {
      const contents = await Contents.findAll({
        where: { lessonId },
        raw: true,
      });

      return sortLessonContents(contents);
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error fetching contents for this lesson: ${error.message}`,
        500,
      );
    }
  },

  getLanguageContents: async (languageId: string) => {
    try {
      const contents = await Contents.findAll({
        where: { languageId },
        raw: true,
      });
      return contents;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error fetching contents for this language: ${error.message}`,
        500,
      );
    }
  },

  createContent: async (contentData: any, transaction?: Transaction) => {
    try {
      // Create a new content
      const payload = { ...contentData };
      delete payload.displayOrder;
      const newContent = await Contents.create(payload, { transaction });

      return newContent;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error creating a new content: ${error.message}`,
        500,
      );
    }
  },

  updateContent: async (
    id: string,
    contentData: any,
    transaction?: Transaction,
  ) => {
    try {
      if (!id) {
        throw errorUtilities.createError("Content id is required", 400);
      }

      const payload = { ...contentData };
      delete payload.id;
      delete payload.displayOrder;

      const [rowsUpdated, [updatedContent]] = await Contents.update(payload, {
        where: { id },
        returning: true,
        transaction,
      });

      if (rowsUpdated === 0) {
        throw errorUtilities.createError("No content updated", 400);
      }

      return updatedContent;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error updating content: ${error.message}`,
        500,
      );
    }
  },

  deleteContent: async (id: string) => {
    try {
      // Check if the content exists
      const currentContent = await Contents.findByPk(id);
      if (!currentContent) {
        throw errorUtilities.createError(`Content does not exist`, 404);
      }

      // Delete the content
      await Contents.destroy({ where: { id } });

      return { message: "Content deleted successfully" };
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error deleting content: ${error.message}`,
        500,
      );
    }
  },
  deleteContentsByLessonIds: async (
    lessonIds: string[],
    transaction?: Transaction,
  ) => {
    try {
      const lessonIdsWhere: any = { lessonId: { [Op.in]: lessonIds } };
      const contents = await Contents.findAll({
        where: lessonIdsWhere,
        attributes: ["id"],
        raw: true,
        transaction,
      });
      const contentIds = contents.map((content: any) => content.id);

      if (contentIds.length > 0) {
        const contentIdsWhere: any = { contentId: { [Op.in]: contentIds } };
        await ContentFiles.destroy({
          where: contentIdsWhere,
          transaction,
        });
      }

      await Contents.destroy({
        where: lessonIdsWhere,
        transaction,
      });
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error deleting contents for lessons: ${error.message}`,
        500,
      );
    }
  },
  // CRUD CONTENTS SESSION END

  getContentFiles: async (contentId: string) => {
    try {
      const contentFiles = await ContentFiles.findAll({
        where: { contentId },
        raw: true,
      });

      return contentFiles;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error fetching files for this content: ${error.message}`,
        500,
      );
    }
  },

  getContentFilesById: async (id: string) => {
    try {
      const contentFile = await ContentFiles.findByPk(id);
      return contentFile;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error fetching content file: ${error.message}`,
        500,
      );
    }
  },

  updateContentFile: async (id: string, contentFileData: any, transaction?: Transaction) => {
    try {
      if (!id) {
        throw errorUtilities.createError("Content file id is required", 400);
      }

      const payload = { ...contentFileData };
      delete payload.id;

      const [rowsUpdated, [updatedContentFile]] = await ContentFiles.update(payload, {
        where: { id },
        returning: true,
        transaction,
      });

      if (rowsUpdated === 0) {
        throw errorUtilities.createError("No content file updated", 400);
      }

      return updatedContentFile;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error updating content file: ${error.message}`,
        500,
      );
    }
  },

  deleteContentFile: async (id: string, transaction?: Transaction) => {
    try {
      const currentContentFile = await ContentFiles.findByPk(id, { transaction });
      if (!currentContentFile) {
        throw errorUtilities.createError("Content file does not exist", 404);
      }

      await ContentFiles.destroy({ where: { id }, transaction });

      return { message: "Content file deleted successfully" };
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error deleting content file: ${error.message}`,
        500,
      );
    }
  },

  createContentFile: async (
    contentFileData: any,
    transaction?: Transaction,
  ) => {
    try {
      const newContentFile = await ContentFiles.create(contentFileData, {
        transaction,
      });
      return newContentFile;
    } catch (error: any) {
      throw errorUtilities.createError(
        `Error creating content file: ${error.message}`,
        500,
      );
    }
  },
};

export default contentRepositories;
