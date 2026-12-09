/**
 * Team / dynamic color для спрайтов (канон для игр, в т.ч. dark-forest-rts).
 *
 * Контракт sheet.json:
 *   `dynamicColor?: "#rrggbb"` — ключ в атласе (пипетка в админке).
 *
 * Рендер (Pixi и др.):
 *   1. Прочитать sheet.dynamicColor
 *   2. `remapCanvasDynamicColor(atlasImage, sheet.dynamicColor, teamHex)`
 *      или `remapImageDataDynamicColor` на ImageData
 *   3. `PIXI.Texture.from(canvas)` / аналог
 *
 * Алгоритм (не менять без причины — так задумано в админ-preview):
 * - Пиксель == ключ → ровно teamHex.
 * - Серый ключ: все низко-насыщенные пиксели; `out = team + (pixel - key)`
 *   (тени/блики того же серого → тени/блики team; коричневое не трогаем).
 * - Цветной ключ: близкий hue; `L' = team.L + (pixel.L - key.L)`.
 *
 * Не изобретать свой hue-shift в игре — брать эти функции из `@l-fight/dataset`.
 */

/** Минимальный буфер пикселей (как ImageData), без DOM-типов — пакет общий с Nest. */
export type RgbaImageData = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

/** `#rrggbb` → нижний регистр; иначе null. */
export function normalizeHexColor(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) return null;
  return s.toLowerCase();
}

