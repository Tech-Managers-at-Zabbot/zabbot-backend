import { QueryTypes } from "sequelize";
import { users_service_db } from "../../config/databases";

export type AdminAlertKind = "registration" | "subscription";

/**
 * Durable, idempotent admin notification events.
 * Never interrupt successful signup/Stripe processing if email infrastructure fails.
 * Disabled until database migration + SendGrid are verified in STAGING.
 */
export async function queueAdminAlert(
  kind: AdminAlertKind,
  userId: string,
  referenceId?: string,
): Promise<void> {
  if (process.env.ZABBOT_ADMIN_ALERTS_ENABLED !== "true") return;
  if (!userId || (kind === "subscription" && !referenceId)) return;
  const eventKey = kind === "registration"
    ? `registration:${userId}`
    : `subscription:${referenceId}`;
  try {
    await users_service_db.query(
      `INSERT INTO public.zabbot_admin_email_outbox
         (event_key, event_type, user_id, reference_id)
       VALUES (:eventKey, :kind, CAST(:userId AS uuid), :referenceId)
       ON CONFLICT (event_key) DO NOTHING`,
      {
        replacements: { eventKey, kind, userId, referenceId: referenceId ?? null },
        type: QueryTypes.INSERT,
      },
    );
  } catch (error) {
    // Critical user workflows must not depend on admin notification availability.
    console.error("Unable to enqueue Zabbot admin email", { eventKey, error });
  }
}
