import { isAdminTier } from '@/src/lib/auth/middleware';
import type { Role } from '@/src/lib/auth/middleware';

// FP-293: GET /api/tenant/settings is open to every role (the phone reads name, logo and
// the RSVP nudge days; FP-335 follow-up: also the feedback on/off value, which the phone's
// create and edit event screens need). Admin tier gets everything as before; everyone else
// (and any unknown role, fail-closed) gets only those six fields.
export interface TenantSettingsPublicFields {
  name: string;
  logo_url: string | null;
  rsvp_nudge_days_1: number;
  rsvp_nudge_days_2: number;
  rsvp_nudge_days_3: number;
  feedback_enabled: boolean;
}

export function shapeTenantSettingsForViewer<T extends TenantSettingsPublicFields>(
  settings: T,
  role: Role
): T | TenantSettingsPublicFields {
  if (isAdminTier(role)) return settings;
  return {
    name: settings.name,
    logo_url: settings.logo_url,
    rsvp_nudge_days_1: settings.rsvp_nudge_days_1,
    rsvp_nudge_days_2: settings.rsvp_nudge_days_2,
    rsvp_nudge_days_3: settings.rsvp_nudge_days_3,
    feedback_enabled: settings.feedback_enabled,
  };
}
