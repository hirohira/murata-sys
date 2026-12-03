/**
 * 写真への書き込み（丸・矢印・線で囲う）
 *
 * 座標は元の写真に対する割合（0〜1）で持つ。写真そのものは書き換えず、表示・PowerPoint で上に重ねる。
 * レイアウトで写真の端が切れる（枠いっぱいに切り取る）ときも、同じ割合で位置を合わせる。
 */
export type MarkColor = 'red' | 'yellow';

export type PhotoMark =
  | { t: 'ellipse'; c: MarkColor; x: number; y: number; w: number; h: number }
  | { t: 'arrow'; c: MarkColor; x1: number; y1: number; x2: number; y2: number }
  | { t: 'poly'; c: MarkColor; pts: [number, number][] };

export const MARK_HEX: Record<MarkColor, string> = { red: 'FF0000', yellow: 'FFD400' };

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-0.2, Math.min(1.2, v)) : null);

/** 保存できる書き込みだけを通す */
export function sanitizeMarks(input: unknown): PhotoMark[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const out: PhotoMark[] = [];
  for (const raw of input.slice(0, 40)) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as Record<string, unknown>;
    const c: MarkColor = m.c === 'yellow' ? 'yellow' : 'red';
    if (m.t === 'ellipse') {
      const [x, y, w, h] = [num(m.x), num(m.y), num(m.w), num(m.h)];
      if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0) continue;
      out.push({ t: 'ellipse', c, x, y, w, h });
    } else if (m.t === 'arrow') {
      const [x1, y1, x2, y2] = [num(m.x1), num(m.y1), num(m.x2), num(m.y2)];
      if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
      out.push({ t: 'arrow', c, x1, y1, x2, y2 });
    } else if (m.t === 'poly' && Array.isArray(m.pts)) {
      const pts = (m.pts as unknown[])
        .slice(0, 40)
        .map((p) => (Array.isArray(p) ? [num(p[0]), num(p[1])] : [null, null]))
        .filter((p): p is [number, number] => p[0] !== null && p[1] !== null);
      if (pts.length >= 2) out.push({ t: 'poly', c, pts });
    }
  }
  return out.length ? out : undefined;
}

/**
 * 枠（box）に写真を「切り取って枠いっぱい」に置いたとき、写真上の割合の位置が枠のどこに来るか
 * 戻り値の関数は 写真の割合(nx, ny) → 枠の座標 を返す
 */
export function coverMapper(box: { x: number; y: number; w: number; h: number }, imgW: number, imgH: number) {
  const scale = Math.max(box.w / imgW, box.h / imgH);
  const dw = imgW * scale;
  const dh = imgH * scale;
  const ox = box.x + (box.w - dw) / 2;
  const oy = box.y + (box.h - dh) / 2;
  return {
    pt: (nx: number, ny: number) => ({ x: ox + nx * dw, y: oy + ny * dh }),
    dw,
    dh,
  };
}
