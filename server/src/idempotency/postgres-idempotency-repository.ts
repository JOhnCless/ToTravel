import type { Pool, PoolClient } from 'pg';

import { DomainError } from '../errors.js';

export interface IdempotentRequest {
  userId: string;
  endpoint: string;
  key: string;
  requestHash: string;
}

export interface IdempotentResponse<T> {
  statusCode: number;
  body: T;
}

export interface IdempotentExecution<T> extends IdempotentResponse<T> {
  replayed: boolean;
}

interface IdempotencyRow {
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}

export class PostgresIdempotencyRepository {
  constructor(private readonly pool: Pool) {}

  async execute<T>(
    request: IdempotentRequest,
    operation: (client: PoolClient) => Promise<IdempotentResponse<T>>,
  ): Promise<IdempotentExecution<T>> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `INSERT INTO idempotency_records (user_id, endpoint, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, endpoint, idempotency_key) DO NOTHING
         RETURNING user_id`,
        [request.userId, request.endpoint, request.key, request.requestHash],
      );

      if (!inserted.rowCount) {
        const existing = await client.query<IdempotencyRow>(
          `SELECT request_hash, response_status, response_body
           FROM idempotency_records
           WHERE user_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
          [request.userId, request.endpoint, request.key],
        );
        const record = existing.rows[0];
        if (!record) throw new Error('幂等请求冲突后记录不存在');
        if (record.request_hash !== request.requestHash) {
          throw new DomainError('IDEMPOTENCY_KEY_REUSED', '同一幂等键不能用于不同的请求内容', 409);
        }
        if (record.response_status === null) {
          throw new DomainError('DEPENDENCY_UNAVAILABLE', '首次幂等请求尚未完成，请稍后重试', 503);
        }
        await client.query('COMMIT');
        return {
          statusCode: record.response_status,
          body: record.response_body as T,
          replayed: true,
        };
      }

      const response = await operation(client);
      if (
        !Number.isInteger(response.statusCode) ||
        response.statusCode < 100 ||
        response.statusCode > 599
      ) {
        throw new Error('幂等响应状态码无效');
      }
      await client.query(
        `UPDATE idempotency_records
         SET response_status = $4, response_body = $5::jsonb, completed_at = now()
         WHERE user_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
        [
          request.userId,
          request.endpoint,
          request.key,
          response.statusCode,
          JSON.stringify(response.body ?? null),
        ],
      );
      await client.query('COMMIT');
      return { ...response, replayed: false };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
