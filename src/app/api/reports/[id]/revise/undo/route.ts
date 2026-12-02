import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getCurrentUser, permissionError } from '@/lib/current-user';
import type { Report } from '@/types';

// POST /api/reports/[id]/revise/undo — 手直しチャットで最後に反映した修正を取り消す（1つ前の状態に戻す）
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const me = await getCurrentUser();
  const denied = permissionError(me);
  if (denied) return denied;
  const supabase = createServerSupabaseClient();
  const { data } = await supabase.from('reports').select('*').eq('id', params.id).single();
  if (!data) return NextResponse.json({ error: '報告書が見つかりません' }, { status: 404 });
  const undo = (data as Report).meta?.revise_undo;
  if (!undo) return NextResponse.json({ error: '元に戻せる修正がありません' }, { status: 400 });
  const { error } = await supabase
    .from('reports')
    .update({ title: undo.title, chapters: undo.chapters, meta: undo.meta })
    .eq('id', params.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data: { ok: true } });
}
