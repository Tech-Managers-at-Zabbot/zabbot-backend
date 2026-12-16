import express from "express";
import { stripeControllers } from "../../controllers";
import { generalAuthFunction } from "../../../../shared/middleware/authorization.middleware";
import { JoiValidators } from "../../validations";

const router = express.Router();

router.post(
  "/create-checkout-session",
  JoiValidators.inputValidator(JoiValidators.stripeCreateCheckoutSessionSchema),
  generalAuthFunction,
  stripeControllers.createCheckoutSessionController
);

router.post("/webhook", express.raw({ type: "application/json" }), stripeControllers.stripeWebhookController)
// localhost:3010/api/v1/payments/payment-services/stripe/webhook

router.get("/plan-change-options", generalAuthFunction, stripeControllers.getPlanChangeOptionsController);

router.post(
  "/schedule-plan-change/:subscriptionId",
  generalAuthFunction,
  JoiValidators.inputValidator(JoiValidators.recurringPlanChangeSchema),
  stripeControllers.schedulePlanChangeController
);

router.post(
  "/cancel-subscription/:subscriptionId",
  generalAuthFunction,
  stripeControllers.cancelSubscriptionController
);

router.post(
  "/reactivate-subscription/:subscriptionId",
  generalAuthFunction,
  stripeControllers.reactivateSubscriptionController
);

router.post(
  "/payment-method-update-session",
  generalAuthFunction,
  stripeControllers.createPaymentMethodUpdateSessionController
);

export default router;
