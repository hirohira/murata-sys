'use client';

/**
 * 写真への書き込み画面（丸・矢印・線で囲う）
 * - 丸：対角に指を動かして楕円を描く
 * - 矢印：始点から先端へ指を動かす
 * - 線で囲う：角を順にタップし、最初の点の近くをタップするか「囲い終わる」で閉じる（施工範囲用）
 * 座標は写真に対する割合（0〜1）で保存する
 */
import { useEffect, useRef, useState } from 'react';
import { MARK_HEX, type MarkColor, type PhotoMark } from '@/lib/photo-marks';
import { MarksSvg } from '@/components/reports/MarkedImage';

type Tool = 'ellipse' | 'arrow' | 'poly';

const TOOLS: { key: Tool; label: string; hint: string }[] = [
  { key: 'ellipse', label: '丸', hint: '囲みたい範囲を斜めになぞる' },
  { key: 'arrow', label: '矢印', hint: '始まりから矢の先へなぞる' },
  { key: 'poly', label: '線で囲う', hint: '角を順にタップ。最初の点をタップすると閉じる' },
];

interface Props {
  src: string;
  initial?: PhotoMark[];
  onSave: (marks: PhotoMark[]) => void;
  onClose: () => void;
}

export default function PhotoMarkEditor({ src, initial, onSave, onClose }: Props) {
  const [marks, setMarks] = useState<PhotoMark[]>(initial ?? []);
  const [tool, setTool] = useState<Tool>('ellipse');
  const [color, setColor] = useState<MarkColor>('red');
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [draft, setDraft] = useState<PhotoMark | null>(null); // なぞっている途中の丸・矢印
  const [polyPts, setPolyPts] = useState<[number, number][]>([]); // 線で囲う途中の点
  const wrapRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ w: number; h: number } | null>(null);

  // 写真を画面の空いている所に収まる大きさで表示する（なぞった位置を写真の割合に直すため、表示の大きさを正確に決める）
  useEffect(() => {
    const area = areaRef.current;
    if (!area || !size) return;
    const calc = () => {
      const r = area.getBoundingClientRect();
      const k = Math.min((r.width - 16) / size.w, (r.height - 16) / size.h);
      setFit({ w: Math.max(50, size.w * k), h: Math.max(50, size.h * k) });
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(area);
    return () => ro.disconnect();
  }, [size]);
  const startRef = useRef<[number, number] | null>(null);

  // 書き込み中は後ろの画面がスクロールしないように
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const toNorm = (e: React.PointerEvent): [number, number] => {
    const r = wrapRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };

  const finishPoly = (pts = polyPts) => {
    if (pts.length >= 2) setMarks((m) => [...m, { t: 'poly', c: color, pts }]);
    setPolyPts([]);
  };

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = toNorm(e);
    if (tool === 'poly') {
      // 最初の点の近くをタップしたら閉じる
      if (polyPts.length >= 3) {
        const [fx, fy] = polyPts[0];
        if (Math.hypot(fx - p[0], fy - p[1]) < 0.04) {
          finishPoly();
          return;
        }
      }
      setPolyPts((pts) => [...pts, p]);
      return;
    }
    startRef.current = p;
  };

  const onMove = (e: React.PointerEvent) => {
    const s = startRef.current;
    if (!s || tool === 'poly') return;
    const [x, y] = toNorm(e);
    if (tool === 'ellipse') {
      setDraft({ t: 'ellipse', c: color, x: Math.min(s[0], x), y: Math.min(s[1], y), w: Math.abs(x - s[0]), h: Math.abs(y - s[1]) });
    } else {
      setDraft({ t: 'arrow', c: color, x1: s[0], y1: s[1], x2: x, y2: y });
    }
  };

  const onUp = () => {
    startRef.current = null;
    if (!draft) return;
    const big =
      draft.t === 'ellipse'
        ? draft.w > 0.02 && draft.h > 0.02
        : draft.t === 'arrow'
          ? Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) > 0.03
          : true;
    if (big) setMarks((m) => [...m, draft]);
    setDraft(null);
  };

  const undo = () => {
    if (polyPts.length) setPolyPts((p) => p.slice(0, -1));
    else setMarks((m) => m.slice(0, -1));
  };

  const shown: PhotoMark[] = [
    ...marks,
    ...(draft ? [draft] : []),
    ...(polyPts.length >= 2 ? [{ t: 'poly' as const, c: color, pts: polyPts }] : []),
  ];
  const hint = TOOLS.find((t) => t.key === tool)!.hint;

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black text-white" role="dialog" aria-label="写真に書き込む">
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-[max(12px,env(safe-area-inset-top))]">
        <button type="button" onClick={onClose} className="min-h-[40px] text-sm text-gray-300">
          やめる
        </button>
        <p className="text-sm font-bold">写真に書き込む</p>
        <button
          type="button"
          onClick={() => {
            const pending = polyPts.length >= 2 ? [...marks, { t: 'poly' as const, c: color, pts: polyPts }] : marks;
            onSave(pending);
          }}
          className="min-h-[40px] rounded-full bg-murata-primary px-4 text-sm font-bold"
        >
          保存
        </button>
      </div>

      {/* 写真（画面に収まる大きさで表示し、その上でなぞる） */}
      <div ref={areaRef} className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        <div ref={wrapRef} className="relative" style={fit ? { width: fit.w, height: fit.h } : { width: 1, height: 1, opacity: 0 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt="書き込む写真"
            className="block h-full w-full select-none"
            draggable={false}
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          />
          {size && <MarksSvg marks={shown} w={size.w} h={size.h} slice={false} />}
          {size &&
            polyPts.map(([x, y], i) => (
              <span
                key={i}
                className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white ${i === 0 ? 'h-4 w-4' : 'h-2.5 w-2.5'}`}
                style={{ left: `${x * 100}%`, top: `${y * 100}%`, background: `#${MARK_HEX[color]}` }}
              />
            ))}
          <div
            className="absolute inset-0 touch-none"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          />
        </div>
      </div>

      <p className="px-4 pt-1 text-center text-xs text-gray-300">{hint}</p>
      <div className="flex items-center gap-1.5 overflow-x-auto px-3 pt-2" role="group" aria-label="書き込みの種類">
        {TOOLS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => {
              if (polyPts.length) finishPoly();
              setTool(t.key);
            }}
            aria-pressed={tool === t.key}
            className={`min-h-[40px] flex-shrink-0 rounded-full px-3.5 text-sm font-bold ${tool === t.key ? 'bg-white text-gray-900' : 'bg-white/15 text-white'}`}
          >
            {t.label}
          </button>
        ))}
        <span className="mx-1 h-6 w-px bg-white/30" />
        {(['red', 'yellow'] as const).map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setColor(c)}
            aria-label={c === 'red' ? '赤' : '黄'}
            aria-pressed={color === c}
            className={`h-8 w-8 flex-shrink-0 rounded-full border-2 ${color === c ? 'border-white' : 'border-transparent'}`}
            style={{ background: `#${MARK_HEX[c]}` }}
          />
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
        <div className="flex gap-2">
          <button type="button" onClick={undo} disabled={!marks.length && !polyPts.length} className="min-h-[40px] rounded-full bg-white/15 px-3.5 text-sm disabled:opacity-40">
            1つ戻す
          </button>
          <button
            type="button"
            onClick={() => {
              setMarks([]);
              setPolyPts([]);
            }}
            disabled={!marks.length && !polyPts.length}
            className="min-h-[40px] rounded-full bg-white/15 px-3.5 text-sm disabled:opacity-40"
          >
            全部消す
          </button>
        </div>
        {tool === 'poly' && polyPts.length >= 2 && (
          <button type="button" onClick={() => finishPoly()} className="min-h-[40px] rounded-full bg-white px-3.5 text-sm font-bold text-gray-900">
            囲い終わる
          </button>
        )}
      </div>
    </div>
  );
}
