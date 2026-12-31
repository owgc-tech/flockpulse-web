import { listMyAttendance } from './my-attendance.repository';
import type { MyAttendanceItem } from './my-attendance.types';

// FP-336: the caller's own attendance for the last 12 months, newest first.
// Tenant and member always come from the token (the route passes ctx.tenantId and ctx.memberId).
export async function getMyAttendance(tenantId: string, memberId: string): Promise<MyAttendanceItem[]> {
  return listMyAttendance(tenantId, memberId);
}
