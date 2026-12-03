/**
 * 手直しチャット：できあがった報告書を、話した・書いた指示で直す（サーバー専用）
 *
 * 1. 報告書の「直せる所」（見出し・説明文・写真の説明・表紙・特記事項）に番号を振り、ページ番号と一緒にAIへ渡す
 * 2. AIは直す所と直した後の文だけを返す（ここでは報告書を変えない）
 * 3. 画面で「反映」を押したときに applyEdits で反映する。反映前の状態は1つ前まで戻せるよう残す
 */
import Anthropic from '@anthropic-ai/sdk';
import type { Report, ReportChapter, ReportMeta } from '@/types';
import { buildPages } from '@/lib/report-layout';
import { QUICK_MODEL } from '@/lib/quick-report';
import { stripChapterNumber } from '@/lib/chapter-numbering';

export interface EditableItem {
  id: string; // t:<章id> / d:<章id> / c:<章id>:<写真id> / m:<項目>
  page: string; // 「3」「3〜4」「表紙」など
  label: string; // 「見出し」「説明文」「写真の説明（2枚目）」「工事名」など
  section: string; // 章の見出し（表紙・特記事項は空）
  value: string;
}

export interface ProposedEdit {
  id: string;
  page: string;
  label: string;
  section: string;
  before: string;
  after: string;
}

const META_FIELDS: { key: keyof ReportMeta; label: string; where: 'cover' | 'schedule' }[] = [
  { key: 'construction_name', label: '工事名', where: 'cover' },
  { key: 'addressee', label: '宛名', where: 'cover' },
  { key: 'estimate_no', label: '見積番号', where: 'schedule' },
  { key: 'work_days', label: '工事日数', where: 'schedule' },
  { key: 'work_hours', label: '作業時間', where: 'schedule' },
  { key: 'staff_name', label: '担当者', where: 'schedule' },
  { key: 'staff_tel', label: '担当者TEL', where: 'schedule' },
];

function pageLabel(nums: number[]): string {
  if (nums.length === 0) return '';
  const a = Math.min(...nums);
  const b = Math.max(...nums);
  return a === b ? `${a}` : `${a}〜${b}`;
}

/** 報告書の直せる所の一覧（ページ順） */
export function editableItems(report: Report): EditableItem[] {
  const { pages } = buildPages(report);
  const pagesOf = new Map<string, number[]>();
  let coverPage = 1;
  let schedulePage = 0;
  pages.forEach((p, i) => {
    if (p.kind === 'cover') coverPage = i + 1;
    if (p.kind === 'schedule') schedulePage = i + 1;
    for (const id of p.chapterIds ?? []) pagesOf.set(id, [...(pagesOf.get(id) ?? []), i + 1]);
  });

  const items: EditableItem[] = [];
  const meta = report.meta ?? {};
  const survey = meta.report_style === '調査報告書様式';
  for (const f of META_FIELDS) {
    if (f.where === 'schedule' && !schedulePage) continue;
    items.push({
      id: `m:${f.key}`,
      page: f.where === 'cover' ? `${coverPage}（表紙）` : `${schedulePage}（工事日数・特記事項）`,
      label: f.label,
      section: '',
      value: String(meta[f.key] ?? ''),
    });
  }

  for (const ch of (report.chapters || []) as ReportChapter[]) {
    if (ch.key === 'cover' || ch.key === 'company') continue;
    if (ch.key === 'schedule') {
      if (!schedulePage) continue;
      items.push({ id: `d:${ch.id}`, page: `${schedulePage}（工事日数・特記事項）`, label: '特記事項の追記', section: '', value: ch.description || '' });
      continue;
    }
    const page = pageLabel(pagesOf.get(ch.id) ?? []);
    if (!page) continue; // 報告書に出ていない章
    const section = stripChapterNumber(ch.title || '');
    const special = ch.key === 'overview' ? 'はじめのページ' : ch.key === 'closing' ? 'おわりのページ' : '';
    if (!special) items.push({ id: `t:${ch.id}`, page, label: '見出し', section, value: section });
    const where = special || section;
    const captioned = (ch.photos || []).filter((ph) => (ph.caption || '').trim());
    const desc = (ch.description || '').trim();
    if (survey && !special && captioned.length > 0) {
      // 調査報告書様式：写真の下に出る文（写真の組の説明＋章の説明）を、使う人の見方どおり「説明文」として1つに扱う
      // 段が複数あるときは段ごと。章の説明は最後の段の文に続けて出るので、最後の段にまとめる
      captioned.forEach((ph, k) => {
        const last = k === captioned.length - 1;
        items.push({
          id: last ? `cd:${ch.id}:${ph.id}` : `c:${ch.id}:${ph.id}`,
          page,
          label: captioned.length > 1 ? `説明文（${k + 1}つ目）` : '説明文',
          section: where,
          value: last && desc ? `${ph.caption.trim()}\n${desc}` : ph.caption.trim(),
        });
      });
      continue;
    }
    items.push({ id: `d:${ch.id}`, page, label: special ? `${special}の一文` : '説明文', section: where, value: ch.description || '' });
    (ch.photos || []).forEach((ph, i) => {
      if (!(ph.caption || '').trim()) return;
      items.push({ id: `c:${ch.id}:${ph.id}`, page, label: `写真の説明（${i + 1}枚目）`, section: where, value: ph.caption });
    });
  }
  return items;
}

