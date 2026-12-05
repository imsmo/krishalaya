// modules/identity/__tests__/kyc1c-business-gstin.spec.ts · PC-56 KYC-1c (D-8) · unit.
// A business buyer's GSTIN is kept IN FULL once its mod-36 check digit verifies (a mistyped one is refused by name), the audit keeps
// the MASK only, and the status says the GSTIN is on invoices only when it truly will be (verified AND full held).
import { BusinessKycService } from '../services/business-kyc.service';
import { GstinChecksumError } from '../domain/identity.errors';

const VALID = '27ZZSYN5678R1ZP';      // synthetic, valid check digit
const PAN = 'ZZSYN5678R';
const TYPO = '27ZZSYN5678R1ZQ';       // same, wrong check character

function make(row: Record<string, unknown> = {}) {
  const upserts: Record<string, unknown>[] = []; const audits: Record<string, unknown>[] = [];
  const repo = {
    upsert: jest.fn(async (_tx: unknown, v: Record<string, unknown>) => {
      upserts.push(v);
      return { id: 'p1', tenantId: 't', userId: 'u', businessType: v.businessType, legalName: v.legalName, gstinMasked: v.gstinMasked,
        panMasked: v.panMasked, docMediaIds: [], status: 'pending', reviewedBy: null, reviewedAt: null, rejectReason: null,
        createdAt: new Date(), updatedAt: null, createdBy: 'u', hasFullGstin: v.gstin !== null };
    }),
    getForUser: jest.fn(async () => (Object.keys(row).length ? { id: 'p1', tenantId: 't', userId: 'u', businessType: 'trader', legalName: 'Synthetic Traders',
      gstinMasked: '27•••', panMasked: 'ZZ•••', docMediaIds: [], status: 'verified', reviewedBy: 'r', reviewedAt: new Date(), rejectReason: null,
      createdAt: new Date(), updatedAt: null, createdBy: 'u', hasFullGstin: true, ...row } : null)),
  };
  const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown) => fn({})) };
  const audit = { write: jest.fn(async (_tx: unknown, a: Record<string, unknown>) => { audits.push(a); }) };
  return { svc: new BusinessKycService(uow as never, audit as never, repo as never), upserts, audits };
}

describe('KYC-1c · business buyer GSTIN', () => {
  it('a valid GSTIN is stored in full (normalised); the audit carries the mask only', async () => {
    const m = make();
    await m.svc.submit('t', 'u', { businessType: 'trader', legalName: 'Synthetic Traders', gstin: VALID.toLowerCase(), pan: PAN, docMediaIds: [] }, null);
    expect(m.upserts[0].gstin).toBe(VALID);
    expect(JSON.stringify(m.audits)).not.toContain(VALID);
    expect(JSON.stringify(m.audits)).toContain('gstinMasked');
  });
  it('a mistyped check character is refused by name and nothing is written', async () => {
    const m = make();
    await expect(m.svc.submit('t', 'u', { businessType: 'trader', legalName: 'Synthetic Traders', gstin: TYPO, pan: PAN, docMediaIds: [] }, null))
      .rejects.toBeInstanceOf(GstinChecksumError);
    expect(m.upserts).toHaveLength(0);
  });
  it('no GSTIN → nothing full stored', async () => {
    const m = make();
    await m.svc.submit('t', 'u', { businessType: 'trader', legalName: 'Synthetic Traders', pan: PAN, docMediaIds: [] }, null);
    expect(m.upserts[0].gstin).toBeNull();
  });
  it('gstinOnInvoice: verified AND full held → true; verified with a mask only → false; pending → false; none → false', async () => {
    expect((await make({ status: 'verified', hasFullGstin: true }).svc.status('t', 'u')).gstinOnInvoice).toBe(true);
    expect((await make({ status: 'verified', hasFullGstin: false }).svc.status('t', 'u')).gstinOnInvoice).toBe(false);
    expect((await make({ status: 'pending', hasFullGstin: true }).svc.status('t', 'u')).gstinOnInvoice).toBe(false);
    expect((await make().svc.status('t', 'u')).gstinOnInvoice).toBe(false);
  });
  it('the status never returns the full GSTIN', async () => {
    expect(JSON.stringify(await make({ status: 'verified' }).svc.status('t', 'u'))).not.toContain(VALID);
  });
});
