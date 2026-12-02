import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getCurrentUser, permissionError } from '@/lib/current-user';
import { applyEdits } from '@/lib/report-revise';
import type { Report, ReportMeta } from '@/types';

// POST /api/reports/[id]/revise/apply — 修正案を報告書に反映する
// body: { edits: { id, after }[] }
// 反映前の状態を meta.revise_undo に残す（1つ前に戻せる）。PowerPoint の作り直しは画面から /drive を呼ぶ
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const me = await getCurrentUser();
  const denied = permissionError(me);
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { edits?: { id: string; after: string }[] };
  if (!Array.isArray(body.edits) || body.edits.length === 0) {
    return NextResponse.json({ error: '反映する修正がありません' }, { status: 400 });
  }
  const supabase = createServerSupabaseClient();
  const { data } = await supabase.from('reports').select('*').eq('id', params.id).single();
  if (!data) return NextResponse.json({ error: '報告書が見つかりません' }, { status: 404 });
  const report = data as Report;

  const { title, chapters, meta, changed, contentChanged } = applyEdits(report, body.edits.slice(0, 50));
  if (changed === 0) return NextResponse.json({ error: '反映できる修正がありませんでした' }, { status: 400 });

  const { revise_undo: _old, ...prevMeta } = report.meta ?? {};
  void _old;
  const { revise_undo: _drop, ...nextMeta } = meta;
  void _drop;
  const newMeta: ReportMeta = {
    ...nextMeta,
    // ページの中身を直したら「手直しあり」（チャットで更新するときに上書きの確認を出す）
    ...(contentChanged && nextMeta.report_style === '調査報告書様式' ? { hand_edited_at: new Date().toISOString() } : {}),
    revise_undo: { title: report.title, chapters: report.chapters, meta: prevMeta, at: new Date().toISOString() },
  };
  const statusReset = contentChanged && report.status !== '下書き';
  const { error } = await supabase
    .from('reports')
    .update({ title, chapters, meta: newMeta, ...(statusReset ? { status: '下書き' } : {}) })
    .eq('id', params.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data: { changed, statusReset } });
}
