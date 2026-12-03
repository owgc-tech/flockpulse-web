// FP-293: pure and client-safe (no imports). The one place a member's display name is built.
// Never falls back to an email: the app does not show member emails (FP-293).
export function memberDisplayName(m: { id: string; first_name?: string | null; last_name?: string | null }): string {
  const name = [m.first_name, m.last_name]
    .map(part => (part ?? '').trim())
    .filter(Boolean)
    .join(' ');
  return name || `Member ${m.id.slice(0, 4)}`;
}
