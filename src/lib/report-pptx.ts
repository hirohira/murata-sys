// 報告書PowerPoint（茂様式）の生成
// ページの中身は report-pages.ts で組み立て、ここでは図形として書き出すだけ（プレビューと同じ配置）
import type { Report } from '@/types';
import type { Element } from '@/lib/report-pages';
import { buildPages } from '@/lib/report-layout';
import { REPORT_ASSET_DATA } from '@/lib/report-assets';
import { MARK_HEX, coverMapper, type PhotoMark } from '@/lib/photo-marks';

const FONT_BODY = 'メイリオ';
const FONT_ROUNDED = 'HG丸ｺﾞｼｯｸM-PRO';

export async function buildReportPptx(report: Report, opts: { worker?: string | null } = {}): Promise<Buffer> {
  const PptxGenJS = (await import('pptxgenjs')).default;
  const pptx = new PptxGenJS();
  const { size, pages } = buildPages(report, { worker: opts.worker });
  if (size.w === 10 && size.h === 7.5) {
    pptx.layout = 'LAYOUT_4x3';
  } else {
    pptx.defineLayout({ name: 'REPORT', width: size.w, height: size.h });
    pptx.layout = 'REPORT';
  }
  pptx.author = '株式会社MURATA';
  pptx.company = '株式会社MURATA';
  pptx.title = report.title;

  // 写真は同じURLを何度も取得しないようにキャッシュ
  const cache = new Map<string, Promise<LoadedImage | null>>();
  const getImage = (url: string) => {
    if (!cache.has(url)) cache.set(url, loadImage(url));
    return cache.get(url)!;
  };

  // 写真は先にまとめて並行で取得しておく（1枚ずつ待つと写真が多いときに時間切れになる）
  const urls = new Set<string>();
  for (const page of pages) {
    for (const el of page.elements) {
      if (el.kind === 'photo' && el.photo.url) urls.add(el.photo.url);
    }
  }
  await Promise.all(Array.from(urls).map((u) => getImage(u)));

  for (const page of pages) {
    const slide = pptx.addSlide();
    for (const el of page.elements) {
      await drawElement(pptx, slide, el, getImage);
    }
  }

  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.from(out as ArrayBuffer);
}

async function drawElement(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pptx: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slide: any,
  el: Element,
  getImage: (url: string) => Promise<LoadedImage | null>
) {
  switch (el.kind) {
    case 'asset':
      slide.addImage({ data: REPORT_ASSET_DATA[el.asset], ...el.box });
      return;

    case 'line':
      slide.addShape(pptx.ShapeType.line, {
        x: el.box.x,
        y: el.box.y,
        w: el.box.w,
        h: 0,
        line: { color: el.color, width: el.widthPt },
      });
      return;

    case 'arrow': {
      // 線は左上の点と幅・高さで指定し、向きは反転フラグで表す
      const x = Math.min(el.from.x, el.to.x);
      const y = Math.min(el.from.y, el.to.y);
      slide.addShape(pptx.ShapeType.line, {
        x,
        y,
        w: Math.abs(el.to.x - el.from.x),
        h: Math.abs(el.to.y - el.from.y),
        flipH: el.to.x < el.from.x,
        flipV: el.to.y < el.from.y,
        line: { color: el.color, width: el.widthPt, endArrowType: 'triangle' },
      });
      return;
    }

    case 'photo': {
      const url = el.photo.url;
      const img = url ? await getImage(url) : null;
      if (img) {
        // 元画像の縦横比を保ったまま枠いっぱいにトリミング（引き伸ばさない）
        const scale = Math.max(el.box.w / img.width, el.box.h / img.height);
        slide.addImage({
          data: img.data,
          x: el.box.x,
          y: el.box.y,
          w: img.width * scale,
          h: img.height * scale,
          sizing: { type: 'cover', w: el.box.w, h: el.box.h },
        });
        // 書き込み（丸・矢印・線で囲う）を本物の図形として重ねる（PowerPoint でも動かせる）
        if (el.photo.marks?.length) drawMarks(pptx, slide, el.photo.marks, el.box, img.width, img.height);
      } else {
        slide.addShape(pptx.ShapeType.rect, { ...el.box, fill: { color: 'EEEEEE' }, line: { color: 'DDDDDD' } });
      }
      if (el.badge) {
        slide.addText(el.badge.text, {
          x: el.box.x + 0.06,
          y: el.box.y + 0.06,
          w: 0.7,
          h: 0.24,
          fontSize: 9,
          bold: true,
          color: 'FFFFFF',
          fill: { color: el.badge.color },
          align: 'center',
          valign: 'middle',
          fontFace: FONT_BODY,
          margin: 0,
        });
      }
      return;
    }

    case 'text': {
      const lineSpacing = el.fontSize * el.lineSpacing; // pt指定（倍率指定はフォント依存で広がるため）
      const runs = el.paragraphs.map((p, i) => ({
        text: p.text,
        options: {
          bold: p.bold ?? el.bold,
          color: p.color ?? el.color,
          breakLine: i < el.paragraphs.length - 1,
        },
      }));
      slide.addText(runs, {
        ...el.box,
        fontSize: el.fontSize,
        fontFace: el.font === 'rounded' ? FONT_ROUNDED : FONT_BODY,
        color: el.color,
        bold: el.bold,
        underline: el.underline ? { style: 'sng' } : undefined,
        align: el.align,
        valign: el.valign,
        lineSpacing,
        margin: 0,
      });
      return;
    }
  }
}

