// apps/api/jest.utc.config.js · PC-56 FOLLOW-3 G-4 (LINT-1 F6) — the GENUINE UTC unit run.
//
// jest.config.js pins `process.env.TZ = 'Asia/Kolkata'` before jest spawns its workers (CI-4), so `TZ=UTC npx jest` was IST twice:
// the earlier "api unit IST and UTC" figures were the same zone run two ways. This config loads that one (same unit project, same
// testMatch — nothing is copied) and then resets the zone to UTC, which every worker inherits. So:
//   pnpm --filter @krishalaya/api test:unit       → IST  (jest.config.js)
//   pnpm --filter @krishalaya/api test:unit:utc   → UTC  (this file; the project is named `unit-utc` so a log says which ran)
// A spec that needs a zone pins it in its own values (an explicit +05:30 instant, as the FOLLOW-1d civil-day specs do), never through
// the host zone, so it is green in both runs. A self-check spec (src/__tests__/follow3-utc-project.spec.ts) asserts the zone it runs in
// matches KV_EXPECT_TZ, which each config sets — so neither run can silently become the other again.
'use strict';
const base = require('./jest.config.js');

process.env.TZ = 'UTC';
process.env.KV_EXPECT_TZ = 'UTC';

const unit = base.projects.find((p) => p.displayName === 'unit');
if (!unit) throw new Error('jest.utc.config.js: jest.config.js has no `unit` project');

module.exports = { projects: [{ ...unit, displayName: 'unit-utc' }] };
