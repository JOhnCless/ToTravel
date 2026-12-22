import type { Pool } from 'pg';

import { DomainError } from '../errors.js';
import type {
  HistoryEventRecord,
  HistoryListFilter,
  HistoryObjectType,
  HistoryRecordPage,
  HistoryRepository,
} from './types.js';

interface HistoryRow {
  id: string;
  action: string;
  object_type: HistoryObjectType;
  object_id: string | null;
  actor_user_id: string | null;
  actor_display: unknown;
  request_id: string | null;
  created_at: Date | string;
  before: unknown;
  after: unknown;
}

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function toHistoryRecord(row: HistoryRow): HistoryEventRecord {
  return {
    id: String(row.id),
    action: row.action,
    objectType: row.object_type,
    objectId: row.object_id,
    actorUserId: row.actor_user_id,
    actorDisplay: row.actor_display,
    requestId: row.request_id,
    createdAt: isoString(row.created_at),
    before: row.before,
    after: row.after,
  };
}

export class PostgresHistoryRepository implements HistoryRepository {
  constructor(private readonly pool: Pool) {}

  async listHistory(
    userId: string,
    tripId: string,
    filter: HistoryListFilter,
  ): Promise<HistoryRecordPage> {
    const accessible = await this.pool.query(
      `SELECT t.id FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND m.user_id = $2 AND t.deleted_at IS NULL`,
      [tripId, userId],
    );
    if (!accessible.rowCount) {
      throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
    }

    const values: unknown[] = [userId, tripId];
    let objectFilter = '';
    if (filter.object) {
      values.push(filter.object.objectType, filter.object.objectId);
      objectFilter = ` AND e.object_type = $3::audit_object_type AND e.object_id = $4`;
    }
    let cursorFilter = '';
    if (filter.cursor) {
      values.push(filter.cursor.createdAt, filter.cursor.id);
      const createdAtParameter = values.length - 1;
      const idParameter = values.length;
      cursorFilter = ` AND (
        e.created_at < $${createdAtParameter}::timestamptz
        OR (e.created_at = $${createdAtParameter}::timestamptz AND e.id < $${idParameter}::bigint)
      )`;
    }
    values.push(filter.limit + 1);
    const result = await this.pool.query<HistoryRow>(
      `SELECT e.id::text AS id, e.action, e.object_type::text AS object_type,
              e.object_id, e.actor_user_id, e.actor_display, e.request_id,
              to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
              e.before, e.after
       FROM audit_events e
       JOIN trips t ON t.id = e.trip_id AND t.deleted_at IS NULL
       JOIN memberships m ON m.trip_id = t.id AND m.active AND m.user_id = $1
       WHERE e.trip_id = $2${objectFilter}${cursorFilter}
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT $${values.length}`,
      values,
    );
    return {
      records: result.rows.slice(0, filter.limit).map(toHistoryRecord),
      hasMore: result.rows.length > filter.limit,
    };
  }
}
