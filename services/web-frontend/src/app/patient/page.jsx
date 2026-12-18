import { redirect } from 'next/navigation';

// The section root has no page of its own: send people to its main screen instead of a 404.
export default function Page() {
  redirect('/patient/consultation');
}
