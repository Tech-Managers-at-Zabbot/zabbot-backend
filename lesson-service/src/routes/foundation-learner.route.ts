import express, { Request, Response, NextFunction } from "express";
import { generalAuthFunction } from "../../../shared/middleware/authorization.middleware";
import { requireLessonEntitlement } from "../../../shared/subscription-gating/requireLessonEntitlement";
import { getLearnerFoundationVocabulary, getLearnerBiteBreakdown } from "../repositories/foundation-learner.repository";

const router=express.Router();
const noStore=(_req:Request,res:Response,next:NextFunction)=>{res.setHeader("Cache-Control","private, no-store");res.vary("Authorization");next();};
const validLessonId=(req:Request,res:Response,next:NextFunction)=>{
  const id=req.params.lessonId;
  if(typeof id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){res.status(400).json({status:"error",code:"INVALID_LESSON_ID"});return;}
  next();
};
// Always enforce current user, active curriculum and exact Step entitlement;
// do not depend on ZABBOT_SUBSCRIPTION_GATING_ENFORCE or client claims.
router.get("/:lessonId/foundation-vocabulary",noStore,generalAuthFunction,validLessonId,requireLessonEntitlement,async(req:Request,res:Response)=>{
  try {
    const lessonId=String(req.params.lessonId);
    const words=await getLearnerFoundationVocabulary(lessonId);
    res.json({data:{lessonId,words}});
  } catch(error) {
    const code=(error as {parent?:{code?:string}})?.parent?.code;
    console.error("Foundation vocabulary lookup failed",code||"unknown");
    res.status(503).json({status:"error",code:"FOUNDATION_UNAVAILABLE"});
  }
});
const validContentId=(req:Request,res:Response,next:NextFunction)=>{
  const id=req.params.contentId;
  if(typeof id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){res.status(400).json({status:"error",code:"INVALID_BITE_ID"});return;}
  next();
};
router.get("/:lessonId/bites/:contentId/word-breakdown",noStore,generalAuthFunction,validLessonId,validContentId,requireLessonEntitlement,async(req:Request,res:Response)=>{
  try {
    const lessonId=String(req.params.lessonId),contentId=String(req.params.contentId);
    const words=await getLearnerBiteBreakdown(lessonId,contentId);
    res.json({data:{lessonId,contentId,words}});
  } catch(error) {
    const code=(error as {parent?:{code?:string}})?.parent?.code;
    console.error("Bite word breakdown lookup failed",code||"unknown");
    res.status(503).json({status:"error",code:"FOUNDATION_UNAVAILABLE"});
  }
});
export default router;

