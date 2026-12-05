// modules/payments/__tests__/kyc1c-invoice-gstin.spec.ts · PC-56 KYC-1c (D-8) · unit.
// The tax invoice PRINTS the parties' GSTINs — full ones only (a mask is not a GSTIN). The buyer's comes from a VERIFIED business-KYC
// profile, full when the profile holds it (resolveParties COALESCEs the full value over the 0058 mask). Live proof (an order by a
// verified business buyer → trade_invoices.buyer_gstin full, GSTR-1 b2b) is identity/__tests__/kyc1c-erased-gone.integration.spec.ts.
import { DocumentPdfService } from '../services/document-pdf.service';
import { TradeInvoiceRepository } from '../repositories/trade-invoice.repository';
import { TranslationService } from '../../../core/i18n/translation.service';
import { gstr1Verdict } from '../domain/gstr1';

const SELLER = '24ZZSYN1234Q1ZL';   // synthetic, valid check digit
const BUYER = '27ZZSYN5678R1ZP';    // synthetic, valid check digit

function svc() {
  return new DocumentPdfService({ run: jest.fn() } as never, { inc: jest.fn() } as never, { isEnabled: jest.fn() } as never,
    { putGeneratedDocument: jest.fn() } as never, {} as never, {} as never, new TranslationService(), { getMine: jest.fn() } as never);
}
const INV = { invoiceNo: 'INV-2026-12-000001', orderId: 'order-1', totalMinor: '1000000', taxBreakup: { cgstMinor: '0', sgstMinor: '0', gstRateBps: 500 } };
const brand = { tenantName: 'Synthetic FPO', badgeText: 'Powered by Krishalaya' };

describe('KYC-1c · the invoice PDF prints the GSTINs', () => {
  it('prints the seller and the buyer GSTIN in full', () => {
    const text = svc().renderInvoice({ ...INV, sellerGstin: SELLER, buyerGstin: BUYER }, brand).toString('latin1');
    expect(text).toContain(`Seller GSTIN  : ${SELLER}`);
    expect(text).toContain(`Buyer GSTIN   : ${BUYER}`);
    expect(text.indexOf('Order: order-1')).toBeLessThan(text.indexOf(BUYER));
  });
  it('a masked buyer GSTIN is NOT printed as if it were one; no buyer → no buyer line', () => {
    const masked = svc().renderInvoice({ ...INV, sellerGstin: SELLER, buyerGstin: '27••••••••••R1ZP' }, brand).toString('latin1');
    expect(masked).not.toContain('Buyer GSTIN');
    const none = svc().renderInvoice({ ...INV, sellerGstin: null, buyerGstin: null }, brand).toString('latin1');
    expect(none).not.toContain('GSTIN');
  });
  it('an invoice carrying the full buyer GSTIN files as GSTR-1 b2b (a mask was excluded)', () => {
    const base = { invoiceNo: 'x', supplyType: 'inter' as const, placeOfSupplyCode: '27', totalMinor: 100n, taxableMinor: 90n, taxMinor: 10n, basisComplete: true };
    expect(gstr1Verdict({ ...base, buyerGstin: BUYER })).toEqual({ kind: 'section', section: 'b2b' });
  });
});

describe('KYC-1c · resolveParties reads the FULL GSTIN of a VERIFIED profile, the mask only as a fallback', () => {
  it('COALESCE(b.gstin, b.gstin_masked) — still filtered to verified', async () => {
    let sql = '';
    const repo = Object.create(TradeInvoiceRepository.prototype) as TradeInvoiceRepository;
    await repo.resolveParties({ query: async (q: string) => { sql = q; return { rows: [{}], rowCount: 1 }; } } as never,
      { tenantId: 't', buyerUserId: 'u', deliveryAddressId: null });
    const s = sql.replace(/\s+/g, ' ');
    expect(s).toContain('SELECT COALESCE(b.gstin, b.gstin_masked) FROM business_kyc_profiles b');
    expect(s).toContain("b.deleted_at IS NULL AND b.status = 'verified'");
  });
});
