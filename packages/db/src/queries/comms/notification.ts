import * as schema from '@db/schema';

import { and, db, desc, eq, gte, inArray, isNull, ne, sql, type DbOrTxClient } from '@db/drizzle';

// PearlLMS Phase 6 — in-app notification centre queries (docs/COMMS-MODEL.md §4-5). The centre is strictly
// SELF-scoped: every read/mutation is filtered by user_id at the query layer; there is no cross-user path.

export interface NotificationRow {
  id: string;
  userId: string;
  type: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface InsertNotificationInput {
  userId: string;
  type: string;
  entityType?: string | null;
  entityId?: string | null;
}

/** Write one in-app notification row (the framework always does this, regardless of email preference). */
export async function insertNotification(
  input: InsertNotificationInput,
  client: DbOrTxClient = db
): Promise<NotificationRow> {
  const [row] = await client
    .insert(schema.notification)
    .values({
      userId: input.userId,
      type: input.type,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null
    })
    .returning();
  return row as NotificationRow;
}

/**
 * Write many in-app rows in ONE multi-row INSERT (Phase G broadcast fan-out). Callers chunk (see
 * emitNotificationBatch) and fall back to per-row inserts if a chunk fails.
 */
export async function insertNotificationsBatch(
  inputs: InsertNotificationInput[],
  client: DbOrTxClient = db
): Promise<Array<{ id: string; userId: string }>> {
  if (inputs.length === 0) return [];
  return client
    .insert(schema.notification)
    .values(
      inputs.map((input) => ({
        userId: input.userId,
        type: input.type,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null
      }))
    )
    .returning({ id: schema.notification.id, userId: schema.notification.userId });
}

/** A user's own notifications, newest first (self-scoped — caller passes the actor's own id). */
export async function listNotificationsForUser(
  userId: string,
  opts: { limit?: number; offset?: number } = {},
  client: DbOrTxClient = db
): Promise<NotificationRow[]> {
  const rows = await client
    .select()
    .from(schema.notification)
    .where(eq(schema.notification.userId, userId))
    .orderBy(desc(schema.notification.createdAt))
    .limit(opts.limit ?? 30)
    .offset(opts.offset ?? 0);
  return rows as NotificationRow[];
}

/** Count a user's unread notifications (the bell badge). */
export async function countUnreadNotifications(userId: string, client: DbOrTxClient = db): Promise<number> {
  const [row] = await client
    .select({ n: sql<number>`count(*)` })
    .from(schema.notification)
    .where(and(eq(schema.notification.userId, userId), isNull(schema.notification.readAt)));
  return Number(row?.n ?? 0);
}

/** Mark ONE notification read — scoped to the owner (a foreign id affects nothing). */
export async function markNotificationRead(id: string, userId: string, client: DbOrTxClient = db): Promise<number> {
  const rows = await client
    .update(schema.notification)
    .set({ readAt: sql`now()` })
    .where(
      and(eq(schema.notification.id, id), eq(schema.notification.userId, userId), isNull(schema.notification.readAt))
    )
    .returning({ id: schema.notification.id });
  return rows.length;
}

/**
 * Mark a user's unread notifications about ONE subject (entity_type, entity_id) read — e.g. the bell's
 * "New message" rows once the thread itself has been read elsewhere. Self-scoped by user_id.
 */
export async function markUserNotificationsReadForEntity(
  userId: string,
  entityType: string,
  entityId: string,
  client: DbOrTxClient = db
): Promise<number> {
  const rows = await client
    .update(schema.notification)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(schema.notification.userId, userId),
        eq(schema.notification.entityType, entityType),
        eq(schema.notification.entityId, entityId),
        isNull(schema.notification.readAt)
      )
    )
    .returning({ id: schema.notification.id });
  return rows.length;
}

/** Mark ALL of a user's unread notifications read. */
export async function markAllNotificationsRead(userId: string, client: DbOrTxClient = db): Promise<number> {
  const rows = await client
    .update(schema.notification)
    .set({ readAt: sql`now()` })
    .where(and(eq(schema.notification.userId, userId), isNull(schema.notification.readAt)))
    .returning({ id: schema.notification.id });
  return rows.length;
}

/**
 * Mark every recipient's unread notifications of the given types about ONE subject read — e.g. once evidence has
 * been marked, the "new evidence to mark" alert is done for every tutor who got it, not just the one who marked it.
 * Server-side only (never driven by a user-supplied id list).
 */
export async function markNotificationsReadForEntity(
  entityType: string,
  entityId: string,
  types: string[],
  client: DbOrTxClient = db
): Promise<number> {
  if (types.length === 0) return 0;
  const rows = await client
    .update(schema.notification)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(schema.notification.entityType, entityType),
        eq(schema.notification.entityId, entityId),
        inArray(schema.notification.type, types),
        isNull(schema.notification.readAt)
      )
    )
    .returning({ id: schema.notification.id });
  return rows.length;
}

/**
 * Coalescing check (docs/COMMS-MODEL.md D3): does the user already have ANOTHER unread notification for the
 * same subject (entity_type, entity_id), newer than the backstop window? If so, a further email is suppressed
 * (the in-app row still fires). `excludeId` is the just-written row so it never coalesces against itself.
 */
export async function hasRecentUnreadForEntity(
  userId: string,
  entityType: string | null,
  entityId: string,
  excludeId: string | null,
  windowMs: number,
  client: DbOrTxClient = db
): Promise<boolean> {
  const cutoffSql = sql`now() - (${windowMs} || ' milliseconds')::interval`;
  const [row] = await client
    .select({ n: sql<number>`count(*)` })
    .from(schema.notification)
    .where(
      and(
        eq(schema.notification.userId, userId),
        entityType === null ? isNull(schema.notification.entityType) : eq(schema.notification.entityType, entityType),
        eq(schema.notification.entityId, entityId),
        isNull(schema.notification.readAt),
        gte(schema.notification.createdAt, cutoffSql),
        excludeId ? ne(schema.notification.id, excludeId) : sql`true`
      )
    );
  return Number(row?.n ?? 0) > 0;
}

/**
 * Resolve lesson entity ids → their course + title, so the notification centre can build a deep link
 * (`/courses/{courseId}/lessons/{lessonId}`) and a subject line. Batched (one query for the whole page).
 * The link is a convenience — the target surface's own guards remain the access control.
 */
export async function getLessonLinkTargets(
  lessonIds: string[],
  client: DbOrTxClient = db
): Promise<Map<string, { courseId: string; title: string | null }>> {
  if (lessonIds.length === 0) return new Map();
  const rows = await client
    .select({ id: schema.lesson.id, courseId: schema.lesson.courseId, title: schema.lesson.title })
    .from(schema.lesson)
    .where(inArray(schema.lesson.id, lessonIds));
  return new Map(rows.map((r) => [r.id, { courseId: r.courseId as string, title: r.title ?? null }]));
}
