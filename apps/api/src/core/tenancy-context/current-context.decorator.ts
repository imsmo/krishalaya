// core/tenancy-context/current-context.decorator.ts
// @CurrentContext() injects the per-request RequestContext (tenant, user, roles,
// permissions, shard, locale) resolved by the tenant-context middleware/AsyncLocalStorage.
import { createParamDecorator } from '@nestjs/common';
import { getRequestContext } from './request-context';
export const CurrentContext = createParamDecorator(() => getRequestContext());
