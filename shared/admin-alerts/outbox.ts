import { randomUUID } from "crypto";
import { QueryTypes } from "sequelize";
import { users_service_db } from "../../config/databases";
import { alertEventKey } from "./alertPolicy";

export type AdminAlertKind = "registration" | "subscription";
export type NameChangePayload = { oldName: string; newName: string };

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
  const eventKey = alertEventKey(kind, userId, referenceId);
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

/**
 * Capture the name at the time of change, rather than looking it up later.
 * This prevents rapid successive changes from obscuring offensive names.
 * No-op when alerts are disabled; a failed email does not block a profile edit.
 */
export async function queueLeaderboardNameChangeAlert(
  userId: string,
  payload: NameChangePayload,
): Promise<void> {
  if (process.env.ZABBOT_ADMIN_ALERTS_ENABLED !== "true") return;
  if (!userId || payload.oldName === payload.newName) return;
  const eventKey = alertEventKey("name_change", userId, randomUUID());
  try {
    await users_service_db.query(
      `INSERT INTO public.zabbot_admin_email_outbox
         (event_key, event_type, user_id, payload)
       VALUES (:eventKey, 'name_change', CAST(:userId AS uuid), CAST(:payload AS jsonb))
       ON CONFLICT (event_key) DO NOTHING`,
      {
        replacements: { eventKey, userId, payload: JSON.stringify(payload) },
        type: QueryTypes.INSERT,
      },
    );
  } catch (error) {
    console.error("Unable to queue leaderboard name-change admin email", { eventKey, error });
  }
}
