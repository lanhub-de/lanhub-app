import type { SupabaseClient } from '@supabase/supabase-js';
import type { T } from './i18n';

// Exam results with their certificates (see supabase/migrations/*_exam_results.sql).
export type ExamResult = {
  id: string; student_id: string; exam: string; level: string | null; outcome: 'passed' | 'partial' | 'failed';
  score: string | null; exam_date: string | null; note: string | null;
  file_path: string; file_name: string | null; file_type: string | null;
  uploaded_by: string; created_at: string;
  students?: { full_name: string; status: string } | null;
  profiles?: { full_name: string } | null;
  url?: string | null;
};

export const RESULT_COLUMNS =
  'id, student_id, exam, level, outcome, score, exam_date, note, file_path, file_name, file_type, uploaded_by, created_at, students(full_name, status), profiles!student_results_uploaded_by_fkey(full_name)';

export const RESULT_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

// the exams LanHub students usually sit; the field stays free text
export const EXAM_SUGGESTIONS = [
  'Goethe-Zertifikat', 'telc Deutsch', 'ÖSD Zertifikat', 'ÖIF Integrationsprüfung', 'DTZ', 'TestDaF', 'DSH',
];

// Adds one-hour links to the certificates.
export async function withResultLinks(supabase: SupabaseClient, rows: ExamResult[]): Promise<ExamResult[]> {
  if (!rows.length) return rows;
  const { data } = await supabase.storage.from('results').createSignedUrls(rows.map((r) => r.file_path), 3600);
  const url = new Map((data ?? []).map((s) => [s.path, s.signedUrl]));
  return rows.map((r) => ({ ...r, url: url.get(r.file_path) ?? null }));
}

export type ResultLabels = {
  title: string; student: string; pickStudent: string; former: string; exam: string; examHint: string; level: string;
  outcome: string; passed: string; partial: string; failed: string; score: string; scoreHint: string; date: string;
  note: string; file: string; fileHint: string; save: string; saving: string; tooBig: string; failedUpload: string; needFile: string;
};

export function resultLabels(t: T): ResultLabels {
  return {
    title: t('resAdd'), student: t('resStudent'), pickStudent: t('resPickStudent'), former: t('resFormer'),
    exam: t('resExam'), examHint: t('resExamHint'), level: t('resLevel'), outcome: t('resOutcome'),
    passed: t('res_passed'), partial: t('res_partial'), failed: t('res_failed'), score: t('resScore'), scoreHint: t('resScoreHint'),
    date: t('resDate'), note: t('resNote'), file: t('resFile'), fileHint: t('resFileHint'), save: t('resSave'), saving: t('resSaving'),
    tooBig: t('resTooBig'), failedUpload: t('resFailed'), needFile: t('resNeedFile'),
  };
}
