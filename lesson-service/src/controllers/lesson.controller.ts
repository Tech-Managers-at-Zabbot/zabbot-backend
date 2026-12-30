import { Request, Response } from "express";
import lessonService from "../services/lessonServices/lesson.service";
import { errorUtilities, responseUtilities } from "../../../shared/utilities";
import courseService from "../services/lessonServices/course.service";
import contentRepositories from "../repositories/content.repository";
import { getVocabularyCatalogue } from "../repositories/vocabulary-catalogue.repository";

// Controller to get all lessons
export const getLessonsController = errorUtilities.withControllerErrorHandling(
  async (req: Request, res: Response) => {
    const payload = req.body;
    const lessons = await lessonService.getLessons(payload);
    return responseUtilities.responseHandler(
      res,
      lessons.message,
      lessons.statusCode,
      lessons.data,
    );
  },
);

// Controller to get a single lesson
export const getLessonController = errorUtilities.withControllerErrorHandling(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const lesson = await lessonService.getLesson(id);
    return responseUtilities.responseHandler(
      res,
      lesson.message,
      lesson.statusCode,
      lesson.data,
    );
  },
);

export const getLanguageLessonsController =
  errorUtilities.withControllerErrorHandling(
    async (req: Request, res: Response) => {
      const { languageId } = req.params;
      const lesson = await lessonService.getLessonsForLanguage(languageId);
      return responseUtilities.responseHandler(
        res,
        lesson.message,
        lesson.statusCode,
        lesson.data,
      );
    },
  );

export const getCourseLessonsController =
  errorUtilities.withControllerErrorHandling(
    async (req: Request, res: Response) => {
      const { courseId } = req.params;

      console.log("id", courseId);
      const lessons = await lessonService.getLessonsForCourse(courseId);
      return responseUtilities.responseHandler(
        res,
        lessons.message,
        lessons.statusCode,
        lessons.data,
      );
    },
  );

// Controller to create a new lesson
export const createLessonController =
  errorUtilities.withControllerErrorHandling(
    async (req: Request, res: Response) => {
      const payload = req.body;
      const lesson = await lessonService.createLesson(payload);
      return responseUtilities.responseHandler(
        res,
        lesson.message,
        lesson.statusCode,
        lesson.data,
      );
    },
  );

// Controller to update an existing lesson
export const updateLessonController =
  errorUtilities.withControllerErrorHandling(
    async (req: Request, res: Response) => {
      const { id } = req.params;
      const payload = req.body;
      const lesson = await lessonService.updateLesson(id, payload);
      return responseUtilities.responseHandler(
        res,
        lesson.message,
        lesson.statusCode,
        lesson.data,
      );
    },
  );

export const changeLessonStatusController =
  errorUtilities.withControllerErrorHandling(
    async (req: Request, res: Response) => {
      const { id } = req.params;
      const { isActive } = req.body;
      const lesson = await lessonService.changeLessonStatus(id, isActive);
      return responseUtilities.responseHandler(
        res,
        lesson.message,
        lesson.statusCode,
        lesson.data,
      );
    },
  );

export const getLessonWithContentsController =
  errorUtilities.withControllerErrorHandling(
    async (req: Request, res: Response) => {
      const { lessonId } = req.params;
      const lesson = await lessonService.getLessonWithContents(lessonId);
      return responseUtilities.responseHandler(
        res,
        lesson.message,
        lesson.statusCode,
        lesson.data,
      );
    },
  );

// Controller to delete a lesson
export const deleteLessonController =
  errorUtilities.withControllerErrorHandling(
    async (req: Request, res: Response) => {
      const { id } = req.params;
      const lesson = await lessonService.deleteLesson(id);
      return responseUtilities.responseHandler(
        res,
        lesson.message,
        lesson.statusCode,
        lesson.data,
      );
    },
  );

export const updateLessonImageController =
  errorUtilities.withControllerErrorHandling(
    async (request: Request, response: Response) => {
      const { mediaType } = request.body;
      const { lessonId } = request.params;
      const files = request.files;

      if (!files || files.length === 0 || !mediaType) {
        return responseUtilities.responseHandler(
          response,
          "No file uploaded",
          401,
        );
      }

      const uploadStatus = await lessonService.updateLessonImageService(
        lessonId,
        mediaType,
        files,
      );
      return responseUtilities.responseHandler(
        response,
        uploadStatus.message,
        uploadStatus.statusCode,
        uploadStatus.data,
      );
    },
  );

export const reorderLessonContentsController = errorUtilities.withControllerErrorHandling(
  async (req: Request, res: Response) => {
    const result = await contentRepositories.reorderLessonContents(String(req.params.lessonId), req.body?.expectedOrder, req.body?.orderedIds);
    return responseUtilities.responseHandler(res, "Content order saved", 200, result);
  },
);

// Separate ADMIN-only catalogue; does not call learner entitlement endpoints.
export const getAdminVocabularyCatalogueController = errorUtilities.withControllerErrorHandling(
  async (_req: Request, res: Response) => {
    const rows = await getVocabularyCatalogue();
    return responseUtilities.responseHandler(res, "Vocabulary catalogue", 200, rows);
  },
);
