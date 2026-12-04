// modules/logistics/controllers/v1/buyer-delivery-code.controller.ts · PC-56 NOTIFY-1a (founder D-4) — THE BUYER'S OWN DELIVERY CODE.
//
// `GET /v1/orders/:id/delivery-code` → `{ data: { deliveryCode: '123456' | null, state, computedAt } }`.
// Served by LOGISTICS (which owns the sealed copy, 0251) on the buyer's order path — orders cannot import logistics (logistics imports
// orders), and the ownership answer still comes from the orders module's public service (`ShipmentService.deliveryCodeForBuyer`).
//   • ONLY the order's own buyer: a stranger (another member, another organisation) → the order's 404; seller, staff, rider → 403;
//   • only while the shipment is out for delivery (else `deliveryCode: null` with the state saying why);
//   • `Cache-Control: no-store` (no browser, proxy or service-worker copy of a live code); rate-limited per user; every read audited as a
//     fact, never the code; behind `logistics` (Law 10) like every other shipment surface.
import { Controller, Get, Param, ParseUUIDPipe, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../../../../core/auth/auth.guard';
import { FeatureFlag, FeatureFlagGuard } from '../../../../core/feature-flags/flags.guard';
import { RateLimit } from '../../../../core/http/rate-limit.guard';
import { CurrentContext } from '../../../../core/tenancy-context/current-context.decorator';
import { RequestContext } from '../../../../core/tenancy-context/request-context';
import { ShipmentService } from '../../services/shipment.service';

@Controller({ path: 'orders', version: '1' })
@UseGuards(AuthGuard, FeatureFlagGuard)
@FeatureFlag('logistics')
export class BuyerDeliveryCodeController {
  constructor(private readonly shipments: ShipmentService) {}

  @Get(':id/delivery-code')
  @RateLimit({ limit: 30, windowSec: 60, by: 'user' })
  async deliveryCode(@CurrentContext() ctx: RequestContext, @Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', new ParseUUIDPipe()) id: string) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const data = await this.shipments.deliveryCodeForBuyer(ctx.tenantId, ctx.userId, id, req.ip || null);
    return { data };
  }
}