/** 線を引く（向きは反転フラグで表す）。arrow=true で先端に矢じり */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function addLine(pptx: any, slide: any, a: { x: number; y: number }, b: { x: number; y: number }, color: string, widthPt: number, arrow = false) {
  slide.addShape(pptx.ShapeType.line, {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.max(Math.abs(b.x - a.x), 0.001),
    h: Math.max(Math.abs(b.y - a.y), 0.001),
    flipH: b.x < a.x,
    flipV: b.y < a.y,
    line: { color, width: widthPt, ...(arrow ? { endArrowType: 'triangle' } : {}) },
  });
}

/** 写真の枠からはみ出さないようにする */
function clampTo(box: { x: number; y: number; w: number; h: number }, p: { x: number; y: number }) {
  return { x: Math.min(box.x + box.w, Math.max(box.x, p.x)), y: Math.min(box.y + box.h, Math.max(box.y, p.y)) };
}

function drawMarks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pptx: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slide: any,
  marks: PhotoMark[],
  box: { x: number; y: number; w: number; h: number },
  imgW: number,
  imgH: number
) {
  const map = coverMapper(box, imgW, imgH);
  const widthPt = Math.max(1.5, Math.min(3, box.w * 0.6)); // 写真の大きさに応じた線の太さ
  for (const m of marks) {
    const color = MARK_HEX[m.c];
    if (m.t === 'ellipse') {
      const a = clampTo(box, map.pt(m.x, m.y));
      const b = clampTo(box, map.pt(m.x + m.w, m.y + m.h));
      if (b.x - a.x < 0.02 || b.y - a.y < 0.02) continue;
      slide.addShape(pptx.ShapeType.ellipse, {
        x: a.x,
        y: a.y,
        w: b.x - a.x,
        h: b.y - a.y,
        fill: { color: 'FFFFFF', transparency: 100 },
        line: { color, width: widthPt },
      });
    } else if (m.t === 'arrow') {
      addLine(pptx, slide, clampTo(box, map.pt(m.x1, m.y1)), clampTo(box, map.pt(m.x2, m.y2)), color, widthPt, true);
    } else {
      const pts = m.pts.map(([x, y]) => clampTo(box, map.pt(x, y)));
      for (let i = 0; i < pts.length; i++) {
        const next = pts[(i + 1) % pts.length];
        if (i === pts.length - 1 && pts.length < 3) break; // 2点だけなら閉じない
        addLine(pptx, slide, pts[i], next, color, widthPt);
      }
    }
  }
}

interface LoadedImage {
  data: string;
  width: number;
  height: number;
}

async function loadImage(url: string): Promise<LoadedImage | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const size = imageSize(buf);
    if (!size) return null;
    const mime = size.type === 'png' ? 'image/png' : 'image/jpeg';
    return { data: `${mime};base64,${buf.toString('base64')}`, width: size.width, height: size.height };
  } catch {
    return null;
  }
}

/** JPEG / PNG のピクセルサイズを読む */
function imageSize(buf: Buffer): { type: 'jpeg' | 'png'; width: number; height: number } | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      const isSOF =
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSOF) {
        return { type: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}