export function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const n = normalizeHexColor(hex);
  if (!n) throw new Error(`Invalid hex color: ${hex}`);
  return {
    r: parseInt(n.slice(1, 3), 16),
    g: parseInt(n.slice(3, 5), 16),
    b: parseInt(n.slice(5, 7), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** RGB 0–255 → HSL (h 0–360, s/l 0–1). */
export function rgbToHsl(
  r: number,
  g: number,
  b: number,
): { h: number; s: number; l: number } {
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rr) h = ((gg - bb) / d + (gg < bb ? 6 : 0)) * 60;
  else if (max === gg) h = ((bb - rr) / d + 2) * 60;
  else h = ((rr - gg) / d + 4) * 60;
  return { h, s, l };
}

export function hslToRgb(
  h: number,
  s: number,
  l: number,
): { r: number; g: number; b: number } {
  const hh = ((h % 360) + 360) % 360;
  if (s <= 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hk = hh / 360;
  const channel = (tc: number) => {
    let t = tc;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return {
    r: Math.round(channel(hk + 1 / 3) * 255),
    g: Math.round(channel(hk) * 255),
    b: Math.round(channel(hk - 1 / 3) * 255),
  };
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

export type RemapDynamicColorOptions = {
  /** Допуск по hue в градусах для цветного ключа (по умолчанию 32). */
  hueTolerance?: number;
  /**
   * Порог «серости» ключа (0–1). Если насыщенность source ниже —
   * режим gray-key (по умолчанию 0.18).
   */
  grayKeySaturation?: number;
  /**
   * В chromatic-режиме пиксели слабее этого S не трогаем (по умолчанию 0.12).
   */
  minSaturation?: number;
  /**
   * Макс. насыщенность пикселя в gray-режиме (коричневое не трогаем; по умолчанию 0.22).
   */
  maxGraySaturation?: number;
  /**
   * 1 = пиксель в зоне remap; длина width*height.
   * Без маски — весь кадр.
   */
  mask?: Uint8Array;
};

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Подмена «динамического» цвета в ImageData (in-place).
 *
 * Правило: выбранный source → ровно target.
 * Более тёмные/светлые оттенки того же семейства → тот же target со сдвигом яркости
 * (тени остаются тенями, блики — бликами).
 *
 * Для Pixi: canvas → remap → `Texture.from(canvas)`.
 */
export function remapImageDataDynamicColor(
  imageData: RgbaImageData,
  sourceHex: string,
  targetHex: string,
  options?: RemapDynamicColorOptions,
): RgbaImageData {
  const hueTol = options?.hueTolerance ?? 32;
  const grayKeySat = options?.grayKeySaturation ?? 0.18;
  const minSat = options?.minSaturation ?? 0.12;
  const maxGraySat = options?.maxGraySaturation ?? 0.22;
  const srcRgb = parseHexRgb(sourceHex);
  const tgtRgb = parseHexRgb(targetHex);
  const src = rgbToHsl(srcRgb.r, srcRgb.g, srcRgb.b);
  const tgt = rgbToHsl(tgtRgb.r, tgtRgb.g, tgtRgb.b);
  const grayKey = src.s <= grayKeySat;
  const data = imageData.data;
  const mask = options?.mask;

  for (let i = 0; i < data.length; i += 4) {
    if (mask) {
      const px = (i / 4) | 0;
      if (mask[px] === 0) continue;
    }
    const a = data[i + 3]!;
    if (a === 0) continue;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const hsl = rgbToHsl(r, g, b);

    let strength = 0;
    let outR = r;
    let outG = g;
    let outB = b;

    if (grayKey) {
      // Весь серый «скафандр»: низкая насыщенность. Коричневое/цветное — skip.
      if (hsl.s > maxGraySat) continue;
      // Мягкий край по насыщенности (ближе к коричневому — слабее).
      strength = 1 - hsl.s / maxGraySat;
      strength = strength * strength;
      if (strength < 0.02) continue;
      // Exact source → exact target; тени/свет — RGB-сдвиг относительно ключа.
      outR = clampByte(tgtRgb.r + (r - srcRgb.r));
      outG = clampByte(tgtRgb.g + (g - srcRgb.g));
      outB = clampByte(tgtRgb.b + (b - srcRgb.b));
    } else {
      if (hsl.s < minSat) continue;
      const dist = hueDistance(hsl.h, src.h);
      if (dist > hueTol) continue;
      strength = 1 - dist / hueTol;
      // Exact source → exact target; остальные — тот же hue/sat цели + ΔL.
      const out = hslToRgb(
        tgt.h,
        tgt.s,
        clamp01(tgt.l + (hsl.l - src.l)),
      );
      outR = out.r;
      outG = out.g;
      outB = out.b;
    }

    data[i] = Math.round(r + (outR - r) * strength);
    data[i + 1] = Math.round(g + (outG - g) * strength);
    data[i + 2] = Math.round(b + (outB - b) * strength);
  }
  return imageData;
}

type CanvasLikeSource = {
  width: number;
  height: number;
  naturalWidth?: number;
  naturalHeight?: number;
};

/**
 * Копия canvas/img с подменённым dynamic color (только в браузере).
 * Возвращает HTMLCanvasElement.
 */
export function remapCanvasDynamicColor(
  source: CanvasLikeSource,
  sourceHex: string,
  targetHex: string,
  options?: RemapDynamicColorOptions,
): CanvasLikeSource & { getContext: (id: "2d") => unknown } {
  const doc = globalThis as typeof globalThis & {
    document?: {
      createElement: (tag: "canvas") => {
        width: number;
        height: number;
        getContext: (id: "2d") => {
          drawImage: (img: CanvasLikeSource, x: number, y: number) => void;
          getImageData: (x: number, y: number, w: number, h: number) => RgbaImageData;
          putImageData: (data: RgbaImageData, x: number, y: number) => void;
        } | null;
      };
    };
  };
  if (!doc.document) {
    throw new Error("remapCanvasDynamicColor requires a browser DOM");
  }
  const w = source.naturalWidth || source.width;
  const h = source.naturalHeight || source.height;
  const canvas = doc.document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.drawImage(source, 0, 0);
  const imageData = ctx.getImageData(0, 0, w, h);
  remapImageDataDynamicColor(imageData, sourceHex, targetHex, options);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}
