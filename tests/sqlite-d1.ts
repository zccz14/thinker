import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

interface SqliteStatementWrapper {
  sql: string;
  params: SQLInputValue[];
  bind(...values: unknown[]): SqliteStatementWrapper;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean; meta: Record<string, unknown> }>;
  run(): Promise<{ success: boolean; meta: { changes: number; last_row_id: number } }>;
}

/**
 * Real SQLite-backed D1Database test harness running the exact repository SQL migrations.
 * Exercises real SQL syntax, UNIQUE/PK constraints, RETURNING clauses, and atomic db.batch().
 */
export function createSqliteD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of migrationFiles) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    raw.exec(sql);
  }

  const executeOne = (sql: string, params: SQLInputValue[]) => {
    const stmt = raw.prepare(sql);
    const trimmed = sql.trim().toUpperCase();
    const returnsRows =
      trimmed.startsWith('SELECT') ||
      trimmed.includes(' RETURNING ') ||
      trimmed.endsWith(' RETURNING');
    if (returnsRows) {
      const results = stmt.all(...params) as Record<string, unknown>[];
      return { results, changes: results.length, lastRowId: 0 };
    }
    const info = stmt.run(...params);
    return {
      results: [] as Record<string, unknown>[],
      changes: Number(info.changes ?? 0),
      lastRowId: Number(info.lastInsertRowid ?? 0),
    };
  };

  const makeStmt = (sql: string, bound: SQLInputValue[] = []): SqliteStatementWrapper => ({
    sql,
    params: bound,
    bind(...values: unknown[]) {
      return makeStmt(sql, values as SQLInputValue[]);
    },
    async first<T = Record<string, unknown>>(colName?: string) {
      const { results } = executeOne(sql, bound);
      const row = results[0];
      if (!row) return null;
      if (colName) return (row[colName] ?? null) as T | null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      const { results, changes, lastRowId } = executeOne(sql, bound);
      return {
        results: results as T[],
        success: true,
        meta: { changes, last_row_id: lastRowId },
      };
    },
    async run() {
      const { changes, lastRowId } = executeOne(sql, bound);
      return {
        success: true,
        meta: { changes, last_row_id: lastRowId },
      };
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(statements: SqliteStatementWrapper[]) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const out = [];
        for (const s of statements) {
          const { results, changes, lastRowId } = executeOne(s.sql, s.params);
          out.push({
            results,
            success: true,
            meta: { changes, last_row_id: lastRowId },
          });
        }
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 1, duration: 0 };
    },
  };

  return { db: db as unknown as D1Database, raw };
}
