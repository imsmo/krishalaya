// modules/communication/domain/notification-event.entity.ts · a row of the GLOBAL trigger catalog
// (notification_events, no tenant_id — platform reference data, read-only in this module, Law 11).
import { NotifChannel, NotifPriority } from './communication.events';

export interface NotificationEventProps {
  code: string; defaultName: string; priority: NotifPriority; defaultChannels: NotifChannel[]; userCanOptOut: boolean; batchable: boolean;
  /** PC-56 NOTIFY-1b (0252, founder D-8): `code` / `security` are sent past the daily SMS cap; `notice` (the default) is not. */
  smsBudgetClass?: 'notice' | 'security' | 'code';
  /** PC-56 NOTIFY-1c (0253, founder D-10): WHY a member cannot switch this off — money · security · own_order; null = switchable, or locked
   *  for an earlier reason. An own_order lock is about the member's opt-out only: a tenant may still word it (`isSecurityCopy`). */
  lockClass?: LockClass | null;
}
export const LOCK_CLASSES = ['money', 'security', 'own_order'] as const;
export type LockClass = (typeof LOCK_CLASSES)[number];
export class NotificationEvent {
  private constructor(private readonly props: NotificationEventProps) {}
  static rehydrate(p: NotificationEventProps): NotificationEvent { return new NotificationEvent(p); }
  get code() { return this.props.code; }
  get priority() { return this.props.priority; }
  get defaultChannels() { return this.props.defaultChannels; }
  get userCanOptOut() { return this.props.userCanOptOut; }
  get batchable() { return this.props.batchable; }
  get lockClass(): LockClass | null { return this.props.lockClass ?? null; }
  get smsBudgetClass(): 'notice' | 'security' | 'code' { return this.props.smsBudgetClass ?? 'notice'; }
  /** The shape channel-resolution consumes. */
  toCatalog() { return { code: this.props.code, priority: this.props.priority, defaultChannels: this.props.defaultChannels, userCanOptOut: this.props.userCanOptOut }; }
  toJSON() { return { ...this.props }; }
}
