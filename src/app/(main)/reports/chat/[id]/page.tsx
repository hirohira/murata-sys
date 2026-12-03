'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import VoiceRecorder from '@/components/VoiceRecorder';
import ProjectPhotoPicker from '@/components/reports/ProjectPhotoPicker';
import VoiceCamera, { type VoiceShot } from '@/components/reports/VoiceCamera';
import MarkedImage from '@/components/reports/MarkedImage';
import PhotoMarkEditor from '@/components/reports/PhotoMarkEditor';
import type { PhotoMark } from '@/lib/photo-marks';
import { transcribeBlob } from '@/lib/audio-recording';
import { SURVEY_CLOSING_DEFAULT } from '@/lib/report-pages-survey';
import { resizeForUpload } from '@/lib/compress-photo';
import {
  CHAT_SECTIONS,
  fixedText,
  cleanTranscript,
  SECTION_BY_KEY,
  currentSection,
  isCreateRequest,
  newMessageId,
  nextSectionIndex,
  parseChat,
  sectionLabel,
  type ChatMessage,
  type FixedTextKind,
  type ChatPhoto,
  type ChatSectionKey,
  type ReportChat,
} from '@/lib/report-chat';
import type { ChapterPhoto, Project, ReportPhoto } from '@/types';

type SaveState = 'saved' | 'saving' | 'error' | 'conflict';

interface PendingUpload {
  files: File[];
  previews: string[];
  slots: (ChatPhoto | null)[];
  status: ('uploading' | 'done' | 'error')[];
  errors: (string | undefined)[];
  category: string;
  method: 'camera' | 'select' | 'inapp';
}

interface Result {
  id: string;
  ai: boolean;
  aiError: string | null;
  drive: { url: string; name: string } | null;
  driveError: string | null;
  updated: boolean; // 前に作った報告書を置き換えた
  statusReset: boolean; // 確認中・承認済みだったので下書きに戻した
}

const GEN_STEPS = ['投稿を読み取り、AIが見出しと説明文を整えています', 'PowerPointを作ってドライブに保存しています'];

