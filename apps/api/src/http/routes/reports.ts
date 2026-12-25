/** apps/api/src/http/routes/reports.ts — the reports of a period, and the same numbers as a spreadsheet. Read only; no reader is named. */
import type { DashboardRoute, Ctx } from '../kernel.ts';
import { HttpError } from '../kernel.ts';
import { mayReach } from '../editorAccess.ts';
import { readUiLang } from '../../domain/auth/uiLang.ts';
import { REPORT_CSV_EN } from '../../i18n/reports.en.ts';
import { REPORT_CSV_HE } from '../../i18n/reports.he.ts';
import { toCsv } from '../../lib/csvExport.ts';
import { readPeriod, type Period } from '../../domain/reports/period.ts';
import { REPORT_PARTS, readReport, reportRows, type ReportPart } from '../../domain/reports/service.ts';

function periodOf(ctx: Ctx): Period {
  const p = readPeriod({ range: ctx.query['range'], from: ctx.query['from'], to: ctx.query['to'] }, ctx.now);
  if (typeof p === 'string') throw new HttpError(400, p, 'the period cannot be read');
  return p;
}

const worksOnAutomations = (who: Ctx['principal']): boolean => mayReach(who, 'GET', '/api/automations');

export const REPORT_ROUTES: readonly DashboardRoute[] = [
  { method: 'GET', url: '/api/reports', auth: 'session', capability: 'read', handler: async (ctx) => { const p = periodOf(ctx); return ctx.tenant((tx) => readReport(tx, ctx.principal.tenantId, p, worksOnAutomations(ctx.principal))); } },
  {
    method: 'GET', url: '/api/reports/export.csv', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const p = periodOf(ctx), part = ctx.query['part'] as ReportPart;
      if (!REPORT_PARTS.includes(part)) throw new HttpError(400, 'part_invalid', 'no such table');
      const rows = await ctx.tenant((tx) => reportRows(tx, ctx.principal.tenantId, p, part));
      ctx.reply.header('content-type', 'text/csv; charset=utf-8');
      ctx.reply.header('content-disposition', `attachment; filename="report-${part}-${p.from}-${p.to}.csv"`);
      const english = await readUiLang(ctx.deps.db, ctx.principal.user.id) === 'en';
      return toCsv((english ? REPORT_CSV_EN : REPORT_CSV_HE)[part], rows);
    },
  },
];
