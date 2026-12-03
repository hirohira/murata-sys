'use client';

/**
 * 手直しチャット：できあがった報告書を、話すか書くかして直す
 * AIが出した修正案（直す前→直した後）を確かめて「反映」を押すと、報告書とドライブのPowerPointが直る
 * 反映したあとでも「元に戻す」で1つ前の状態に戻せる
 */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import VoiceRecorder from '@/components/VoiceRecorder';
import ReportSlidePreview from '@/components/reports/ReportSlidePreview';
import type { Report } from '@/types';

interface Edit {
  id: string;
  page: string;
  label: string;
  section: string;
  before: string;
  after: string;
}

type Entry =
  | { key: string; role: 'user'; text: string }
  | {
      key: string;
      role: 'assistant';
      text: string;
      edits: Edit[];
      selected: string[];
      state: 'proposed' | 'applying' | 'applied' | 'cancelled' | 'undone';
      note?: string;
    };

const EXAMPLES = ['誤字を直して', '3ページの説明を短くして', '原因①の見出しを「シーリングの劣化について」に', '宛名を「〇〇株式会社 御中」に'];

let seq = 0;
const nextKey = () => `e${++seq}`;

export default function ReviseReportPage() {
  const params = useParams();
  const reportId = params.id as string;
  const [report, setReport] = useState<Report | null>(null);
  const [loadError, setLoadError] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState('');
  const [canUndo, setCanUndo] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadReport = async () => {
    const res = await fetch(`/api/reports/${reportId}`);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || '報告書を読み込めませんでした');
    setReport(j.data);
    setCanUndo(!!j.data?.meta?.revise_undo);
  };

  useEffect(() => {
    loadReport().catch((e) => setLoadError(e instanceof Error ? e.message : '報告書を読み込めませんでした'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportId]);

  useEffect(() => {
    const t = setTimeout(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' }), 60);
    return () => clearTimeout(t);
  }, [entries.length, thinking]);

  const update = (key: string, patch: Partial<Extract<Entry, { role: 'assistant' }>>) =>
    setEntries((prev) => prev.map((e) => (e.key === key && e.role === 'assistant' ? { ...e, ...patch } : e)));

  const send = async (textArg?: string) => {
    const text = (textArg ?? input).trim();
    if (!text || thinking) return;
    setInput('');
    setError('');
    const history = entries.map((e) => ({ role: e.role, text: e.text }));
    setEntries((prev) => [...prev, { key: nextKey(), role: 'user', text }]);
    setThinking(true);
    try {
      const res = await fetch(`/api/reports/${reportId}/revise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction: text, history }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `修正案を作れませんでした（${res.status}）`);
      const edits = (j.data.edits || []) as Edit[];
      setEntries((prev) => [
        ...prev,
        { key: nextKey(), role: 'assistant', text: j.data.reply, edits, selected: edits.map((e) => e.id), state: 'proposed' },
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '修正案を作れませんでした');
    } finally {
      setThinking(false);
    }
  };

  // 音声入力の完了は録音開始時の関数から呼ばれるので、いつも最新の send を呼べるようにしておく
  const sendRef = useRef(send);
  sendRef.current = send;

  /** 報告書を直したあと、ドライブのPowerPointも作り直す（失敗しても報告書の修正は済んでいる） */
  const refreshDrive = async (): Promise<string | null> => {
    try {
      const d = await fetch(`/api/reports/${reportId}/drive`, { method: 'POST' });
      if (!d.ok) {
        const dj = await d.json().catch(() => ({}));
        return dj.error || 'ドライブのPowerPointを更新できませんでした';
      }
      return null;
    } catch {
      return 'ドライブのPowerPointを更新できませんでした';
    }
  };

  const apply = async (entry: Extract<Entry, { role: 'assistant' }>) => {
    const edits = entry.edits.filter((e) => entry.selected.includes(e.id)).map((e) => ({ id: e.id, after: e.after }));
    if (edits.length === 0) return;
    update(entry.key, { state: 'applying' });
    setError('');
    try {
      const res = await fetch(`/api/reports/${reportId}/revise/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ edits }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || '反映できませんでした');
      const driveError = await refreshDrive();
      await loadReport();
      const notes = [
        `${j.data.changed}か所を直しました。${driveError ? '' : 'ドライブのPowerPointも更新しました。'}`,
        j.data.statusReset ? '内容が変わったので、報告書は「下書き」に戻しました。確認依頼を出し直してください。' : '',
        driveError ? `PowerPoint：${driveError}` : '',
      ].filter(Boolean);
      update(entry.key, { state: 'applied', note: notes.join('\n') });
    } catch (e) {
      update(entry.key, { state: 'proposed' });
      setError(e instanceof Error ? e.message : '反映できませんでした');
    }
  };

  const undo = async (entryKey: string) => {
    setError('');
    try {
      const res = await fetch(`/api/reports/${reportId}/revise/undo`, { method: 'POST' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || '元に戻せませんでした');
      const driveError = await refreshDrive();
      await loadReport();
      update(entryKey, { state: 'undone', note: `元に戻しました。${driveError ? `（PowerPoint：${driveError}）` : 'ドライブのPowerPointも戻しました。'}` });
    } catch (e) {
      setError(e instanceof Error ? e.message : '元に戻せませんでした');
    }
  };

  if (loadError) {
    return (
      <div className="mx-auto max-w-2xl">
        <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>
        <Link href={`/reports/${reportId}`} className="btn btn-secondary mt-4">
          報告書に戻る
        </Link>
      </div>
    );
  }
  if (!report) return <p className="text-sm text-gray-500">読み込んでいます…</p>;

  // 最後に反映した案だけ「元に戻す」を出す
  const lastApplied = [...entries].reverse().find((e) => e.role === 'assistant' && e.state === 'applied');

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-3">
        <div className="text-sm text-gray-500">
          <Link href={`/reports/${reportId}`} className="hover:text-murata-primary">
            {report.title}
          </Link>
          <span className="mx-2">/</span>
          <span className="text-gray-900">話して直す</span>
        </div>
        <h2 className="mt-0.5 text-base font-bold text-gray-900">報告書の手直し</h2>
        <p className="mt-1 text-sm text-gray-600">
          直したい所を話すか書いて送ると、AIが修正案を出します。確かめて「反映」を押すと、報告書とドライブのPowerPointが直ります。
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* プレビュー（スマホでは開閉できる） */}
        <div className="lg:sticky lg:top-4 lg:self-start">
          <button
            type="button"
            onClick={() => setShowPreview((v) => !v)}
            className="mb-2 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-left text-sm font-medium text-gray-700 lg:hidden"
            aria-expanded={showPreview}
          >
            {showPreview ? '▲ プレビューを閉じる' : '▼ プレビューを見る（ページ番号の確認）'}
          </button>
          <div className={`${showPreview ? 'block' : 'hidden'} lg:block`}>
            <ReportSlidePreview key={report.updated_at} report={report} />
          </div>
        </div>

        {/* 手直しチャット */}
        <div>
          <div className="space-y-3 rounded-xl bg-[#eef1f6] p-3 sm:p-4" aria-live="polite">
            <div className="max-w-[90%] rounded-2xl rounded-tl-sm bg-white px-3.5 py-2.5 text-sm shadow-sm">
              <p>どこをどう直しますか？ ページ番号か見出しで場所を教えてください。</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setInput(ex)}
                    className="rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-100"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>

            {entries.map((e) =>
              e.role === 'user' ? (
                <div key={e.key} className="flex justify-end">
                  <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-[#d7f5c9] px-3.5 py-2.5 text-sm shadow-sm">{e.text}</p>
                </div>
              ) : (
                <div key={e.key} className="max-w-[96%] rounded-2xl rounded-tl-sm bg-white px-3.5 py-3 text-sm shadow-sm">
                  <p className="whitespace-pre-wrap">{e.text}</p>
                  {e.edits.length > 0 && (
                    <ul className="mt-2 space-y-2">
                      {e.edits.map((ed) => {
                        const checked = e.selected.includes(ed.id);
                        const editable = e.state === 'proposed';
                        return (
                          <li key={ed.id} className={`rounded-lg border px-3 py-2 ${checked ? 'border-gray-200' : 'border-dashed border-gray-200 opacity-50'}`}>
                            <label className="flex items-start gap-2">
                              {editable && (
                                <input
                                  type="checkbox"
                                  className="mt-1"
                                  checked={checked}
                                  onChange={() =>
                                    update(e.key, {
                                      selected: checked ? e.selected.filter((x) => x !== ed.id) : [...e.selected, ed.id],
                                    })
                                  }
                                />
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="block text-[11px] font-medium text-gray-500">
                                  {ed.page}ページ{ed.section ? `｜${ed.section}` : ''}｜{ed.label}
                                </span>
                                <span className="mt-1 block whitespace-pre-wrap rounded bg-red-50 px-2 py-1 text-[13px] text-red-800 line-through decoration-red-400">
                                  {ed.before || '（未入力）'}
                                </span>
                                <span className="mt-1 block whitespace-pre-wrap rounded bg-emerald-50 px-2 py-1 text-[13px] text-emerald-900">{ed.after || '（未入力）'}</span>
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {e.edits.length > 0 && e.state === 'proposed' && (
                    <div className="mt-3 flex gap-2">
                      <button type="button" onClick={() => void apply(e)} disabled={e.selected.length === 0} className="btn btn-accent btn-sm">
                        反映する{e.edits.length > 1 ? `（${e.selected.length}か所）` : ''}
                      </button>
                      <button type="button" onClick={() => update(e.key, { state: 'cancelled' })} className="btn btn-secondary btn-sm">
                        やめる
                      </button>
                    </div>
                  )}
                  {e.state === 'applying' && <p className="mt-2 text-gray-500">反映して、PowerPointを作り直しています…</p>}
                  {e.state === 'cancelled' && <p className="mt-2 text-gray-500">この案は反映しませんでした。</p>}
                  {(e.state === 'applied' || e.state === 'undone') && e.note && (
                    <p className="mt-2 whitespace-pre-wrap text-emerald-800">{e.note}</p>
                  )}
                  {e.state === 'applied' && lastApplied?.key === e.key && canUndo && (
                    <button type="button" onClick={() => void undo(e.key)} className="mt-2 text-xs font-medium text-murata-primary underline">
                      元に戻す
                    </button>
                  )}
                </div>
              )
            )}

            {thinking && <p className="text-sm text-gray-500">修正案を考えています…</p>}
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <div ref={bottomRef} />
          </div>

          {/* 入力欄（画面の下に固定） */}
          <div className="sticky bottom-[60px] z-30 -mx-4 mt-3 border-t border-gray-200 bg-white px-3 pb-3 pt-2 shadow-[0_-4px_12px_rgba(0,0,0,0.05)] lg:bottom-0 lg:mx-0 lg:rounded-xl lg:border">
            <div className="flex items-end gap-1.5">
              <label htmlFor="revise-input" className="sr-only">
                直したい所
              </label>
              <textarea
                id="revise-input"
                value={input}
                onChange={(ev) => setInput(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
                    ev.preventDefault();
                    void send();
                  }
                }}
                rows={2}
                placeholder="例：3ページの説明の「劣化して」を「劣化が進んで」に"
                className="form-input min-h-[64px] min-w-0 flex-1 resize-none py-2 text-[15px] leading-snug"
              />
              <button
                type="button"
                onClick={() => void send()}
                disabled={!input.trim() || thinking}
                className="h-11 flex-shrink-0 rounded-full bg-murata-primary px-4 text-sm font-bold text-white disabled:opacity-40"
              >
                送信
              </button>
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              {/* 話した内容は文字にしてそのまま送る（運転中でも1回押すだけ） */}
              <VoiceRecorder compact value="" onChange={(t) => void sendRef.current(t)} />
              <span className="text-xs text-gray-600">マイクを押して話す → もう一度押すと送信。反映は画面で確かめてから押してください。</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
