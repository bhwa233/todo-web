import { notFound, redirect } from 'next/navigation';
import { currentRole } from '@/lib/auth';
import { type PaneTab } from '../api';
import { PaneWorkspace } from '../components/PaneWorkspace';

export const dynamic = 'force-dynamic';

export default async function PanePage({ params }: { params: Promise<{ view?: string[] }> }) {
  const view = (await params).view ?? [];
  if (view.length > 1 || view.some(part => part !== 'notes' && part !== 'clipboard')) {
    notFound();
  }
  if ((await currentRole()) !== 'admin') {
    redirect('/login');
  }
  const initialTab: PaneTab = view[0] === 'clipboard' ? 'clipboard' : 'notes';
  return <PaneWorkspace initialTab={initialTab} />;
}
