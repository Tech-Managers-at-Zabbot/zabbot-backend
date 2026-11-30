/** Guard an outbox claim before fetching its user from the same database. */
export function checkedAlertUserId(row: { user_id?: string | null; event_key: string }): string {
  const userId = row.user_id;
  if (typeof userId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    throw new Error(`Outbox event has invalid user_id: ${row.event_key}`);
  }
  if (row.event_key.startsWith("registration:") &&
      row.event_key.substring("registration:".length) !== userId) {
    throw new Error(`Registration event user_id does not match event key: ${row.event_key}`);
  }
  return userId;
}

export function isEligibleAdminAlertUser(user: { role?: unknown; isVerified?: unknown } | undefined): boolean {
  return user !== undefined && user.role === "user" && user.isVerified === true;
}
