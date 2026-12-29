import { redirect } from 'next/navigation';

// FP-320: the old RSVP Report URL now lands on the single Reports page.
export default function RsvpReportPage() {
  redirect('/admin/reports?report=rsvp');
}
