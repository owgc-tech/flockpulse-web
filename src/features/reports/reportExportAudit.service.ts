// FP-320: audit entry for a report export. The entry proves WHO exported WHICH report and WHEN.
// row_count and filters are reported by the browser, so they are validated hard (ids, dates and
// counts only, never free text) but not independently proven. Nothing here stops someone from
// copying the table by hand.
import { createClient } from '@supabase/supabase-js';

const REPORT_KEYS = ['rsvp', 'attendance-detail', 'attendance-matrix', 'attendance-percentage'] as const;
const GRANULARITIES = ['MEMBER', 'GROUP', 'COMMUNITY'] as const;
const MAX_ROW_COUNT = 100000;
const MAX_EVENT_TYPE_IDS = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ReportExportAuditInput {
  report_key: (typeof REPORT_KEYS)[number];
  format: 'csv';
  row_count: number;
  filters: {
    event_id?: string;
    group_id?: string;
    member_id?: string;
    date_from?: string;
    date_to?: string;
    granularity?: (typeof GRANULARITIES)[number];
    event_type_ids?: string[];
    max_percent?: number; // FP-321
  };
}

export type ReportExportAuditValidation =
  | { ok: true; value: ReportExportAuditInput }
  | { ok: false; message: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Pure: no I/O. Rebuilds the value from known keys only, so nothing else can be stored. */
export function validateReportExportAudit(body: unknown): ReportExportAuditValidation {
  const fail = (message: string): ReportExportAuditValidation => ({ ok: false, message });
  if (!isPlainObject(body)) return fail('Body must be an object');

  const { report_key, format, row_count, filters } = body;
  if (typeof report_key !== 'string' || !(REPORT_KEYS as readonly string[]).includes(report_key)) {
    return fail('report_key is not a known report');
  }
  if (format !== 'csv') return fail('format must be "csv"');
  if (typeof row_count !== 'number' || !Number.isInteger(row_count) || row_count < 0 || row_count > MAX_ROW_COUNT) {
    return fail(`row_count must be an integer from 0 to ${MAX_ROW_COUNT}`);
  }
  if (!isPlainObject(filters)) return fail('filters must be an object');

  const out: ReportExportAuditInput['filters'] = {};
  for (const [key, value] of Object.entries(filters)) {
    switch (key) {
      case 'event_id':
      case 'group_id':
      case 'member_id':
        if (!isUuid(value)) return fail(`${key} must be a UUID`);
        out[key] = value;
        break;
      case 'date_from':
      case 'date_to':
        if (!isIsoDate(value)) return fail(`${key} must be a date (YYYY-MM-DD)`);
        out[key] = value;
        break;
      case 'granularity':
        if (typeof value !== 'string' || !(GRANULARITIES as readonly string[]).includes(value)) {
          return fail('granularity must be MEMBER, GROUP or COMMUNITY');
        }
        out.granularity = value as (typeof GRANULARITIES)[number];
        break;
      case 'event_type_ids':
        if (!Array.isArray(value) || value.length > MAX_EVENT_TYPE_IDS || !value.every(isUuid)) {
          return fail(`event_type_ids must be an array of up to ${MAX_EVENT_TYPE_IDS} UUIDs`);
        }
        out.event_type_ids = value as string[];
        break;
      case 'max_percent':
        // FP-321: a finite number from 0 to 100, never text.
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
          return fail('max_percent must be a number from 0 to 100');
        }
        out.max_percent = value;
        break;
      default:
        return fail(`Unknown filter: ${key}`);
    }
  }

  return {
    ok: true,
    value: { report_key: report_key as ReportExportAuditInput['report_key'], format: 'csv', row_count, filters: out },
  };
}

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

/** Writes one audit entry. Tenant and actor come from the JWT context, never from the body. Throws if the write fails. */
export async function recordReportExport(
  tenantId: string,
  actorMemberId: string,
  input: ReportExportAuditInput,
): Promise<void> {
  const { error } = await serviceClient().rpc('write_audit_log', {
    p_tenant_id: tenantId,
    p_entity_type: 'report_export',
    p_entity_id: crypto.randomUUID(),
    p_action: 'export',
    p_actor_id: actorMemberId,
    p_before: null,
    p_after: {
      report_key: input.report_key,
      format: input.format,
      row_count: input.row_count,
      filters: input.filters,
    },
  });
  if (error) throw error;
}
