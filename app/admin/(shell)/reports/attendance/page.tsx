import { redirect } from 'next/navigation';

// FP-320: the old Attendance Report URL now lands on the single Reports page.
export default function AttendanceReportPage() {
  redirect('/admin/reports?report=attendance-detail');
}
