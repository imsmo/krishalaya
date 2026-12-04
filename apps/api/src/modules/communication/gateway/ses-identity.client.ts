// modules/communication/gateway/ses-identity.client.ts · PC-56 NOTIFY-1c (founder D-12) · a tenant's OWN email domain, verified by Amazon SES.
//
// `CreateEmailIdentity(domain)` starts Easy DKIM and returns the three CNAME tokens the tenant publishes in its DNS; `GetEmailIdentity`
// reports whether DKIM succeeded (`DkimAttributes.Status`) and whether the identity may send. Neither call carries a secret or a person's
// data (a domain is the organisation's public name). Law 12: its own resilience policy `notify-ses-identity` (short timeout, one retry,
// breaker) — a slow SES never hangs the console; a failure is a typed refusal the page prints, never a 500. The SDK client is the same
// shape as the sender's (IRSA in production; a stub endpoint in dev/test — boot refuses one in production).
import { CreateEmailIdentityCommand, GetEmailIdentityCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { ResilienceService } from '../../../core/resilience/resilience.service';

export const SES_IDENTITY_CLIENT = Symbol('SES_IDENTITY_CLIENT');
export const SES_IDENTITY_DEP = 'notify-ses-identity';
export const SES_IDENTITY_POLICY = { timeoutMs: 5000, retries: 1, circuit: { failureThreshold: 5, resetMs: 30_000, halfOpenMax: 1 } };

export interface IdentityFacts { identityStatus: string | null; dkimStatus: string | null; dkimTokens: string[]; verifiedForSending: boolean | null }
export interface SesIdentityPort {
  create(domain: string): Promise<IdentityFacts>;
  get(domain: string): Promise<IdentityFacts | null>;
}

const factsOf = (out: { VerifiedForSendingStatus?: boolean; DkimAttributes?: { Status?: string; Tokens?: string[] }; IdentityType?: string }): IdentityFacts => ({
  identityStatus: out.VerifiedForSendingStatus === undefined ? null : out.VerifiedForSendingStatus ? 'verified_for_sending' : 'not_verified_for_sending',
  dkimStatus: out.DkimAttributes?.Status ?? null,
  dkimTokens: (out.DkimAttributes?.Tokens ?? []).map(String).slice(0, 10),
  verifiedForSending: out.VerifiedForSendingStatus ?? null,
});

export class SesIdentityClient implements SesIdentityPort {
  constructor(private readonly client: SESv2Client, private readonly resilience: ResilienceService) {
    resilience.configure(SES_IDENTITY_DEP, SES_IDENTITY_POLICY);
  }
  async create(domain: string): Promise<IdentityFacts> {
    return this.resilience.run(SES_IDENTITY_DEP, async () => {
      try {
        return factsOf(await this.client.send(new CreateEmailIdentityCommand({ EmailIdentity: domain })));
      } catch (e) {
        // the identity already exists in the account (a re-registration after a disable): read it instead
        if ((e as { name?: string })?.name === 'AlreadyExistsException') {
          return factsOf(await this.client.send(new GetEmailIdentityCommand({ EmailIdentity: domain })));
        }
        throw e;
      }
    });
  }
  async get(domain: string): Promise<IdentityFacts | null> {
    return this.resilience.run(SES_IDENTITY_DEP, async () => {
      try {
        return factsOf(await this.client.send(new GetEmailIdentityCommand({ EmailIdentity: domain })));
      } catch (e) {
        if ((e as { name?: string })?.name === 'NotFoundException') return null;
        throw e;
      }
    });
  }
}
