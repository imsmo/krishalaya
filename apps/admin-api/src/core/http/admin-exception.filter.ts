// apps/admin-api/src/core/http/admin-exception.filter.ts · PC-56 FOLLOW-1d (D-1, F-6) · the god-mode realm's ONE global exception
// filter, and deliberately a minimal one.
//
// Until this file admin-api had no `@Catch` anywhere, so every error that was not an `HttpException` became Nest's bare 500 — including
// the database's own refusals. A CHECK the database enforces (0115's fairness gate, 23514) is a refusal of the REQUEST, not a fault of
// the server: an operator shown "Internal server error" retries it or files a bug, and neither helps.
//
// What it does, and nothing more:
//   • a Postgres refusal is mapped to a TYPED status and code —
//       23514 check_violation        → 409 DB_CHECK_REFUSED      (a rule of the data refused the change)
//       23505 unique_violation       → 409 DB_DUPLICATE          (it already exists)
//       42501 insufficient_privilege → 403 DB_PRIVILEGE_REFUSED  (this realm's role may not do that)
//     The body is `{ code, message }` only: NO SQL, no constraint, table or column name, no `detail` (which echoes row values). The
//     constraint name is logged server-side, where an engineer can read it.
//   • everything else is handed to Nest's own BaseExceptionFilter unchanged: every typed `HttpException` (the modules' DomainHttpErrors)
//     keeps its status and body, and an unknown error stays a 500 with Nest's fixed body — no message, no stack, no detail.
import { ArgumentsHost, Catch, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

export interface MappedDbError { status: HttpStatus; body: { code: string; message: string } }

const DB_REFUSALS: Readonly<Record<string, MappedDbError>> = Object.freeze({
  '23514': { status: HttpStatus.CONFLICT, body: { code: 'DB_CHECK_REFUSED', message: 'A data rule refused this change. Nothing was saved.' } },
  '23505': { status: HttpStatus.CONFLICT, body: { code: 'DB_DUPLICATE', message: 'This already exists. Nothing was saved.' } },
  '42501': { status: HttpStatus.FORBIDDEN, body: { code: 'DB_PRIVILEGE_REFUSED', message: 'This realm may not make this change. Nothing was saved.' } },
});

/** A node-postgres error: a plain Error carrying a five-character SQLSTATE in `code` (and `severity`, set by the server). */
function sqlState(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { code?: unknown; severity?: unknown };
  return typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code) && typeof e.severity === 'string' ? e.code : null;
}

/** Pure: the typed answer for a database refusal this realm maps, else null (the caller falls through to Nest). Copies, never shares. */
export function mapDatabaseError(err: unknown): MappedDbError | null {
  const state = sqlState(err);
  const m = state ? DB_REFUSALS[state] : undefined;
  return m ? { status: m.status, body: { ...m.body } } : null;
}

@Catch()
export class AdminExceptionFilter extends BaseExceptionFilter {
  private readonly log = new Logger('AdminExceptionFilter');

  catch(err: unknown, host: ArgumentsHost): void {
    const mapped = mapDatabaseError(err);
    if (mapped && host.getType() === 'http') {
      const http = host.switchToHttp();
      const req = http.getRequest<{ method?: string; originalUrl?: string; url?: string }>();
      const e = err as { code?: string; constraint?: string };
      this.log.warn(`${mapped.status} ${mapped.body.code} (sqlstate ${e.code}${e.constraint ? `, ${e.constraint}` : ''}) on ${req?.method} ${req?.originalUrl ?? req?.url}`);
      http.getResponse<{ status(n: number): { json(b: unknown): void } }>().status(mapped.status).json(mapped.body);
      return;
    }
    super.catch(err, host);
  }
}