const SYSTEM = `あなたは屋根・外壁・防水工事会社（株式会社MURATA）の報告書の手直し担当です。
担当者が話した（または書いた）指示に従って、報告書の文を直します。

ルール
- 指示された所だけを直す。それ以外の文は1文字も変えない
- 「説明文」はページの写真の下に出る文。説明を足す・充実させるときは、今の説明文を残したまま、その欄の全文として書き直す
- 返事では「（空）」「欄」などの内部の言い方をせず、ページの見た目どおりに説明する
- 「○ページ」はページ番号、「原因①」などは見出しで場所を探す
- 「誤字を直して」なら誤字・脱字・変換ミスだけを直し、言い回しは変えない
- 直した後の文は、その欄の全文を書く（変える部分だけではない）
- 丁寧語・報告書の文体を保つ
- どこを直すか分からない、または当てはまる所がないときは、edits を空にして reply で短く聞き返す
- 音声入力の言い間違い（同音異義語など）は、文脈から正しく解釈する

出力はJSONのみ：
{"reply":"担当者への一言（何を直す案にしたか、または質問）","edits":[{"id":"直す所のID","after":"直した後の全文"}]}`;

function parseJson(text: string): { reply?: string; edits?: { id?: string; after?: string }[] } | null {
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(text.slice(s, e + 1));
  } catch {
    return null;
  }
}

export async function proposeRevision(
  report: Report,
  instruction: string,
  history: { role: 'user' | 'assistant'; text: string }[]
): Promise<{ reply: string; edits: ProposedEdit[] }> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('AIの設定（ANTHROPIC_API_KEY）がありません');
  const items = editableItems(report);
  const list = items
    .map((it) => `[${it.id}] ${it.page}ページ｜${it.section ? `${it.section}｜` : ''}${it.label}：${it.value || '（空）'}`)
    .join('\n');
  const recent = history
    .slice(-6)
    .map((h) => `${h.role === 'user' ? '担当者' : 'あなた'}：${h.text}`)
    .join('\n');
  const user = `【報告書】${report.title}\n【直せる所（ID・ページ・場所・今の文）】\n${list}\n${recent ? `\n【これまでのやり取り】\n${recent}\n` : ''}\n【今回の指示】${instruction}`;

  const anthropic = new Anthropic({ apiKey });
  const message = await anthropic.messages.create({
    model: QUICK_MODEL,
    max_tokens: 2000,
    system: SYSTEM,
    messages: [{ role: 'user', content: user }],
  });
  const text = message.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const got = parseJson(text);
  if (!got) throw new Error('AIの応答を読み取れませんでした。もう一度お試しください');

  const byId = new Map(items.map((it) => [it.id, it]));
  const seen = new Set<string>();
  const edits: ProposedEdit[] = [];
  for (const e of got.edits ?? []) {
    const it = typeof e?.id === 'string' ? byId.get(e.id) : undefined;
    if (!it || seen.has(it.id) || typeof e.after !== 'string') continue;
    const after = e.after.trim().slice(0, 800);
    if (after === it.value.trim()) continue;
    seen.add(it.id);
    edits.push({ id: it.id, page: it.page, label: it.label, section: it.section, before: it.value, after });
  }
  return { reply: (got.reply || '').trim().slice(0, 400) || (edits.length ? '次のように直します。' : '直す所が見つかりませんでした。'), edits };
}

/** 修正を報告書に当てはめる。直せない（存在しない）所は無視する */
export function applyEdits(
  report: Report,
  edits: { id: string; after: string }[]
): { title: string; chapters: ReportChapter[]; meta: ReportMeta; changed: number; contentChanged: boolean } {
  const chapters = JSON.parse(JSON.stringify(report.chapters || [])) as ReportChapter[];
  const meta: ReportMeta = { ...(report.meta ?? {}) };
  let changed = 0;
  let contentChanged = false;
  for (const e of edits) {
    if (typeof e?.id !== 'string' || typeof e.after !== 'string') continue;
    const after = e.after.trim().slice(0, 800);
    const [kind, a, b] = e.id.split(':');
    if (kind === 'm' && META_FIELDS.some((f) => f.key === a)) {
      (meta as Record<string, unknown>)[a] = after;
      changed++;
      continue;
    }
    const ch = chapters.find((c) => c.id === a);
    if (!ch) continue;
    if (kind === 't') ch.title = after;
    else if (kind === 'd') ch.description = after;
    else if (kind === 'c' || kind === 'cd') {
      const ph = ch.photos.find((p) => p.id === b);
      if (!ph) continue;
      ph.caption = after;
      // 最後の段の「説明文」は章の説明も含めた全文なので、章の説明欄は空にする（重ねて出さない）
      if (kind === 'cd') ch.description = '';
    } else continue;
    changed++;
    contentChanged = true;
  }
  const name = meta.construction_name?.trim();
  return { title: name ? `${name} ${report.report_type}` : report.title, chapters, meta, changed, contentChanged };
}
