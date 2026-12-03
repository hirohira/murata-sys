'use client';

/**
 * 書き込み（丸・矢印・線で囲う）を重ねた写真
 * fit="cover"：枠いっぱいに切り取る（報告書のプレビュー・チャットの写真）
 * 書き込みは元の写真に対する割合で持っているので、切り取られても同じ場所に重なる
 */
import { useState } from 'react';
import { MARK_HEX, type PhotoMark } from '@/lib/photo-marks';

export function MarksSvg({ marks, w, h, slice = true }: { marks: PhotoMark[]; w: number; h: number; slice?: boolean }) {
  const sw = Math.max(w, h) * 0.008;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio={slice ? 'xMidYMid slice' : 'none'}
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      <defs>
        {(['red', 'yellow'] as const).map((c) => (
          <marker key={c} id={`mk-head-${c}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={`#${MARK_HEX[c]}`} />
          </marker>
        ))}
      </defs>
      {marks.map((m, i) => {
        const stroke = `#${MARK_HEX[m.c]}`;
        if (m.t === 'ellipse') {
          return (
            <ellipse
              key={i}
              cx={(m.x + m.w / 2) * w}
              cy={(m.y + m.h / 2) * h}
              rx={(m.w / 2) * w}
              ry={(m.h / 2) * h}
              fill="none"
              stroke={stroke}
              strokeWidth={sw}
            />
          );
        }
        if (m.t === 'arrow') {
          return (
            <line
              key={i}
              x1={m.x1 * w}
              y1={m.y1 * h}
              x2={m.x2 * w}
              y2={m.y2 * h}
              stroke={stroke}
              strokeWidth={sw}
              markerEnd={`url(#mk-head-${m.c})`}
            />
          );
        }
        return (
          <polygon
            key={i}
            points={m.pts.map(([x, y]) => `${x * w},${y * h}`).join(' ')}
            fill="none"
            stroke={stroke}
            strokeWidth={sw}
            strokeLinejoin="round"
          />
        );
      })}
    </svg>
  );
}

export default function MarkedImage({
  src,
  alt,
  marks,
  className = '',
  imgClassName = '',
}: {
  src: string;
  alt: string;
  marks?: PhotoMark[];
  className?: string;
  imgClassName?: string;
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  return (
    <div className={`relative h-full w-full ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        className={`h-full w-full object-cover ${imgClassName}`}
        onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
      />
      {marks && marks.length > 0 && size && <MarksSvg marks={marks} w={size.w} h={size.h} />}
    </div>
  );
}
