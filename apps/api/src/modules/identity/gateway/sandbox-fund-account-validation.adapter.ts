// modules/identity/gateway/sandbox-fund-account-validation.adapter.ts · DEV/TEST-ONLY ₹1 check. Never in production (BANK_VAULT_KIND=
// sandbox is refused at boot). It answers `created`, and a fetch answers `completed · active` with NO registered name — so the name
// rule (fail closed: a missing name is never a match) files every sandbox account for a second person. Nothing is deposited anywhere.
import { randomUUID } from 'node:crypto';
import { FundAccountValidator, FavResult } from './fund-account-validation.port';
import { FundAccountError } from './fund-account-tokeniser.port';

export class SandboxFundAccountValidator implements FundAccountValidator {
  readonly providerCode = 'sandbox';
  constructor(isProduction: boolean) {
    if (isProduction) throw new FundAccountError('sandbox bank check must never run in production');
  }
  async requestValidation(): Promise<FavResult> {
    return { favId: `fav_sbx${randomUUID().replace(/-/g, '').slice(0, 14)}`, status: 'created', accountStatus: null, registeredName: null, nameMatchScore: null, utr: null, failureReason: null };
  }
  async fetchValidation(favId: string): Promise<FavResult> {
    return { favId, status: 'completed', accountStatus: 'active', registeredName: null, nameMatchScore: null, utr: null, failureReason: null };
  }
}
