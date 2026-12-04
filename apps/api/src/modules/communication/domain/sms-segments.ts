// modules/communication/domain/sms-segments.ts · PC-56 TENANT-8a · W181's segment counter, in the TENANT realm.
// PC-56 NOTIFY-1b: the counting itself now lives in core/notify/sms-segments.ts (the SMS budget needs it outside this module) and is
// re-exported here unchanged; the authoring-time segment budget stays with the authoring plane.
export { encodingOf, unitsOf, segmentsFor } from '../../../core/notify/sms-segments';
export type { SmsEncoding, SegmentCount } from '../../../core/notify/sms-segments';

/** W181's cap (W102's words): "limit ≤2 unless critical". Two segments is the working budget for an ordinary notification; a critical
 *  event may exceed it, because an OTP or a dispute notice that is TRUNCATED to save a fraction of a rupee is a message
 *  that failed at the only job it had. The cap is a refusal at authoring time and never a truncation at send time. */
export const SEGMENT_BUDGET = 2;

export function exceedsSegmentBudget(segments: number, priority: string): boolean {
  if (priority === 'critical') return false;
  return segments > SEGMENT_BUDGET;
}
