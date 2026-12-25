'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { supabaseServer } from '@/lib/supabase/server';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
// only paths inside the app
const safeReturn = (p: string) => (p.startsWith('/') && !p.startsWith('//') ? p : '/results');

// Removes a certificate: the file first (the database lets only its uploader
// or the owner do it), then its row.
export async function deleteResult(f: FormData) {
  const back = safeReturn(str(f, 'return_to'));
  const supabase = await supabaseServer();
  const { data: row } = await supabase.from('student_results').select('id, file_path').eq('id', str(f, 'id')).maybeSingle();
  if (!row) redirect(back);
  const { data: gone } = await supabase.storage.from('results').remove([row.file_path]);
  const { data: del, error } = await supabase.from('student_results').delete().eq('id', row.id).select('id');
  revalidatePath(back);
  if (error || !del?.length || !gone?.length) {
    redirect(`${back}${back.includes('?') ? '&' : '?'}e=${encodeURIComponent(error?.message ?? 'Only the teacher who uploaded it or the owner can remove it')}`);
  }
  redirect(back);
}
