import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getCurrentUser, permissionError } from '@/lib/current-user';
import { editableItems, proposeRevision } from '@/lib/report-revise';
import type { Report } from '@/types';

export const maxDuration = 60;

async function loadReport(id: string) {
  const supabase = createServerSupabaseClient();
  const { data } = await supabase.from('reports').select('*, project:projects(*)').eq('id', id).single();
  return data as Report | null;
}

// GET /api/reports/[id]/revise — 直せる所の一覧（画面の確認用）
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const me = await getCurrentUser();
  const denied = permissionError(me);
  if (denied) return denied;
  const report = await loadReport(params.id);
  if (!report) return NextResponse.json({ error: '報告書が見つかりません' }, { status: 404 });
  return NextResponse.json({ data: { items: editableItems(report), canUndo: !!report.meta?.revise_undo } });
}

// POST /api/reports/[id]/revise — 指示から修正案を作る（報告書はまだ変えない）
// body: { instruction, history?: {role, text}[] }
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const me = await getCurrentUser();
  const denied = permissionError(me);
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { instruction?: string; history?: { role: 'user' | 'assistant'; text: string }[] };
  const instruction = (body.instruction || '').trim().slice(0, 1000);
  if (!instruction) return NextResponse.json({ error: '指示を入力してください' }, { status: 400 });
  const report = await loadReport(params.id);
  if (!report) return NextResponse.json({ error: '報告書が見つかりません' }, { status: 404 });
  const history = Array.isArray(body.history)
    ? body.history
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
        .map((h) => ({ role: h.role, text: h.text.slice(0, 500) }))
    : [];
  try {
    const result = await proposeRevision(report, instruction, history);
    return NextResponse.json({ data: result });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '修正案を作れませんでした' }, { status: 500 });
  }
}