function hhmm(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function ChatReportPage({ params }: { params: { id: string } }) {
  const [chat, setChat] = useState<(ReportChat & { project: Project }) | null>(null);
  const [loadError, setLoadError] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [myName, setMyName] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [pending, setPending] = useState<Record<string, PendingUpload>>({});
  const [input, setInput] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [topicId, setTopicId] = useState<string | null>(null);
  const [topicText, setTopicText] = useState('');
  const [generating, setGenerating] = useState(false);
  const [genStep, setGenStep] = useState(0);
  const [genError, setGenError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [notice, setNotice] = useState('');

  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;
  const updatedAtRef = useRef<string | null>(null);
  // アップ中の写真（ファイルと、アップが済んだ写真）。状態の更新を待たずに読めるよう ref で持つ
  const uploadsRef = useRef<Record<string, { files: File[]; slots: (ChatPhoto | null)[]; notes: (string | undefined)[] }>>({});
  const [voiceCamOpen, setVoiceCamOpen] = useState(false);
  // 解説を文字にしている写真（`${投稿id}:${番号}`）
  const [transcribing, setTranscribing] = useState<Record<string, boolean>>({});
  // 文字にできなかった写真（`${投稿id}:${番号}` → 理由）と、やり直し用の音声
  const [noteErrors, setNoteErrors] = useState<Record<string, string>>({});
  const voiceBlobsRef = useRef<Record<string, Blob[]>>({});
  const [markEdit, setMarkEdit] = useState<{ msgId: string; path: string; src: string; marks: PhotoMark[] } | null>(null);
  const [noteEdit, setNoteEdit] = useState<{ msgId: string; idx: number; text: string } | null>(null);
  const pendingRef = useRef<Record<string, PendingUpload>>({});
  const bottomRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);

  // ── 読み込み ──
  useEffect(() => {
    (async () => {
      try {
        const [c, me] = await Promise.all([
          fetch(`/api/report-chats/${params.id}`).then(async (r) => {
            const j = await r.json();
            if (!r.ok) throw new Error(j.error || 'チャットを読み込めませんでした');
            return j.data;
          }),
          fetch('/api/me')
            .then((r) => r.json())
            .catch(() => ({})),
        ]);
        setChat(c);
        setMessages(Array.isArray(c.messages) ? c.messages : []);
        updatedAtRef.current = c.updated_at;
        setMyName(me?.data?.name || '');
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : 'チャットを読み込めませんでした');
      }
    })();
  }, [params.id]);

  // 新しい投稿が来たら、その投稿の所へスクロールする（途中の区分に足したときはその位置、ふだんは一番下）
  const count = messages.length;
  // 「ページを直す」で手直しがある報告書を更新するときの確認
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const focusRef = useRef<string | null>(null);
  const scrollToMessage = (id: string) => {
    setTimeout(() => document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  };
  useEffect(() => {
    const focus = focusRef.current;
    focusRef.current = null;
    if (focus) {
      scrollToMessage(focus);
      return;
    }
    // 入力欄は画面の下に固定しているので、ページの一番下までスクロールする
    const id = setTimeout(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' }), 50);
    return () => clearTimeout(id);
  }, [count, generating, result, genError, confirmOverwrite]);

  // 投稿先の区分（区分のラベルを押すと、前の区分にも写真やコメントを足せる）
  const [targetId, setTargetId] = useState<string | null>(null);
  const targetRef = useRef<string | null>(null);
  targetRef.current = targetId;
  const targetOf = (list: ChatMessage[]): Extract<ChatMessage, { kind: 'section' }> | null => {
    const t = targetRef.current ? list.find((m) => m.id === targetRef.current) : undefined;
    return t && t.kind === 'section' ? t : currentSection(list);
  };
  const chooseTarget = (id: string) => {
    targetRef.current = id;
    setTargetId(id);
  };

  // ── 保存（投稿のたびに少し待ってまとめて保存。保存中に変わったら続けて保存） ──
  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saveNow = useCallback(async (): Promise<boolean> => {
    if (savingRef.current) {
      dirtyRef.current = true;
      return false;
    }
    savingRef.current = true;
    dirtyRef.current = false;
    setSaveState('saving');
    try {
      const res = await fetch(`/api/report-chats/${params.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: messagesRef.current, updated_at: updatedAtRef.current }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setSaveState('conflict');
        return false;
      }
      if (!res.ok) throw new Error(json.error);
      updatedAtRef.current = json.data.updated_at;
      setSaveState('saved');
      return true;
    } catch {
      setSaveState('error');
      return false;
    } finally {
      savingRef.current = false;
      if (dirtyRef.current) setTimeout(() => void saveNow(), 0);
    }
  }, [params.id]);

  const scheduleSave = useCallback(() => {
    setSaveState('saving');
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveNow(), 600);
  }, [saveNow]);

  /** 投稿を変更して保存（messagesRef も即時に更新し、続けて呼ばれても取りこぼさない） */
  const mutate = useCallback(
    (fn: (prev: ChatMessage[]) => ChatMessage[]) => {
      const next = fn(messagesRef.current);
      messagesRef.current = next;
      setMessages(next);
      scheduleSave();
    },
    [scheduleSave]
  );

  const flushSave = async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    for (let i = 0; i < 20 && savingRef.current; i++) await new Promise((r) => setTimeout(r, 250));
    return saveNow();
  };

  const stamp = () => ({ id: newMessageId(), at: new Date().toISOString(), ...(myName ? { by: myName } : {}) });

  // ── 区分ボタン ──
  const pressSection = (key: ChatSectionKey) => {
    setNotice('');
    const prev = messagesRef.current;
    if (key === '全景') {
      // 全景は報告書の最初の1ページだけ。すでにあれば新しく作らず、そこへ投稿する
      const existing = prev.find((m) => m.kind === 'section' && m.section === '全景');
      if (existing) {
        chooseTarget(existing.id);
        scrollToMessage(existing.id);
        return;
      }
      // 報告書と同じく、チャットでも先頭（最初の区分の前）に置く
      const sec: ChatMessage = { ...stamp(), kind: 'section', section: '全景', index: 1 };
      const first = prev.findIndex((m) => m.kind === 'section');
      chooseTarget(sec.id);
      focusRef.current = sec.id;
      mutate((list) => (first < 0 ? [...list, sec] : [...list.slice(0, first), sec, ...list.slice(first)]));
      return;
    }
    const sec: ChatMessage = { ...stamp(), kind: 'section', section: key, index: nextSectionIndex(prev, key) };
    chooseTarget(sec.id);
    mutate((list) => [...list, sec]);
  };

  /** 投稿先の区分の最後に投稿を入れる（区分を選ぶ前なら「現状」を自動で入れる） */
  const insertPosts = (prev: ChatMessage[], posts: ChatMessage[]): ChatMessage[] => {
    let list = prev;
    let target = targetOf(list);
    if (!target) {
      const sec = { ...stamp(), kind: 'section' as const, section: '現状' as const, index: 1 };
      list = [...list, sec];
      target = sec;
      chooseTarget(sec.id);
    }
    const start = list.indexOf(target);
    let end = list.findIndex((m, i) => i > start && m.kind === 'section');
    if (end < 0) end = list.length;
    else focusRef.current = posts[posts.length - 1]?.id ?? null; // 途中の区分に足したときはその位置を見せる
    return [...list.slice(0, end), ...posts, ...list.slice(end)];
  };

  // ── 写真 ──
  const uploadSlot = async (msgId: string, i: number) => {
    const up = uploadsRef.current[msgId];
    const file = up?.files[i];
    const p = pendingRef.current[msgId];
    if (!up || !file || !p) return;
    setPending((prev) => {
      const cur = prev[msgId];
      if (!cur) return prev;
      const status = [...cur.status];
      status[i] = 'uploading';
      return { ...prev, [msgId]: { ...cur, status } };
    });
    try {
      const { blob, width, height } = await resizeForUpload(file);
      const form = new FormData();
      form.append('file', blob, 'photo.jpg');
      form.append('category', p.category);
      form.append('method', p.method);
      if (file.lastModified) form.append('taken_at', new Date(file.lastModified).toISOString());
      form.append('width', String(width));
      form.append('height', String(height));
      const res = await fetch(`/api/projects/${chat!.project_id}/photos`, { method: 'POST', body: form });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `アップできませんでした（${res.status}）`);
      const saved = json.data as ReportPhoto;
      const note = up.notes[i];
      const photo: ChatPhoto = { id: saved.id, url: saved.file_url, path: saved.file_path, ...(note ? { note } : {}) };
      up.slots[i] = photo;
      setPending((prev) => {
        const cur = prev[msgId];
        if (!cur) return prev;
        const slots = [...cur.slots];
        slots[i] = photo;
        const status = [...cur.status];
        status[i] = 'done';
        return { ...prev, [msgId]: { ...cur, slots, status } };
      });
      // 投稿の写真は「選んだ順番」で並べる（先に終わった写真から入れても順番は崩さない）
      const ordered = up.slots.filter((x): x is ChatPhoto => x !== null);
      mutate((prev) => prev.map((m) => (m.id === msgId && m.kind === 'photos' ? { ...m, photos: ordered } : m)));
    } catch (e) {
      setPending((prev) => {
        const cur = prev[msgId];
        if (!cur) return prev;
        const status = [...cur.status];
        status[i] = 'error';
        const errors = [...cur.errors];
        errors[i] = e instanceof Error ? e.message : 'アップできませんでした';
        return { ...prev, [msgId]: { ...cur, status, errors } };
      });
    }
  };

  pendingRef.current = pending;

  // すべてアップできたら、待ちの表示を片付ける
  useEffect(() => {
    for (const [id, p] of Object.entries(pending)) {
      if (p.status.every((s) => s === 'done')) {
        p.previews.forEach((u) => URL.revokeObjectURL(u));
        delete uploadsRef.current[id];
        setPending((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    }
  }, [pending]);

  /** 写真の解説を入れる（アップ前ならアップ時に付け、アップ後なら投稿の写真に付ける） */
  const setPhotoNote = (msgId: string, idx: number, text: string) => {
    const up = uploadsRef.current[msgId];
    if (up) {
      up.notes[idx] = text || undefined;
      const slot = up.slots[idx];
      if (!slot) return; // まだアップ中：アップが終わったときに付く
      up.slots[idx] = { ...slot, note: text || undefined };
      mutate((prev) =>
        prev.map((m) =>
          m.id === msgId && m.kind === 'photos'
            ? { ...m, photos: m.photos.map((ph) => (ph.path === slot.path ? { ...ph, note: text || undefined } : ph)) }
            : m
        )
      );
      return;
    }
    mutate((prev) =>
      prev.map((m) =>
        m.id === msgId && m.kind === 'photos'
          ? { ...m, photos: m.photos.map((ph, k) => (k === idx ? { ...ph, note: text || undefined } : ph)) }
          : m
      )
    );
  };

  /** 話しながら撮った写真：写真をアップしつつ、各写真の音声を文字にして解説にする */
  const addVoiceShots = (shots: VoiceShot[], trailing: Blob | null) => {
    setVoiceCamOpen(false);
    if (shots.length === 0) return;
    shots.forEach((s) => URL.revokeObjectURL(s.preview));
    const msgId = addFiles(
      shots.map((s) => s.file),
      'inapp',
      true
    );
    if (!msgId) return;
    const jobs = shots.map((s, i) => ({ i, blobs: [s.audio, i === shots.length - 1 ? trailing : null].filter((b): b is Blob => !!b) }));
    const todo = jobs.filter((j) => j.blobs.length > 0);
    // 音声がまったく録れていないときは、理由が分かるように知らせる
    if (todo.length === 0) {
      setNotice('音声が録れていませんでした。マイクの許可を確認し、写真の説明を話してからシャッターを押してください。解説は写真の下の「＋解説」から手で入れることもできます。');
      return;
    }
    todo.forEach((j) => (voiceBlobsRef.current[`${msgId}:${j.i}`] = j.blobs));
    todo.forEach((j) => void transcribePhoto(msgId, j.i));
  };

  /** 1枚分の音声を文字にして解説に入れる（失敗したら理由を出し、押すとやり直せる） */
  const transcribePhoto = async (msgId: string, idx: number) => {
    const key = `${msgId}:${idx}`;
    const blobs = voiceBlobsRef.current[key];
    if (!blobs?.length) return;
    setTranscribing((prev) => ({ ...prev, [key]: true }));
    setNoteErrors((prev) => {
      const n = { ...prev };
      delete n[key];
      return n;
    });
    try {
      const results = await Promise.allSettled(blobs.map((b) => transcribeBlob(b)));
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      const text = results
        .map((r) => (r.status === 'fulfilled' ? cleanTranscript(r.value) : ''))
        .filter(Boolean)
        .join(' ');
      if (text) {
        setPhotoNote(msgId, idx, text);
        delete voiceBlobsRef.current[key];
      } else if (failed) {
        throw failed.reason;
      } else {
        setNoteErrors((prev) => ({ ...prev, [key]: '聞き取れる声がありませんでした' }));
      }
    } catch (e) {
      setNoteErrors((prev) => ({ ...prev, [key]: e instanceof Error ? e.message : '文字にできませんでした' }));
    } finally {
      setTranscribing((prev) => {
        const n = { ...prev };
        delete n[key];
        return n;
      });
    }
  };

  /** 写真をアップして投稿する。投稿の id を返す */
  const addFiles = (list: FileList | File[] | null, method: 'camera' | 'select' | 'inapp', keepOrder = false): string | null => {
    const files = Array.from(list || []).filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name));
    if (files.length === 0 || !chat) return null;
    // 撮影日時の順に並べる（遠景→アップの順に撮っていれば、そのままの並びになる）
    if (!keepOrder) files.sort((a, b) => a.lastModified - b.lastModified);
    const sec = targetOf(messagesRef.current);
    const msgId = newMessageId();
    uploadsRef.current[msgId] = { files, slots: files.map(() => null), notes: files.map(() => undefined) };
    const entry: PendingUpload = {
      files,
      previews: files.map((f) => URL.createObjectURL(f)),
      slots: files.map(() => null),
      status: files.map(() => 'uploading'),
      errors: files.map(() => undefined),
      category: SECTION_BY_KEY[sec?.section ?? '現状'].category,
      method,
    };
    pendingRef.current = { ...pendingRef.current, [msgId]: entry };
    setPending(pendingRef.current);
    mutate((prev) => insertPosts(prev, [{ ...stamp(), id: msgId, kind: 'photos', photos: [] }]));

    // 2枚ずつ並行してアップ
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const i = next++;
        await uploadSlot(msgId, i);
      }
    };
    void Promise.all([worker(), worker()]);
    return msgId;
  };

  const importProjectPhotos = (photos: ChapterPhoto[]) => {
    const chosen = photos.filter((p) => p.url && p.path).map((p) => ({ id: p.id, url: p.url!, path: p.path! }));
    if (chosen.length === 0) return;
    mutate((prev) => insertPosts(prev, [{ ...stamp(), kind: 'photos', photos: chosen }]));
    setPickerOpen(false);
  };

  const removePhoto = (msgId: string, path: string) =>
    mutate((prev) =>
      prev
        .map((m) => (m.id === msgId && m.kind === 'photos' ? { ...m, photos: m.photos.filter((p) => p.path !== path) } : m))
        .filter((m) => !(m.id === msgId && m.kind === 'photos' && m.photos.length === 0 && !pendingRef.current[msgId]))
    );

  // ── コメント ──
  const send = async () => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    if (isCreateRequest(text)) {
      mutate((prev) => [...prev, { ...stamp(), kind: 'text', text }]);
      await generate();
      return;
    }
    mutate((prev) => insertPosts(prev, [{ ...stamp(), kind: 'text', text }]));
  };

  // 確認は画面内のボタンで行う（iPhoneのホーム画面アプリなどでは confirm() の確認窓が出ないことがある）
  /** はじめ・おわりの一文を保存する（空にすると自動に戻る） */
  const saveFixedText = (kind: FixedTextKind, text: string) => {
    const t = text.trim().slice(0, 300);
    mutate((prev) => [...prev.filter((m) => m.kind !== kind), ...(t ? [{ ...stamp(), kind, text: t } as ChatMessage] : [])]);
  };

  /**
   * 区分（章）を写真・コメントごと1つ上・下へ動かす。報告書の章の順番もこれに合わせて変わる
   * 全景は報告書の最初のページなので動かさない（全景より上にも動かさない）
   */
  const moveSection = (id: string, dir: -1 | 1) => {
    mutate((prev) => {
      // 区分ごとのかたまりに分ける（最初の区分より前の投稿は先頭に残す）
      const head: ChatMessage[] = [];
      const blocks: ChatMessage[][] = [];
      for (const m of prev) {
        if (m.kind === 'section') blocks.push([m]);
        else if (blocks.length === 0) head.push(m);
        else blocks[blocks.length - 1].push(m);
      }
      const i = blocks.findIndex((b) => b[0].id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= blocks.length) return prev;
      const isOverview = (b: ChatMessage[]) => b[0].kind === 'section' && b[0].section === '全景';
      if (isOverview(blocks[i]) || isOverview(blocks[j])) return prev;
      [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
      // 原因①②などの番号を、並びの順に付け直す
      const counter: Record<string, number> = {};
      const renumbered = blocks.map((b) => {
        const sec = b[0];
        if (sec.kind !== 'section') return b;
        counter[sec.section] = (counter[sec.section] || 0) + 1;
        return [{ ...sec, index: counter[sec.section] }, ...b.slice(1)];
      });
      return [...head, ...renumbered.flat()];
    });
    focusRef.current = id;
  };

  const removeMessage = (id: string) => {
    mutate((prev) => prev.filter((m) => m.id !== id));
  };

  const saveEdit = () => {
    const t = editText.trim();
    if (editingId) mutate((prev) => prev.map((m) => (m.id === editingId && m.kind === 'text' ? { ...m, text: t || m.text } : m)));
    setEditingId(null);
  };

  const saveTopic = () => {
    const t = topicText.trim().slice(0, 40);
    if (topicId) mutate((prev) => prev.map((m) => (m.id === topicId && m.kind === 'section' ? { ...m, topic: t || undefined } : m)));
    setTopicId(null);
  };

  // ── 報告書を作る ──
  const uploading = Object.values(pending).some((p) => p.status.some((s) => s === 'uploading'));
  const failedUploads = Object.values(pending).some((p) => p.status.some((s) => s === 'error'));
  const parsed = useMemo(() => parseChat(messages), [messages]);

  const generate = async (force = false) => {
    setGenError('');
    setResult(null);
    setConfirmOverwrite(false);
    if (uploading || Object.keys(transcribing).length > 0) {
      setGenError('写真のアップと解説の文字起こしが終わってから、もう一度押してください。');
      return;
    }
    if (parseChat(messagesRef.current).sections.length === 0) {
      setGenError('区分ボタンを押して、写真かコメントを投稿してください。');
      return;
    }
    // 前に作った報告書を「ページを直す」で手直ししていたら、上書きの前に確かめる
    if (!force && chat?.report_id) {
      try {
        const r = await fetch(`/api/reports/${chat.report_id}`);
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.data?.meta?.hand_edited_at) {
          setConfirmOverwrite(true);
          return;
        }
      } catch {
        /* 確かめられなければそのまま進める */
      }
    }
    setGenerating(true);
    setGenStep(0);
    try {
      await flushSave();
      const res = await fetch(`/api/report-chats/${params.id}/generate`, { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `報告書を作れませんでした（${res.status}）`);
      const made = json.data as { id: string; ai: boolean; aiError: string | null; updated?: boolean; statusReset?: boolean };
      setGenStep(1);
      let drive: Result['drive'] = null;
      let driveError: string | null = null;
      try {
        const d = await fetch(`/api/reports/${made.id}/drive`, { method: 'POST' });
        const dj = await d.json().catch(() => ({}));
        if (!d.ok) throw new Error(dj.error || `ドライブに保存できませんでした（${d.status}）`);
        drive = dj.data;
      } catch (e) {
        driveError = e instanceof Error ? e.message : 'ドライブに保存できませんでした';
      }
      setResult({ id: made.id, ai: made.ai, aiError: made.aiError, drive, driveError, updated: !!made.updated, statusReset: !!made.statusReset });
      setChat((c) => (c ? { ...c, report_id: made.id } : c));
    } catch (e) {
      setGenError(e instanceof Error ? e.message : '報告書を作れませんでした');
    } finally {
      setGenerating(false);
    }
  };

  // ── 表示 ──
  if (loadError) {
    return (
      <div className="mx-auto max-w-2xl">
        <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>
        <Link href="/reports/chat" className="btn btn-secondary mt-4">
          戻る
        </Link>
      </div>
    );
  }
  if (!chat) return <p className="text-sm text-gray-500">読み込んでいます…</p>;

  const active = targetOf(messages);
  const activeDef = active ? SECTION_BY_KEY[active.section] : null;

  return (
    <div className="mx-auto max-w-2xl">
      {/* 見出し */}
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm text-gray-500">
            <Link href={`/reports/chat?projectId=${chat.project_id}`} className="hover:text-murata-primary">
              チャットで作成
            </Link>
            <span className="mx-2">/</span>
            <span className="text-gray-900">{chat.report_type}</span>
          </div>
          <h2 className="mt-0.5 truncate text-base font-bold text-gray-900">
            {chat.project?.customer_name}　{chat.project?.site_name}
          </h2>
        </div>
        <div className="flex flex-shrink-0 flex-col items-end gap-1">
          <SaveBadge state={saveState} onRetry={() => void saveNow()} />
          {chat.report_id && (
            <Link
              href={`/reports/${chat.report_id}/edit?only=cover&back=/reports/chat/${chat.id}`}
              className="text-xs font-medium text-murata-primary underline"
            >
              表紙・特記事項
            </Link>
          )}
        </div>
      </div>

      {chat.report_id && !result && (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          <span>
            このチャットで報告書を直せます。投稿を直したり足したりして「報告書を更新」を押すと、同じ報告書が新しい内容に置き換わります（ドライブのPowerPointも保存し直します）。
          </span>
          <Link href={`/reports/${chat.report_id}`} className="flex-shrink-0 font-medium underline">
            報告書を見る
          </Link>
        </div>
      )}

      {/* 投稿の一覧 */}
      <div className="space-y-3 rounded-xl bg-[#e9eef3] p-3 sm:p-4" aria-live="polite">
        <Bubble side="left" name="報告書アシスタント">
          <p>下のボタン（現状・原因・散水試験・対策…）を押してから、写真とコメントを投稿してください。</p>
          <p className="mt-1 text-gray-600">
            一度に添付した写真が1組になり、報告書では「遠景→アップ」の順に矢印でつなぎます。「話しながら撮る」では、写真の説明を話してからシャッターを押すと、その写真の解説になります。最後に「これで報告書を作成」を押すか、「これで報告書を作成お願いします」と送ってください。
          </p>
        </Bubble>

        <FixedTextCard
          label="はじめのページの一文（全景の写真の下）"
          value={fixedText(messages, 'intro')}
          placeholder="自動（AIが作ります。例：雨漏りについて御報告をさせて頂きます。）"
          onSave={(t) => saveFixedText('intro', t)}
        />

        {messages.map((m) => {
          if (m.kind === 'intro' || m.kind === 'closing') return null;
          if (m.kind === 'section') {
            const def = SECTION_BY_KEY[m.section];
            return (
              <div key={m.id} id={`msg-${m.id}`} className="pt-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => chooseTarget(m.id)}
                    title="この区分に写真やコメントを足す"
                    className={`rounded-full px-3 py-1 text-xs font-bold text-white ${def.color} ${active?.id === m.id ? 'ring-2 ring-offset-2 ring-gray-400' : ''}`}
                  >
                    {sectionLabel(m, messages)}
                  </button>
                  {active?.id === m.id ? (
                    <span className="text-[11px] font-medium text-gray-600">← 投稿先</span>
                  ) : (
                    <button type="button" onClick={() => chooseTarget(m.id)} className="text-[11px] text-murata-primary underline">
                      ここに足す
                    </button>
                  )}
                  <span className="h-px flex-1 bg-gray-300" />
                  {m.section !== '全景' && (() => {
                    // 動かせる相手（全景以外の区分）が上・下にあるか
                    const secs = messages.filter((x) => x.kind === 'section');
                    const k = secs.findIndex((x) => x.id === m.id);
                    const above = secs[k - 1];
                    const below = secs[k + 1];
                    const canUp = !!above && !(above.kind === 'section' && above.section === '全景');
                    const canDown = !!below;
                    return (
                      <span className="flex items-center">
                        <button
                          type="button"
                          onClick={() => moveSection(m.id, -1)}
                          disabled={!canUp}
                          aria-label={`${sectionLabel(m, messages)}を上へ`}
                          className="flex h-8 w-8 touch-manipulation items-center justify-center rounded-full text-base text-gray-600 hover:bg-gray-200 disabled:opacity-25"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          onClick={() => moveSection(m.id, 1)}
                          disabled={!canDown}
                          aria-label={`${sectionLabel(m, messages)}を下へ`}
                          className="flex h-8 w-8 touch-manipulation items-center justify-center rounded-full text-base text-gray-600 hover:bg-gray-200 disabled:opacity-25"
                        >
                          ↓
                        </button>
                      </span>
                    );
                  })()}
                  <DeleteButton onConfirm={() => removeMessage(m.id)} />
                </div>
                <Bubble side={m.by && m.by !== myName ? 'left' : 'right'} name={m.by} time={m.at}>
                  <p>{def.prompt}</p>
                  {topicId === m.id ? (
                    <div className="mt-2 flex gap-2">
                      <input
                        id={`topic-${m.id}`}
                        autoFocus
                        value={topicText}
                        onChange={(e) => setTopicText(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && saveTopic()}
                        placeholder="例：シーリングの劣化"
                        className="form-input min-w-0 flex-1 py-1.5 text-sm"
                      />
                      <button type="button" className="btn btn-primary btn-sm" onClick={saveTopic}>
                        決定
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTopicId(m.id);
                        setTopicText(m.topic || '');
                      }}
                      className="mt-1.5 text-xs font-medium text-murata-primary underline"
                    >
                      {m.topic ? `項目名：${m.topic}（変更）` : '＋ 項目名を付ける（見出しになります）'}
                    </button>
                  )}
                </Bubble>
              </div>
            );
          }

          if (m.kind === 'photos') {
            const p = pending[m.id];
            const noteOf = (path?: string) => (path ? m.photos.find((ph) => ph.path === path)?.note : undefined);
            const tiles = p
              ? p.previews.map((preview, i) => ({ key: `${i}`, src: p.slots[i]?.url || preview, path: p.slots[i]?.path, status: p.status[i], error: p.errors[i], i, note: noteOf(p.slots[i]?.path) }))
              : m.photos.map((ph, i) => ({ key: ph.path, src: ph.url, path: ph.path, status: 'done' as const, error: undefined, i, note: ph.note }));
            if (tiles.length === 0) return null;
            const anyNote = tiles.some((t) => t.note || transcribing[`${m.id}:${t.i}`]);
            return (
              <Bubble key={m.id} anchorId={`msg-${m.id}`} side={m.by && m.by !== myName ? 'left' : 'right'} name={m.by} time={m.at} wide onDelete={() => removeMessage(m.id)}>
                <div className={`grid gap-1.5 ${anyNote ? 'grid-cols-2' : 'grid-cols-3'}`}>
                  {tiles.map((t) => (
                    <div key={t.key} className="min-w-0">
                    <div className="relative aspect-[4/3] overflow-hidden rounded-md bg-gray-200">
                      <MarkedImage
                        src={t.src}
                        alt={`${t.i + 1}枚目`}
                        marks={t.path ? m.photos.find((ph) => ph.path === t.path)?.marks : undefined}
                        imgClassName={t.status === 'uploading' ? 'opacity-50' : ''}
                      />
                      <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[11px] font-bold text-white tabular-nums">{t.i + 1}</span>
                      {t.status === 'uploading' && (
                        <span className="absolute inset-0 flex items-center justify-center text-[11px] font-medium text-gray-800">アップ中…</span>
                      )}
                      {t.status === 'error' && (
                        <button
                          type="button"
                          onClick={() => void uploadSlot(m.id, t.i)}
                          title={t.error}
                          className="absolute inset-0 flex flex-col items-center justify-center bg-red-600/70 text-[11px] font-bold text-white"
                        >
                          失敗
                          <span className="underline">もう一度</span>
                        </button>
                      )}
                      {t.status === 'done' && t.path && (
                        <button
                          type="button"
                          aria-label={`${t.i + 1}枚目を外す`}
                          onClick={() => removePhoto(m.id, t.path!)}
                          className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-sm text-white hover:bg-red-600"
                        >
                          ×
                        </button>
                      )}
                      {t.status === 'done' && t.path && (
                        <button
                          type="button"
                          onClick={() =>
                            setMarkEdit({ msgId: m.id, path: t.path!, src: t.src, marks: m.photos.find((ph) => ph.path === t.path)?.marks ?? [] })
                          }
                          className="absolute bottom-1 right-1 flex h-7 w-7 touch-manipulation items-center justify-center rounded-full bg-black/60 text-sm text-white hover:bg-red-600"
                          aria-label={`${t.i + 1}枚目に書き込む`}
                          title="丸・矢印・線で囲うを書き込む"
                        >
                          ✎
                        </button>
                      )}
                    </div>
                    {/* 写真ごとの解説（話しながら撮った内容。タップで直す） */}
                    {transcribing[`${m.id}:${t.i}`] ? (
                      <p className="mt-1 text-[11px] text-gray-500">解説を文字にしています…</p>
                    ) : noteErrors[`${m.id}:${t.i}`] && !t.note ? (
                      <button
                        type="button"
                        onClick={() => void transcribePhoto(m.id, t.i)}
                        className="mt-1 block w-full text-left text-[11px] leading-snug text-red-600"
                      >
                        解説を文字にできませんでした（{noteErrors[`${m.id}:${t.i}`]}）<span className="underline">もう一度</span>
                      </button>
                    ) : t.status === 'done' && t.path ? (
                      <button
                        type="button"
                        onClick={() => setNoteEdit({ msgId: m.id, idx: t.i, text: t.note || '' })}
                        className={`mt-1 block w-full text-left text-[12px] leading-snug ${t.note ? 'text-gray-800' : 'text-murata-primary underline'}`}
                      >
                        {t.note || '＋解説'}
                      </button>
                    ) : null}
                    </div>
                  ))}
                </div>
                {noteEdit?.msgId === m.id && (
                  <div className="mt-2 space-y-1.5 rounded-lg bg-white/70 p-2">
                    <label htmlFor="note-edit" className="text-[11px] font-medium text-gray-600">
                      {noteEdit.idx + 1}枚目の解説
                    </label>
                    <textarea
                      id="note-edit"
                      autoFocus
                      rows={2}
                      value={noteEdit.text}
                      onChange={(e) => setNoteEdit({ ...noteEdit, text: e.target.value })}
                      className="form-input w-full text-sm"
                      placeholder="例：サッシ廻りのシーリングが切れている"
                    />
                    <div className="flex justify-end gap-2">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNoteEdit(null)}>
                        やめる
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setPhotoNote(noteEdit.msgId, noteEdit.idx, noteEdit.text.trim().slice(0, 300));
                          setNoteEdit(null);
                        }}
                      >
                        保存
                      </button>
                    </div>
                  </div>
                )}
                <p className="mt-1 text-[11px] text-gray-500">
                  {tiles.length > 1 ? `1 → ${tiles.length} の順に並べます。` : ''}✎で丸・矢印・囲み線を書き込めます
                </p>
              </Bubble>
            );
          }

          // コメント
          return (
            <Bubble key={m.id} anchorId={`msg-${m.id}`} side={m.by && m.by !== myName ? 'left' : 'right'} name={m.by} time={m.at} onDelete={() => removeMessage(m.id)}>
              {editingId === m.id ? (
                <div className="space-y-2">
                  <textarea
                    id={`edit-${m.id}`}
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    rows={3}
                    className="form-input w-full text-sm"
                    autoFocus
                  />
                  <div className="flex justify-end gap-2">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingId(null)}>
                      やめる
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={saveEdit}>
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="block w-full whitespace-pre-wrap text-left"
                  onClick={() => {
                    setEditingId(m.id);
                    setEditText(m.text);
                  }}
                  title="タップして直す"
                >
                  {m.text}
                </button>
              )}
            </Bubble>
          );
        })}

        <FixedTextCard
          label="おわりのページの一文"
          value={fixedText(messages, 'closing')}
          placeholder={SURVEY_CLOSING_DEFAULT}
          defaultIsText
          onSave={(t) => saveFixedText('closing', t)}
        />

        {generating && (
          <Bubble side="left" name="報告書アシスタント">
            <ol className="space-y-1">
              {GEN_STEPS.map((s, i) => (
                <li key={s} className={i < genStep ? 'text-gray-400 line-through' : i === genStep ? 'font-medium' : 'text-gray-400'}>
                  {i === genStep ? '⏳ ' : i < genStep ? '✓ ' : '・'}
                  {s}
                </li>
              ))}
            </ol>
          </Bubble>
        )}

        {confirmOverwrite && (
          <Bubble side="left" name="報告書アシスタント" wide>
            <p className="font-bold text-gray-900">「ページを直す」で手直しした内容があります</p>
            <p className="mt-1 text-gray-600">
              更新すると、見出し・説明文・写真の並びはチャットの内容で作り直され、手直しした内容は上書きされます（表紙・特記事項は残ります）。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => void generate(true)} className="btn btn-accent btn-sm">
                上書きして更新する
              </button>
              <button type="button" onClick={() => setConfirmOverwrite(false)} className="btn btn-secondary btn-sm">
                やめる
              </button>
            </div>
          </Bubble>
        )}

        {genError && (
          <Bubble side="left" name="報告書アシスタント">
            <p className="text-red-700">{genError}</p>
          </Bubble>
        )}

        {result && (
          <Bubble side="left" name="報告書アシスタント" wide>
            <p className="font-bold text-gray-900">{result.updated ? '報告書を更新しました' : '報告書ができました'}</p>
            <p className="mt-1 text-gray-600">
              {parsed.sections.length}区分・写真{parsed.photoCount}枚を、投稿の順番どおりに並べました。
              {!result.ai && ' （AIが使えなかったため、コメントをそのまま説明文にしています）'}
            </p>
            {result.statusReset && <p className="mt-1 text-amber-700">内容が変わったので、報告書は「下書き」に戻しました。確認依頼を出し直してください。</p>}
            {result.driveError && <p className="mt-1 text-amber-700">ドライブへの保存：{result.driveError}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              {result.drive && (
                <a href={result.drive.url} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
                  ドライブで開く
                </a>
              )}
              <a href={`/api/reports/${result.id}/export`} className="btn btn-secondary btn-sm">
                PowerPointをダウンロード
              </a>
              <Link href={`/reports/${result.id}`} className="btn btn-secondary btn-sm">
                報告書を見る
              </Link>
            </div>
          </Bubble>
        )}
        <div ref={bottomRef} />
      </div>

      {/* 入力欄（画面の下に固定） */}
      <div className="sticky bottom-[60px] z-30 -mx-4 mt-3 border-t border-gray-200 bg-white px-3 pb-3 pt-2 shadow-[0_-4px_12px_rgba(0,0,0,0.05)] lg:bottom-0 lg:mx-0 lg:rounded-xl lg:border">
        <div className="flex gap-1.5 overflow-x-auto pb-2" role="group" aria-label="区分">
          {CHAT_SECTIONS.map((s) => {
            const isActive = active?.section === s.key;
            const hasOverview = s.key === '全景' && messages.some((m) => m.kind === 'section' && m.section === '全景');
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => pressSection(s.key)}
                title={hasOverview ? '全景はすでにあります。押すと全景に写真を足せます' : s.hint}
                className={`flex-shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-bold transition-colors ${
                  isActive ? `${s.color} border-transparent text-white` : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                {s.key}
              </button>
            );
          })}
        </div>
        <p className="truncate pb-1.5 text-xs text-gray-500">
          {active && activeDef ? (
            <>
              投稿先：<strong className="text-gray-800">{sectionLabel(active, messages)}</strong>（写真・コメントはここに入ります）
            </>
          ) : (
            'はじめに区分のボタンを押してください'
          )}
        </p>
        {/* コメント欄（2行。スマホでも幅いっぱいに使う） */}
        <div className="flex items-end gap-1.5">
          <label htmlFor="chat-input" className="sr-only">
            コメント
          </label>
          <textarea
            id="chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="コメント（例：天井から雨漏りがあります）"
            className="form-input min-h-[64px] min-w-0 flex-1 resize-none py-2 text-[15px] leading-snug"
          />
          <button
            type="button"
            onClick={() => void send()}
            disabled={!input.trim()}
            className="h-11 flex-shrink-0 rounded-full bg-murata-primary px-4 text-sm font-bold text-white disabled:opacity-40"
          >
            送信
          </button>
        </div>
        <div className="mt-1.5 flex items-center gap-1">
          <input ref={cameraRef} id="chat-camera" type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { addFiles(e.target.files, 'camera'); e.target.value = ''; }} />
          <input ref={libraryRef} id="chat-library" type="file" accept="image/*" multiple className="hidden" onChange={(e) => { addFiles(e.target.files, 'select'); e.target.value = ''; }} />
          <button
            type="button"
            onClick={() => setVoiceCamOpen(true)}
            className="flex h-11 flex-shrink-0 touch-manipulation items-center gap-1 rounded-full border border-red-200 bg-red-50 px-3 text-[13px] font-bold text-red-700"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            話しながら撮る
          </button>
          <IconButton label="カメラで撮る" onClick={() => cameraRef.current?.click()}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
          </IconButton>
          <IconButton label="写真を選ぶ（まとめて）" onClick={() => libraryRef.current?.click()}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </IconButton>
          <IconButton label="案件の写真から選ぶ" onClick={() => setPickerOpen(true)}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
          </IconButton>
          <span className="flex-1" />
          <VoiceRecorder compact value={input} onChange={setInput} />
        </div>
        <button
          type="button"
          onClick={() => void generate()}
          disabled={generating || parsed.sections.length === 0}
          className="btn btn-accent mt-2 w-full"
        >
          {generating
            ? '作成しています…'
            : uploading
              ? '写真をアップしています…'
              : Object.keys(transcribing).length > 0
                ? '解説を文字にしています…'
                : chat.report_id
                  ? '報告書を更新'
                  : 'これで報告書を作成'}
        </button>
        {failedUploads && <p className="mt-1 text-xs text-red-600">アップできなかった写真があります。赤い写真を押すと再送します。</p>}
        {notice && <p className="mt-1 text-xs text-gray-600">{notice}</p>}
      </div>

      {voiceCamOpen && (
        <VoiceCamera
          sectionLabel={active ? sectionLabel(active, messages) : '現状'}
          onFinish={addVoiceShots}
          onClose={() => setVoiceCamOpen(false)}
        />
      )}

      {markEdit && (
        <PhotoMarkEditor
          src={markEdit.src}
          initial={markEdit.marks}
          onClose={() => setMarkEdit(null)}
          onSave={(marks) => {
            const { msgId, path } = markEdit;
            mutate((prev) =>
              prev.map((x) =>
                x.id === msgId && x.kind === 'photos'
                  ? { ...x, photos: x.photos.map((ph) => (ph.path === path ? { ...ph, marks: marks.length ? marks : undefined } : ph)) }
                  : x
              )
            );
            setMarkEdit(null);
          }}
        />
      )}

      {pickerOpen && (
        <ProjectPhotoPicker
          projectId={chat.project_id}
          chapterTitle={active ? sectionLabel(active, messages) : '現状'}
          usedPaths={messages.flatMap((m) => (m.kind === 'photos' ? m.photos.map((p) => p.path) : []))}
          onClose={() => setPickerOpen(false)}
          onImported={importProjectPhotos}
        />
      )}
    </div>
  );
}

function SaveBadge({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  if (state === 'saved') return <span className="flex-shrink-0 text-xs text-gray-400">保存済み</span>;
  if (state === 'saving') return <span className="flex-shrink-0 text-xs text-gray-400">保存中…</span>;
  if (state === 'conflict')
    return (
      <button type="button" onClick={() => window.location.reload()} className="flex-shrink-0 text-xs font-medium text-amber-700 underline">
        ほかの人が投稿しました（読み込み直す）
      </button>
    );
  return (
    <button type="button" onClick={onRetry} className="flex-shrink-0 text-xs font-medium text-red-600 underline">
      保存できませんでした（再試行）
    </button>
  );
}

/** はじめ・おわりの一文の吹き出し（タップで直す。空にして保存すると自動に戻る） */
function FixedTextCard({
  label,
  value,
  placeholder,
  defaultIsText = false,
  onSave,
}: {
  label: string;
  value?: string;
  placeholder: string;
  defaultIsText?: boolean; // 未入力のときに placeholder の文がそのまま使われる
  onSave: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const id = useId();
  return (
    <div className="rounded-xl border border-dashed border-gray-300 bg-white/60 px-3.5 py-2.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-medium text-gray-500">
          {label}
        </label>
        {!editing && (
          <button
            type="button"
            onClick={() => {
              setText(value ?? (defaultIsText ? placeholder : ''));
              setEditing(true);
            }}
            className="min-h-[32px] flex-shrink-0 touch-manipulation px-1 text-xs font-medium text-murata-primary underline"
          >
            直す
          </button>
        )}
      </div>
      {editing ? (
        <div className="mt-1.5 space-y-2">
          <textarea
            id={id}
            autoFocus
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={placeholder}
            className="form-input w-full text-[15px] leading-snug"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-gray-500">空にして保存すると自動に戻ります</span>
            <div className="flex gap-2">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
                やめる
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  // 決まった文のまま保存したときは、自動のままにしておく
                  onSave(defaultIsText && text.trim() === placeholder ? '' : text);
                  setEditing(false);
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      ) : (
        <p className={`mt-0.5 whitespace-pre-wrap ${value ? 'text-gray-900' : 'text-gray-500'}`}>{value || placeholder}</p>
      )}
    </div>
  );
}

/** 削除ボタン：1回目のタップで「削除する／やめる」を出し、2回目で削除（指で押しやすい大きさにする） */
function DeleteButton({ onConfirm }: { onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 5000);
    return () => clearTimeout(t);
  }, [asking]);
  if (asking) {
    return (
      <span className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
          className="min-h-[32px] touch-manipulation rounded-md bg-red-600 px-2.5 text-xs font-bold text-white"
        >
          削除する
        </button>
        <button
          type="button"
          onClick={() => setAsking(false)}
          className="min-h-[32px] touch-manipulation rounded-md bg-gray-200 px-2.5 text-xs text-gray-700"
        >
          やめる
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setAsking(true)}
      className="-m-1 min-h-[32px] touch-manipulation px-2 text-xs text-gray-500 underline-offset-2 hover:text-red-600 active:text-red-600"
    >
      削除
    </button>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-11 w-9 flex-shrink-0 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100 sm:w-11"
    >
      <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
        {children}
      </svg>
    </button>
  );
}

function Bubble({
  side,
  name,
  time,
  wide,
  onDelete,
  anchorId,
  children,
}: {
  anchorId?: string;
  side: 'left' | 'right';
  name?: string;
  time?: string;
  wide?: boolean;
  onDelete?: () => void;
  children: React.ReactNode;
}) {
  const right = side === 'right';
  return (
    <div id={anchorId} className={`flex ${right ? 'justify-end' : 'justify-start'}`}>
      <div className={`${wide ? 'w-full max-w-[92%]' : 'max-w-[85%]'}`}>
        {!right && name && <p className="mb-0.5 text-[11px] text-gray-500">{name}</p>}
        <div className={`flex items-end gap-1.5 ${right ? 'flex-row-reverse' : ''}`}>
          <div
            className={`min-w-0 flex-1 rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed shadow-sm ${
              right ? 'rounded-tr-sm bg-[#d7f5c9] text-gray-900' : 'rounded-tl-sm bg-white text-gray-900'
            }`}
          >
            {children}
          </div>
          <div className={`flex flex-shrink-0 flex-col gap-0.5 text-[10px] text-gray-500 ${right ? 'items-end' : 'items-start'}`}>
            {onDelete && <DeleteButton onConfirm={onDelete} />}
            {time && <span>{hhmm(time)}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}
