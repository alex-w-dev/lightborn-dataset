import type {
  PuppetAnimationData,
  PuppetData,
  PuppetKeyframe,
  PuppetPartData,
  PuppetPartTransform,
} from "../types";
import { parsePuppetData, withComputedAnimationViews } from "./puppets";

const DEG = Math.PI / 180;
/** Доп. сэмплы между Spine-ключами для сглаживания bezier (кадров/сек). */
const RESAMPLE_FPS = 6;

export type SpineAtlasRegion = {
  name: string;
  /** Packed rect в текстуре (как в файле, без swap). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 90° CW в атласе — при выводе нужно unrotate. */
  rotate: boolean;
  page: string;
  pageW: number;
  pageH: number;
  /** Множитель из заголовка страницы (`scale: 0.5`). */
  scale: number;
};

/** Размещение региона после unrotate/перепаковки. */
export type DerotatedPlacement = {
  name: string;
  /** Источник в исходном atlas.png */
  src: { x: number; y: number; w: number; h: number; rotate: boolean };
  /** Куда кладём в новом атласе (уже без rotate). */
  dst: { x: number; y: number; w: number; h: number };
};

export type SpineToPuppetResult = {
  puppet: PuppetData;
  warnings: string[];
  atlasImageName: string;
  atlasScale: number;
  /** План перепаковки: unrotate + упаковка; кадры в puppet уже под dst. */
  derotatePlan: {
    width: number;
    height: number;
    placements: DerotatedPlacement[];
  };
};

type BoneSetup = {
  name: string;
  parent: string | null;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
};

type SlotInfo = {
  name: string;
  bone: string;
  attachment: string | null;
  /** Spine slot color RRGGBBAA without #. */
  color: string | null;
};

type RegionAtt = {
  /** Attachment key in skin (slot setup name). */
  name: string;
  /** Atlas region path (`name` field in Spine JSON, e.g. goblin/head). */
  path: string;
  x: number;
  y: number;
  rotation: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  /** Mesh verts/UVs — для смещения flat-region (без deform). */
  meshVertices?: number[];
  meshUvs?: number[];
};

/** Аффинная 2D: столбцы базисных векторов + translation (Spine Y-up). */
type Aff2 = {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
};

function affIdentity(): Aff2 {
  return { a: 1, b: 0, c: 0, d: 1, x: 0, y: 0 };
}

/** Local bone/attachment: T * R * S (rotation в радианах). */
function affFromTRS(
  x: number,
  y: number,
  rotationRad: number,
  scaleX: number,
  scaleY: number,
): Aff2 {
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  return {
    a: cos * scaleX,
    b: -sin * scaleY,
    c: sin * scaleX,
    d: cos * scaleY,
    x,
    y,
  };
}

function applyAff(m: Aff2, x: number, y: number): { x: number; y: number } {
  return {
    x: m.a * x + m.b * y + m.x,
    y: m.c * x + m.d * y + m.y,
  };
}

function invertAff(m: Aff2): Aff2 {
  const det = m.a * m.d - m.b * m.c;
  const id = Math.abs(det) > 1e-12 ? 1 / det : 0;
  const a = m.d * id;
  const b = -m.b * id;
  const c = -m.c * id;
  const d = m.a * id;
  return {
    a,
    b,
    c,
    d,
    x: -(a * m.x + b * m.y),
    y: -(c * m.x + d * m.y),
  };
}

function mulAff(p: Aff2, l: Aff2): Aff2 {
  return {
    a: p.a * l.a + p.b * l.c,
    b: p.a * l.b + p.b * l.d,
    c: p.c * l.a + p.d * l.c,
    d: p.c * l.b + p.d * l.d,
    x: p.a * l.x + p.b * l.y + p.x,
    y: p.c * l.x + p.d * l.y + p.y,
  };
}

/** Разложение в TRS (shear отбрасывается — для canvas/puppet). */
function affToTRS(m: Aff2): {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
} {
  const scaleX = Math.hypot(m.a, m.c) || 1e-8;
  const det = m.a * m.d - m.b * m.c;
  let scaleY = Math.hypot(m.b, m.d) || 1e-8;
  if (det < 0) scaleY = -scaleY;
  return {
    x: m.x,
    y: m.y,
    rotation: Math.atan2(m.c, m.a),
    scaleX,
    scaleY,
  };
}

/** Spine Y-up affine → puppet Y-down TRS. */
function affToPuppetTRS(m: Aff2): {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
} {
  // Reflect through X: Y' = -Y. Equiv. conjugating linear part by diag(1,-1).
  const flipped: Aff2 = {
    a: m.a,
    b: -m.b,
    c: -m.c,
    d: m.d,
    x: m.x,
    y: -m.y,
  };
  return affToTRS(flipped);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Парсер Spine `.atlas` (libgdx). */
export function parseSpineAtlas(text: string): SpineAtlasRegion[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const regions: SpineAtlasRegion[] = [];
  let page = "";
  let pageW = 0;
  let pageH = 0;
  let pageScale = 1;
  let i = 0;

  // Spine atlas: ключи часто с отступом, но встречаются и без (export без indent).
  const readKV = (line: string): { key: string; value: string } | null => {
    const m = /^\s*([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (!m) return null;
    return { key: m[1]!, value: m[2]!.trim() };
  };

  while (i < lines.length) {
    const line = lines[i] ?? "";
    i += 1;
    if (!line.trim()) continue;

    if (!line.startsWith(" ") && !line.startsWith("\t")) {
      // page name or region name — page names usually end with .png
      if (/\.(png|jpg|jpeg|webp)$/i.test(line.trim())) {
        page = line.trim();
        pageW = 0;
        pageH = 0;
        pageScale = 1;
        while (i < lines.length) {
          const kv = readKV(lines[i] ?? "");
          if (!kv) break;
          i += 1;
          if (kv.key === "size") {
            const [a, b] = kv.value.split(",").map((s) => Number(s.trim()));
            pageW = a || 0;
            pageH = b || 0;
          } else if (kv.key === "scale") {
            const s = Number(kv.value);
            if (Number.isFinite(s) && s > 0) pageScale = s;
          }
        }
        continue;
      }

      const name = line.trim();
      let x = 0;
      let y = 0;
      let w = 0;
      let h = 0;
      let rotate = false;
      while (i < lines.length) {
        const kv = readKV(lines[i] ?? "");
        if (!kv) break;
        i += 1;
        if (kv.key === "rotate") {
          rotate =
            kv.value === "true" ||
            kv.value === "90" ||
            Number(kv.value) === 90;
        } else if (kv.key === "xy") {
          const [a, b] = kv.value.split(",").map((s) => Number(s.trim()));
          x = a || 0;
          y = b || 0;
        } else if (kv.key === "size") {
          const [a, b] = kv.value.split(",").map((s) => Number(s.trim()));
          w = a || 0;
          h = b || 0;
        } else if (kv.key === "bounds") {
          // Spine 4.x: bounds: x, y, w, h — логический размер (как size:).
          // При rotate:90 в PNG упаковано как h×w.
          const nums = kv.value.split(",").map((s) => Number(s.trim()));
          x = nums[0] || 0;
          y = nums[1] || 0;
          w = nums[2] || 0;
          h = nums[3] || 0;
        }
      }
      regions.push({
        name,
        x,
        y,
        w,
        h,
        rotate,
        page,
        pageW,
        pageH,
        scale: pageScale,
      });
    }
  }
  return regions;
}

/** Логический размер региона (кадр puppet / до pack-rotate). */
export function regionLogicalSize(r: SpineAtlasRegion): {
  w: number;
  h: number;
} {
  return { w: r.w, h: r.h };
}

/** Размер прямоугольника в page PNG (после pack-rotate). */
export function regionPackedSize(r: SpineAtlasRegion): {
  w: number;
  h: number;
} {
  return r.rotate ? { w: r.h, h: r.w } : { w: r.w, h: r.h };
}

type PackRect = { x: number; y: number; w: number; h: number };

/** MaxRects: разрезать free-rect после размещения (правый + верхний остатки). */
function maxRectsSplit(free: PackRect[], used: PackRect): PackRect[] {
  const next: PackRect[] = [];
  for (const f of free) {
    if (
      used.x >= f.x + f.w ||
      used.x + used.w <= f.x ||
      used.y >= f.y + f.h ||
      used.y + used.h <= f.y
    ) {
      next.push(f);
      continue;
    }
    if (used.x > f.x) {
      next.push({ x: f.x, y: f.y, w: used.x - f.x, h: f.h });
    }
    if (used.x + used.w < f.x + f.w) {
      next.push({
        x: used.x + used.w,
        y: f.y,
        w: f.x + f.w - (used.x + used.w),
        h: f.h,
      });
    }
    if (used.y > f.y) {
      next.push({ x: f.x, y: f.y, w: f.w, h: used.y - f.y });
    }
    if (used.y + used.h < f.y + f.h) {
      next.push({
        x: f.x,
        y: used.y + used.h,
        w: f.w,
        h: f.y + f.h - (used.y + used.h),
      });
    }
  }
  // Убрать free-rects, полностью покрытые другим.
  return next.filter((a, i) => {
    if (a.w <= 0 || a.h <= 0) return false;
    return !next.some(
      (b, j) =>
        i !== j &&
        a.x >= b.x &&
        a.y >= b.y &&
        a.x + a.w <= b.x + b.w &&
        a.y + a.h <= b.y + b.h,
    );
  });
}

/**
 * Упаковка в заданный бит: MaxRects Best Short Side Fit.
 * `gap` — зазор между спрайтами (уже заложен в w/h items).
 */
function packMaxRects(
  items: { w: number; h: number; index: number }[],
  binW: number,
  binH: number,
): { x: number; y: number; index: number }[] | null {
  let free: PackRect[] = [{ x: 0, y: 0, w: binW, h: binH }];
  const placed: { x: number; y: number; index: number }[] = [];
  for (const it of items) {
    let best: { x: number; y: number; short: number; leftover: number } | null =
      null;
    for (const f of free) {
      if (it.w > f.w || it.h > f.h) continue;
      const short = Math.min(f.w - it.w, f.h - it.h);
      const leftover = Math.max(f.w - it.w, f.h - it.h);
      if (
        !best ||
        short < best.short ||
        (short === best.short && leftover < best.leftover) ||
        (short === best.short &&
          leftover === best.leftover &&
          (f.y < best.y || (f.y === best.y && f.x < best.x)))
      ) {
        best = { x: f.x, y: f.y, short, leftover };
      }
    }
    if (!best) return null;
    const used: PackRect = { x: best.x, y: best.y, w: it.w, h: it.h };
    free = maxRectsSplit(free, used);
    placed.push({ x: best.x, y: best.y, index: it.index });
  }
  return placed;
}

/** Упаковка unrotated регионов в новый атлас; кадры = dst. */
export function buildDerotatePlan(
  regions: SpineAtlasRegion[],
): SpineToPuppetResult["derotatePlan"] {
  const pad = 2;
  if (!regions.length) {
    return { width: 1, height: 1, placements: [] };
  }

  const items = regions.map((r, index) => {
    const logical = regionLogicalSize(r);
    const packed = regionPackedSize(r);
    return {
      index,
      region: r,
      w: logical.w,
      h: logical.h,
      // +pad справа/снизу у каждого, кроме что финальный trim по bbox
      pw: logical.w + pad,
      ph: logical.h + pad,
      packed,
    };
  });

  // Крупные сначала — MaxRects лучше заполняет дыры.
  const order = [...items].sort(
    (a, b) =>
      Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h,
  );
  const packItems = order.map((it) => ({
    w: it.pw,
    h: it.ph,
    index: it.index,
  }));

  const area = items.reduce((s, it) => s + it.pw * it.ph, 0);
  const maxW = Math.max(...items.map((it) => it.pw));
  const maxH = Math.max(...items.map((it) => it.ph));
  const ideal = Math.max(maxW, maxH, Math.ceil(Math.sqrt(area)));

  type Candidate = {
    width: number;
    height: number;
    placements: DerotatedPlacement[];
    score: number;
  };
  const scored: Candidate[] = [];

  const tryBin = (binW: number, binH: number) => {
    if (binW < maxW || binH < maxH) return;
    const pos = packMaxRects(packItems, binW, binH);
    if (!pos) return;
    let maxR = 0;
    let maxB = 0;
    const placements: DerotatedPlacement[] = new Array(items.length);
    for (const p of pos) {
      const it = items[p.index]!;
      // +pad с края бина
      const x = p.x + pad;
      const y = p.y + pad;
      placements[p.index] = {
        name: it.region.name,
        src: {
          x: it.region.x,
          y: it.region.y,
          w: it.packed.w,
          h: it.packed.h,
          rotate: it.region.rotate,
        },
        dst: { x, y, w: it.w, h: it.h },
      };
      maxR = Math.max(maxR, x + it.w);
      maxB = Math.max(maxB, y + it.h);
    }
    const width = Math.max(maxR + pad, 1);
    const height = Math.max(maxB + pad, 1);
    const usedArea = width * height;
    const aspect =
      Math.max(width, height) / Math.max(Math.min(width, height), 1);
    // Минимум площади, затем ближе к квадрату.
    const score = usedArea * (1 + (aspect - 1) * 0.35);
    scored.push({ width, height, placements, score });
  };

  // Кандидаты: около √area и чуть шире/уже — ищем компактный квадрат.
  const widths = new Set<number>();
  for (const f of [0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2]) {
    widths.add(Math.max(maxW, Math.ceil(ideal * f)));
  }
  widths.add(maxW);
  for (const w of [...widths].sort((a, b) => a - b)) {
    tryBin(w, Math.max(maxH, w));
    tryBin(w, Math.max(maxH, Math.ceil(area / w + maxH)));
    tryBin(w, Math.max(maxH, Math.ceil(w * 1.25)));
  }

  // Fallback: растущий квадрат, если все кандидаты не влезли (не должно).
  if (!scored.length) {
    let side = ideal;
    for (let i = 0; i < 24 && !scored.length; i++) {
      tryBin(side, side);
      side = Math.ceil(side * 1.15);
    }
  }
  if (!scored.length) {
    throw new Error("spine: atlas pack failed");
  }
  scored.sort((a, b) => a.score - b.score);
  const best = scored[0]!;
  return {
    width: best.width,
    height: best.height,
    placements: best.placements,
  };
}

function parseBones(raw: unknown): BoneSetup[] {
  if (!Array.isArray(raw)) return [];
  const out: BoneSetup[] = [];
  for (const b of raw) {
    if (!isObject(b)) continue;
    const name = String(b.name ?? "").trim();
    if (!name) continue;
    out.push({
      name,
      parent: b.parent != null ? String(b.parent) : null,
      x: Number(b.x) || 0,
      y: Number(b.y) || 0,
      rotation: Number(b.rotation) || 0,
      scaleX: b.scaleX != null ? Number(b.scaleX) || 0 : 1,
      scaleY: b.scaleY != null ? Number(b.scaleY) || 0 : 1,
    });
  }
  return out;
}

function parseSlots(raw: unknown): SlotInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: SlotInfo[] = [];
  for (const s of raw) {
    if (!isObject(s)) continue;
    const name = String(s.name ?? "").trim();
    const bone = String(s.bone ?? "").trim();
    if (!name || !bone) continue;
    const colorRaw =
      s.color != null && String(s.color).trim()
        ? String(s.color).trim().replace(/^#/, "")
        : null;
    out.push({
      name,
      bone,
      attachment: s.attachment != null ? String(s.attachment) : null,
      color:
        colorRaw && /^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(colorRaw)
          ? colorRaw.toLowerCase()
          : null,
    });
  }
  return out;
}

/** Каталог mesh geometry: skin|slot|att → verts/uvs (для linkedmesh). */
function collectSkinMeshGeometry(
  raw: unknown,
): Map<string, { vertices: number[]; uvs: number[] }> {
  const out = new Map<string, { vertices: number[]; uvs: number[] }>();
  const ingest = (skinName: string, slotMap: Record<string, unknown>) => {
    for (const [slotName, atts] of Object.entries(slotMap)) {
      if (!isObject(atts)) continue;
      for (const [attName, att] of Object.entries(atts)) {
        if (!isObject(att)) continue;
        if (!Array.isArray(att.vertices) || !Array.isArray(att.uvs)) continue;
        const vertices = att.vertices.map((n) => Number(n) || 0);
        const uvs = att.uvs.map((n) => Number(n) || 0);
        out.set(`${skinName}|${slotName}|${attName}`, { vertices, uvs });
      }
    }
  };
  if (Array.isArray(raw)) {
    for (const skin of raw) {
      if (!isObject(skin) || !isObject(skin.attachments)) continue;
      ingest(String(skin.name ?? "default"), skin.attachments as Record<string, unknown>);
    }
  } else if (isObject(raw)) {
    for (const [skinName, skin] of Object.entries(raw)) {
      if (!isObject(skin)) continue;
      const slotMap = isObject(skin.attachments)
        ? (skin.attachments as Record<string, unknown>)
        : skin;
      ingest(skinName, slotMap);
    }
  }
  return out;
}

/**
 * Mesh verts (+ UV) в local slot-bone (setup). Weighted → world → inv(slot).
 */
function meshPointsInSlotBone(
  vertices: number[],
  uvs: number[],
  bones: BoneSetup[],
  slotBoneName: string,
): { pts: Array<{ x: number; y: number }>; uvs: Array<{ u: number; v: number }> } | null {
  if (!vertices.length || !uvs.length || uvs.length % 2 !== 0) return null;
  const pose = new Map(bones.map((b) => [b.name, b] as const));
  const worlds = boneWorldsSpine(bones, pose);
  const slotW = worlds.get(slotBoneName) ?? affIdentity();
  const inv = invertAff(slotW);
  const pts: Array<{ x: number; y: number }> = [];
  const uvOut: Array<{ u: number; v: number }> = [];
  const nVerts = uvs.length / 2;

  if (vertices.length === uvs.length) {
    for (let i = 0; i < nVerts; i++) {
      pts.push({ x: vertices[i * 2]!, y: vertices[i * 2 + 1]! });
      uvOut.push({ u: uvs[i * 2]!, v: uvs[i * 2 + 1]! });
    }
  } else {
    let i = 0;
    while (i < vertices.length && pts.length < nVerts) {
      const boneCount = vertices[i++]!;
      if (!Number.isFinite(boneCount) || boneCount < 0) break;
      let wx = 0;
      let wy = 0;
      for (let b = 0; b < boneCount; b++) {
        const bi = vertices[i++]!;
        const lx = vertices[i++]!;
        const ly = vertices[i++]!;
        const w = vertices[i++]!;
        const bone = bones[bi];
        if (!bone) continue;
        const wp = applyAff(worlds.get(bone.name) ?? affIdentity(), lx, ly);
        wx += wp.x * w;
        wy += wp.y * w;
      }
      const k = pts.length;
      pts.push(applyAff(inv, wx, wy));
      uvOut.push({ u: uvs[k * 2]!, v: uvs[k * 2 + 1]! });
    }
  }
  if (!pts.length) return null;
  return { pts, uvs: uvOut };
}

/**
 * Flat cutout из mesh: affine UV→bone-local → TRS региона (как Spine region).
 * `width`/`height` — размер attachment в тех же единицах, что verts.
 */
function meshFlatTRSInSlotBone(
  vertices: number[],
  uvs: number[],
  bones: BoneSetup[],
  slotBoneName: string,
  width: number,
  height: number,
): { x: number; y: number; rotation: number; scaleX: number; scaleY: number } | null {
  const data = meshPointsInSlotBone(vertices, uvs, bones, slotBoneName);
  if (!data) return null;
  const { pts, uvs: uv } = data;
  const n = pts.length;
  const aabbFallback = () => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    };
  };
  if (n < 3) return aabbFallback();

  let meanU = 0;
  let meanV = 0;
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < n; i++) {
    meanU += uv[i]!.u;
    meanV += uv[i]!.v;
    meanX += pts[i]!.x;
    meanY += pts[i]!.y;
  }
  meanU /= n;
  meanV /= n;
  meanX /= n;
  meanY /= n;

  let suu = 0;
  let svv = 0;
  let suv = 0;
  let sux = 0;
  let svx = 0;
  let suy = 0;
  let svy = 0;
  for (let i = 0; i < n; i++) {
    const du = uv[i]!.u - meanU;
    const dv = uv[i]!.v - meanV;
    const dx = pts[i]!.x - meanX;
    const dy = pts[i]!.y - meanY;
    suu += du * du;
    svv += dv * dv;
    suv += du * dv;
    sux += du * dx;
    svx += dv * dx;
    suy += du * dy;
    svy += dv * dy;
  }

  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12) return aabbFallback();
  const invDet = 1 / det;
  const xU = invDet * (svv * sux - suv * svx);
  const xV = invDet * (suu * svx - suv * sux);
  const yU = invDet * (svv * suy - suv * svy);
  const yV = invDet * (suu * svy - suv * suy);

  const w = width > 1e-6 ? width : Math.hypot(xU, yU) || 1;
  const h = height > 1e-6 ? height : Math.hypot(xV, yV) || 1;
  // Центр (u=v=0.5); матрица: region local (px,py) → bone.
  const x = meanX + xU * (0.5 - meanU) + xV * (0.5 - meanV);
  const y = meanY + yU * (0.5 - meanU) + yV * (0.5 - meanV);
  // columns = images of (1,0) and (0,1) in region pixels
  const trs = affToTRS({
    a: xU / w,
    b: xV / h,
    c: yU / w,
    d: yV / h,
    x,
    y,
  });
  return {
    x: trs.x,
    y: trs.y,
    rotation: (trs.rotation * 180) / Math.PI,
    scaleX: trs.scaleX,
    scaleY: trs.scaleY,
  };
}

/** Skin attachments: slotName → attachmentName → region props. Merges default + preferred. */
function parseDefaultSkinAttachments(
  raw: unknown,
  warnings: string[],
  preferredSkin?: string,
): Map<string, Map<string, RegionAtt>> {
  const result = new Map<string, Map<string, RegionAtt>>();
  const meshGeo = collectSkinMeshGeometry(raw);

  const ingestSlotMap = (slotMap: Record<string, unknown>, skinName: string) => {
    for (const [slotName, atts] of Object.entries(slotMap)) {
      if (!isObject(atts)) continue;
      let inner = result.get(slotName);
      if (!inner) {
        inner = new Map<string, RegionAtt>();
        result.set(slotName, inner);
      }
      for (const [attName, att] of Object.entries(atts)) {
        if (!isObject(att)) continue;
        const type = att.type != null ? String(att.type) : "region";
        const isMesh =
          type === "mesh" ||
          type === "linkedmesh" ||
          att.vertices != null;
        if (
          type !== "region" &&
          type !== "regionsequence" &&
          type !== "" &&
          !isMesh
        ) {
          warnings.push(`skip attachment type ${type}: ${slotName}/${attName}`);
          continue;
        }
        if (isMesh) {
          warnings.push(
            `mesh ${slotName}/${attName}: imported as flat region (no deform)`,
          );
        }
        // Spine: `path` → имя региона в atlas; иначе `name`; иначе ключ attachment.
        const pathRaw =
          att.path != null && String(att.path).trim()
            ? String(att.path).trim()
            : att.name != null && String(att.name).trim()
              ? String(att.name).trim()
              : attName;
        let meshVertices: number[] | undefined;
        let meshUvs: number[] | undefined;
        if (Array.isArray(att.vertices) && Array.isArray(att.uvs)) {
          meshVertices = att.vertices.map((n) => Number(n) || 0);
          meshUvs = att.uvs.map((n) => Number(n) || 0);
        } else if (type === "linkedmesh") {
          const parentSkin =
            att.skin != null ? String(att.skin) : skinName;
          const parentAtt =
            att.parent != null ? String(att.parent) : attName;
          const geo =
            meshGeo.get(`${parentSkin}|${slotName}|${parentAtt}`) ??
            meshGeo.get(`${parentSkin}|${parentAtt}|${parentAtt}`);
          if (geo) {
            meshVertices = geo.vertices;
            meshUvs = geo.uvs;
          }
        }
        const regionAtt: RegionAtt = {
          name: attName,
          path: pathRaw,
          x: Number(att.x) || 0,
          y: Number(att.y) || 0,
          rotation: Number(att.rotation) || 0,
          width: Number(att.width) || 0,
          height: Number(att.height) || 0,
          scaleX: att.scaleX != null ? Number(att.scaleX) || 0 : 1,
          scaleY: att.scaleY != null ? Number(att.scaleY) || 0 : 1,
        };
        if (meshVertices && meshUvs) {
          regionAtt.meshVertices = meshVertices;
          regionAtt.meshUvs = meshUvs;
        }
        inner.set(attName, regionAtt);
      }
      if (!inner.size) result.delete(slotName);
    }
  };

  const ingestNamed = (name: string) => {
    if (Array.isArray(raw)) {
      const skin = raw.find((s) => isObject(s) && s.name === name);
      if (isObject(skin) && isObject(skin.attachments)) {
        ingestSlotMap(skin.attachments as Record<string, unknown>, name);
        return true;
      }
    } else if (isObject(raw) && isObject(raw[name])) {
      const skin = raw[name] as Record<string, unknown>;
      if (isObject(skin.attachments)) {
        ingestSlotMap(skin.attachments as Record<string, unknown>, name);
      } else {
        ingestSlotMap(skin, name);
      }
      return true;
    }
    return false;
  };

  ingestNamed("default");
  const prefer = preferredSkin?.trim();
  if (prefer && prefer !== "default") {
    if (!ingestNamed(prefer)) {
      warnings.push(`skin "${prefer}" not found; using default only`);
    } else {
      warnings.push(`using skin "${prefer}" (merged over default)`);
    }
  } else if (Array.isArray(raw) && result.size === 0) {
    const first = raw.find((s) => isObject(s) && isObject(s.attachments));
    if (isObject(first) && isObject(first.attachments)) {
      ingestSlotMap(
        first.attachments as Record<string, unknown>,
        String(first.name ?? "default"),
      );
    }
  }
  return result;
}

/**
 * Миры костей в Spine Y-up как affine (корректно при non-uniform scale).
 * `pose` — итоговый local (setup + timeline).
 */
function boneWorldsSpine(
  bones: BoneSetup[],
  pose: Map<string, BoneSetup>,
): Map<string, Aff2> {
  const cache = new Map<string, Aff2>();
  const visiting = new Set<string>();

  function world(name: string): Aff2 {
    const hit = cache.get(name);
    if (hit) return hit;
    if (visiting.has(name)) return affIdentity();
    visiting.add(name);
    const local = pose.get(name);
    if (!local) {
      visiting.delete(name);
      return affIdentity();
    }
    const localAff = affFromTRS(
      local.x,
      local.y,
      local.rotation * DEG,
      local.scaleX,
      local.scaleY,
    );
    const out = !local.parent
      ? localAff
      : mulAff(world(local.parent), localAff);
    visiting.delete(name);
    cache.set(name, out);
    return out;
  }

  for (const b of bones) world(b.name);
  return cache;
}

function attachmentLocalAff(att: RegionAtt): Aff2 {
  return affFromTRS(
    att.x,
    att.y,
    att.rotation * DEG,
    att.scaleX,
    att.scaleY,
  );
}

/**
 * Spine `skeleton.x/y/width/height` — AABB setup в Y-up.
 * В puppet: Y вниз, координаты × atlasScale.
 */
function spineSkeletonView(
  raw: unknown,
  atlasScale: number,
): { x: number; y: number; w: number; h: number } | null {
  if (!isObject(raw)) return null;
  const sx = Number(raw.x);
  const sy = Number(raw.y);
  const sw = Number(raw.width);
  const sh = Number(raw.height);
  if (![sx, sy, sw, sh].every((n) => Number.isFinite(n)) || sw <= 0 || sh <= 0) {
    return null;
  }
  const s = atlasScale > 0 ? atlasScale : 1;
  return {
    x: sx * s,
    y: -(sy + sh) * s,
    w: sw * s,
    h: sh * s,
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function trsToTransform(w: {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}): PuppetPartTransform {
  // Отражение предпочитаем как scaleX < 0 (горизонтальный flip cutout).
  // sy < 0 → sx < 0 + π; сам sx < 0 не трогаем — иначе root.scaleX < 0
  // превращается в поворот на 180° без зеркала (лицо/меч «не туда»).
  let rot = w.rotation;
  let sx = w.scaleX;
  let sy = w.scaleY;
  if (sy < 0) {
    sy = -sy;
    sx = -sx;
    rot += Math.PI;
  }
  // [-π, π]
  rot = ((rot + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  const tr: PuppetPartTransform = {
    x: round3(w.x),
    y: round3(w.y),
    rotation: round3(rot),
  };
  sx = round3(sx);
  sy = round3(sy);
  if (sx !== 1) tr.scaleX = sx;
  if (sy !== 1) tr.scaleY = sy;
  return tr;
}

type TimelineRotate = { time: number; angle: number };
type TimelineXY = { time: number; x: number; y: number };
type TimelineScale = { time: number; x: number; y: number };
type TimelineAlpha = { time: number; a: number };
type TimelineAttach = { time: number; name: string | null };

function parseAttachmentTimeline(raw: unknown): TimelineAttach[] {
  if (!Array.isArray(raw)) return [];
  const out: TimelineAttach[] = [];
  for (const k of raw) {
    if (!isObject(k)) continue;
    const time = Number(k.time) || 0;
    const name =
      k.name == null || k.name === ""
        ? null
        : String(k.name);
    out.push({ time, name });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/**
 * Имена attachments, которые могут появиться на экране: setup слота,
 * ключи attachment-таймлайнов, synth-default при color без setup
 * (att с именем слота — как в сэмплере анимаций). Остальное из скина
 * в parts/atlas не кладём (кадры FX-последовательностей без анимаций и т.п.).
 */
function collectReachableAttachmentNames(
  slots: SlotInfo[],
  skinAtts: Map<string, Map<string, RegionAtt>>,
  animations: unknown,
): Set<string> {
  const reachable = new Set<string>();
  for (const s of slots) {
    if (s.attachment) reachable.add(s.attachment);
  }
  const colorSlots = new Set<string>();
  if (isObject(animations)) {
    for (const animVal of Object.values(animations)) {
      if (!isObject(animVal) || !isObject(animVal.slots)) continue;
      for (const [sName, tl] of Object.entries(
        animVal.slots as Record<string, unknown>,
      )) {
        if (!isObject(tl)) continue;
        if (tl.rgba || tl.rgba2 || tl.alpha || tl.color) {
          colorSlots.add(sName);
        }
        if (!Array.isArray(tl.attachment)) continue;
        for (const k of tl.attachment) {
          if (!isObject(k)) continue;
          if (k.name == null || k.name === "") continue;
          reachable.add(String(k.name));
        }
      }
    }
  }
  const setupBySlot = new Map(slots.map((s) => [s.name, s.attachment]));
  for (const sName of colorSlots) {
    if (setupBySlot.get(sName) != null) continue;
    const slotMap = skinAtts.get(sName);
    if (slotMap?.has(sName)) reachable.add(sName);
  }
  return reachable;
}

/** Step-timeline: до первого ключа — setup, дальше последнее name с time<=t. */
function sampleAttachmentName(
  keys: TimelineAttach[],
  t: number,
  setupName: string | null,
): string | null {
  if (!keys.length) return setupName;
  let cur: string | null = setupName;
  for (const k of keys) {
    if (k.time > t) break;
    cur = k.name;
  }
  return cur;
}

function safePartToken(s: string): string {
  return s.replace(/[^\w.-]+/g, "_");
}

function lerpNum(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

/** Кратчайший путь по кругу (радианы). */
function lerpAngleRad(a: number, b: number, u: number): number {
  let d = b - a;
  d = ((d + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a + d * u;
}

/** Развернуть angle к непрерывности относительно prev (±π). */
function unwrapAngleRad(prev: number, next: number): number {
  let r = next;
  while (r - prev > Math.PI) r -= Math.PI * 2;
  while (r - prev < -Math.PI) r += Math.PI * 2;
  return r;
}

function sampleKeyed<T extends { time: number }>(
  keys: T[],
  t: number,
  pick: (a: T, b: T, u: number) => number,
  single: (k: T) => number,
  fallback: number,
): number {
  if (!keys.length) return fallback;
  // До первого ключа — setup (fallback), не значение первого ключа.
  if (t < keys[0]!.time) return fallback;
  const last = keys[keys.length - 1]!;
  if (t >= last.time) return single(last);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (t >= a.time && t <= b.time) {
      const span = b.time - a.time;
      const u = span > 0 ? (t - a.time) / span : 0;
      return pick(a, b, u);
    }
  }
  return single(last);
}

/**
 * Spine 4.x JSON: rotate/translate — смещения от setup.
 * Опущенное поле ключа = дефолт таймлайна (0), НЕ значение предыдущего ключа.
 * Иначе «хвостовой» ключ `{"time": duration}` не замыкает loop на старт.
 */
function parseRotateTimeline(raw: unknown): TimelineRotate[] {
  if (!Array.isArray(raw)) return [];
  const out: TimelineRotate[] = [];
  for (const k of raw) {
    if (!isObject(k)) continue;
    const angle =
      k.angle != null || k.value != null
        ? Number(k.angle ?? k.value) || 0
        : 0;
    out.push({ time: Number(k.time) || 0, angle });
  }
  return out.sort((a, b) => a.time - b.time);
}

function parseTranslateTimeline(raw: unknown): TimelineXY[] {
  if (!Array.isArray(raw)) return [];
  const out: TimelineXY[] = [];
  for (const k of raw) {
    if (!isObject(k)) continue;
    const x = k.x != null ? Number(k.x) || 0 : 0;
    const y = k.y != null ? Number(k.y) || 0 : 0;
    out.push({ time: Number(k.time) || 0, x, y });
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * Scale в JSON — абсолютный множитель (1 = 100%). Опущенные x/y = 1.
 * Таймлайн без единого x/y — игнор (иначе setup scale сбрасывается в 1).
 */
function parseScaleTimeline(raw: unknown): TimelineScale[] {
  if (!Array.isArray(raw)) return [];
  let anyValue = false;
  for (const k of raw) {
    if (isObject(k) && (k.x != null || k.y != null)) {
      anyValue = true;
      break;
    }
  }
  if (!anyValue) return [];
  const out: TimelineScale[] = [];
  for (const k of raw) {
    if (!isObject(k)) continue;
    let x = 1;
    let y = 1;
    if (k.x != null) {
      const v = Number(k.x);
      x = Number.isFinite(v) ? v : 1;
    }
    if (k.y != null) {
      const v = Number(k.y);
      y = Number.isFinite(v) ? v : 1;
    }
    out.push({ time: Number(k.time) || 0, x, y });
  }
  return out.sort((a, b) => a.time - b.time);
}

function parseAlphaFromSlotColor(raw: unknown): TimelineAlpha[] {
  if (!Array.isArray(raw)) return [];
  const out: TimelineAlpha[] = [];
  for (const k of raw) {
    if (!isObject(k)) continue;
    const time = Number(k.time) || 0;
    let a = 1;
    if (typeof k.color === "string" && k.color.length >= 8) {
      a = parseInt(k.color.slice(6, 8), 16) / 255;
    } else if (k.a != null) {
      a = Number(k.a);
      if (a > 1) a = a / 255;
    }
    out.push({ time, a: Number.isFinite(a) ? a : 1 });
  }
  return out.sort((a, b) => a.time - b.time);
}

function animDuration(anim: Record<string, unknown>): number {
  let max = 0;
  const walk = (v: unknown) => {
    if (Array.isArray(v)) {
      for (const item of v) {
        if (isObject(item) && item.time != null) {
          max = Math.max(max, Number(item.time) || 0);
        } else walk(item);
      }
    } else if (isObject(v)) {
      for (const child of Object.values(v)) walk(child);
    }
  };
  walk(anim);
  return Math.max(max, 1 / RESAMPLE_FPS);
}

function collectAnimTimes(anim: Record<string, unknown>, duration: number): number[] {
  const times = new Set<number>([0, duration]);
  const walk = (v: unknown) => {
    if (Array.isArray(v)) {
      for (const item of v) {
        if (isObject(item) && item.time != null) {
          const t = Number(item.time);
          if (Number.isFinite(t) && t >= 0) times.add(t);
        } else walk(item);
      }
    } else if (isObject(v)) {
      for (const child of Object.values(v)) walk(child);
    }
  };
  walk(anim);
  // лёгкий resample между ключами (bezier в Spine)
  const sorted = [...times].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    const span = b - a;
    if (span <= 1 / RESAMPLE_FPS) continue;
    const steps = Math.min(8, Math.floor(span * RESAMPLE_FPS));
    for (let s = 1; s < steps; s++) {
      times.add(a + (span * s) / steps);
    }
  }
  return [...times].sort((a, b) => a - b);
}

/**
 * Конвертация Spine skeleton JSON + `.atlas` → PuppetData (region cutout).
 * PNG атласа не трогаем — кадры ссылаются на регионы страницы.
 */
export function spineExportToPuppet(params: {
  skeletonJson: unknown;
  atlasText: string;
  /** Named skin to merge over default (e.g. goblins → "goblin"). */
  skinName?: string;
}): SpineToPuppetResult {
  const warnings: string[] = [];
  if (!isObject(params.skeletonJson)) {
    throw new Error("spine: skeleton must be a JSON object");
  }
  const skel = params.skeletonJson;
  const regions = parseSpineAtlas(params.atlasText);
  if (!regions.length) {
    throw new Error("spine: atlas has no regions");
  }
  const regionByName = new Map(regions.map((r) => [r.name, r]));
  const atlasImageName = regions[0]!.page || "atlas.png";
  const pageScale = regions[0]!.scale || 1;

  const bonesRaw = parseBones(skel.bones);
  if (!bonesRaw.length) throw new Error("spine: no bones");
  /**
   * Atlas `scale` переводит skeleton units → пиксели атласа.
   * Если |root.scale| ≈ pageScale, magnitude уже «сидит» в root: умножаем
   * координаты на pageScale и оставляем у root только знак (±1), иначе
   * world-scale 0.3 попадает в parts и жмёт уже-упакованные кадры ещё раз.
   */
  const rootBone = bonesRaw.find((b) => !b.parent) ?? bonesRaw[0]!;
  const slots = parseSlots(skel.slots);
  const skinAtts = parseDefaultSkinAttachments(
    skel.skins,
    warnings,
    params.skinName,
  );

  // Mesh → flat region: TRS из UV→verts (Spine Y-up bone-local).
  for (const slot of slots) {
    const slotMap = skinAtts.get(slot.name);
    if (!slotMap) continue;
    for (const att of slotMap.values()) {
      if (!att.meshVertices?.length || !att.meshUvs?.length) continue;
      const flat = meshFlatTRSInSlotBone(
        att.meshVertices,
        att.meshUvs,
        bonesRaw,
        slot.bone,
        att.width,
        att.height,
      );
      if (!flat) continue;
      // Cutout без UV-отражения: иначе local det<0 гасит root.scaleX<0
      // и руки остаются без горизонтального зеркала, в отличие от region-частей.
      let flatRot = flat.rotation * DEG;
      let flatSx = flat.scaleX;
      let flatSy = flat.scaleY;
      if (flatSy < 0) {
        flatSy = -flatSy;
        flatSx = -flatSx;
        flatRot += Math.PI;
      }
      if (flatSx < 0) {
        flatSx = -flatSx;
        flatRot += Math.PI;
      }
      flatRot =
        ((flatRot + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) -
        Math.PI;
      att.x = flat.x;
      att.y = flat.y;
      att.rotation = (flatRot * 180) / Math.PI;
      att.scaleX *= flatSx;
      att.scaleY *= flatSy;
      delete att.meshVertices;
      delete att.meshUvs;
    }
  }

  // root.scaleX < 0 оставляем: зеркало уходит в world TRS как scaleX < 0.
  if (rootBone.scaleX < 0) {
    warnings.push("root scaleX < 0: keep mirror as part scaleX < 0");
  }

  const rootMag = Math.max(
    Math.abs(rootBone.scaleX),
    Math.abs(rootBone.scaleY),
  );
  const rootMagMatchesPage =
    pageScale !== 1 && Math.abs(rootMag - pageScale) < 0.051;
  const atlasScale = pageScale > 0 ? pageScale : 1;
  if (rootMagMatchesPage) {
    warnings.push(
      `root scale ±${rootMag} → ±1; coords ×${atlasScale} (atlas page scale)`,
    );
  } else if (atlasScale !== 1) {
    warnings.push(
      `atlas scale ${atlasScale}: bone/attachment coords scaled to pixel space`,
    );
  }

  // Skeleton space → pixel space (atlas scale); root magnitude → знак.
  const bones: BoneSetup[] = bonesRaw.map((b) => {
    const isRoot = b.name === rootBone.name;
    let scaleX = b.scaleX;
    let scaleY = b.scaleY;
    if (rootMagMatchesPage && isRoot) {
      scaleX = b.scaleX < 0 ? -1 : 1;
      scaleY = b.scaleY < 0 ? -1 : 1;
    }
    return {
      ...b,
      x: b.x * atlasScale,
      y: b.y * atlasScale,
      scaleX,
      scaleY,
    };
  });
  for (const slotMap of skinAtts.values()) {
    for (const att of slotMap.values()) {
      att.x *= atlasScale;
      att.y *= atlasScale;
      delete att.meshVertices;
      delete att.meshUvs;
    }
  }

  if (skel.ik != null || skel.ikConstraints != null) {
    warnings.push("IK constraints ignored");
  }
  if (skel.transform != null || skel.transformConstraints != null) {
    warnings.push("transform constraints ignored");
  }
  if (skel.path != null || skel.pathConstraints != null) {
    warnings.push("path constraints ignored");
  }

  type PartLink = {
    slot: string;
    bone: string;
    attKey: string;
    partName: string;
    att: RegionAtt;
    region: SpineAtlasRegion;
  };

  const slotDefaultAtt = new Map(
    slots.map((s) => [s.name, s.attachment] as const),
  );
  const reachableAtts = collectReachableAttachmentNames(
    slots,
    skinAtts,
    skel.animations,
  );
  const links: PartLink[] = [];
  let prunedAtts = 0;

  for (const slot of slots) {
    const slotMap = skinAtts.get(slot.name);
    if (!slotMap?.size) {
      if (slot.attachment) {
        warnings.push(
          `slot ${slot.name}: no region attachment "${slot.attachment}"`,
        );
      }
      continue;
    }
    const attKeys = [...slotMap.keys()];
    for (const attKey of attKeys) {
      if (!reachableAtts.has(attKey)) {
        prunedAtts++;
        continue;
      }
      const resolved = slotMap.get(attKey)!;
      const region =
        regionByName.get(resolved.path) ??
        regionByName.get(attKey) ??
        regionByName.get(resolved.path.split("/").pop() ?? "") ??
        regionByName.get(attKey.split("/").pop() ?? "");
      if (!region) {
        warnings.push(
          `slot ${slot.name}: atlas region missing for "${resolved.path}"`,
        );
        continue;
      }
      links.push({
        slot: slot.name,
        bone: slot.bone,
        attKey,
        partName: "", // заполним ниже
        att: resolved,
        region,
      });
    }
  }
  if (prunedAtts > 0) {
    warnings.push(
      `pruned ${prunedAtts} unused skin attachments (not in setup/anim)`,
    );
  }

  // Имена: один attachment на слот → имя слота; иначе default=слот, alt=слот__att.
  {
    const bySlot = new Map<string, PartLink[]>();
    for (const l of links) {
      const arr = bySlot.get(l.slot) ?? [];
      arr.push(l);
      bySlot.set(l.slot, arr);
    }
    const used = new Set<string>();
    for (const [slotName, arr] of bySlot) {
      const safeSlot = safePartToken(slotName);
      const def = slotDefaultAtt.get(slotName);
      for (const l of arr) {
        l.partName =
          arr.length === 1
            ? safeSlot
            : l.attKey === def
              ? safeSlot
              : `${safeSlot}__${safePartToken(l.attKey)}`;
        if (used.has(l.partName)) {
          l.partName = `${safeSlot}__${safePartToken(l.attKey)}`;
        }
        used.add(l.partName);
      }
    }
  }

  if (!links.length) {
    throw new Error("spine: no region slot attachments to convert");
  }

  const usedRegions: SpineAtlasRegion[] = [];
  const seenRegion = new Set<string>();
  for (const l of links) {
    if (seenRegion.has(l.region.name)) continue;
    seenRegion.add(l.region.name);
    usedRegions.push(l.region);
  }
  const derotatePlan = buildDerotatePlan(usedRegions);
  if (usedRegions.some((r) => r.rotate)) {
    warnings.push(
      "atlas has rotated regions; bake derotatePlan into PNG before upload",
    );
  }
  const dstByName = new Map(
    derotatePlan.placements.map((p) => [p.name, p.dst]),
  );

  /**
   * Импорт кладёт world-позы (parent=null): иерархия через attachment-parent
   * ломала детей. Кости считаем в Spine Y-up, в ключи пишем Y-down world.
   * Несколько attachments на слот → несколько parts; switch → opacity.
   */
  const parts: Record<string, PuppetPartData> = {};
  for (let zi = 0; zi < links.length; zi++) {
    const l = links[zi]!;
    const dst =
      dstByName.get(l.region.name) ??
      (() => {
        const logical = regionLogicalSize(l.region);
        return { x: 0, y: 0, w: logical.w, h: logical.h };
      })();
    const slotInfo = slots.find((s) => s.name === l.slot);
    const part: (typeof parts)[string] = {
      frame: { x: dst.x, y: dst.y, w: dst.w, h: dst.h },
      // Region attachment в Spine центрирован на attachment origin.
      pivot: {
        x: dst.w / 2,
        y: dst.h / 2,
      },
      parent: null,
      z: zi,
    };
    if (slotInfo?.color) {
      part.tint = `#${slotInfo.color}`;
    }
    parts[l.partName] = part;
  }

  function poseAt(
    t: number,
    rot: Map<string, TimelineRotate[]>,
    trn: Map<string, TimelineXY[]>,
    scl: Map<string, TimelineScale[]>,
  ): Map<string, BoneSetup> {
    const pose = new Map<string, BoneSetup>();
    for (const b of bones) {
      const rKeys = rot.get(b.name);
      const tKeys = trn.get(b.name);
      const sKeys = scl.get(b.name);

      // Spine 4.x: rotate/translate — additive к setup; scale — absolute.
      let x = b.x;
      let y = b.y;
      let rotation = b.rotation;
      let scaleX = b.scaleX;
      let scaleY = b.scaleY;

      if (tKeys?.length) {
        x =
          b.x +
          sampleKeyed(
            tKeys,
            t,
            (a, b2, u) => lerpNum(a.x, b2.x, u),
            (k) => k.x,
            0,
          );
        y =
          b.y +
          sampleKeyed(
            tKeys,
            t,
            (a, b2, u) => lerpNum(a.y, b2.y, u),
            (k) => k.y,
            0,
          );
      }
      if (rKeys?.length) {
        rotation =
          b.rotation +
          sampleKeyed(
            rKeys,
            t,
            (a, b2, u) => lerpAngleRad(a.angle * DEG, b2.angle * DEG, u) / DEG,
            (k) => k.angle,
            0,
          );
      }
      if (sKeys?.length) {
        scaleX = sampleKeyed(
          sKeys,
          t,
          (a, b2, u) => lerpNum(a.x, b2.x, u),
          (k) => k.x,
          b.scaleX,
        );
        scaleY = sampleKeyed(
          sKeys,
          t,
          (a, b2, u) => lerpNum(a.y, b2.y, u),
          (k) => k.y,
          b.scaleY,
        );
      }

      pose.set(b.name, {
        name: b.name,
        parent: b.parent,
        x,
        y,
        rotation,
        scaleX,
        scaleY,
      });
    }
    return pose;
  }

  function partsAt(
    pose: Map<string, BoneSetup>,
    slotAlpha: Map<string, number>,
    /** Активный attachment на слоте; нет ключа → setup default. */
    activeAtt?: Map<string, string | null>,
    defaults?: Map<string, string | null>,
  ): Record<string, PuppetPartTransform> {
    const worlds = boneWorldsSpine(bones, pose);
    const defMap = defaults ?? slotDefaultAtt;
    const out: Record<string, PuppetPartTransform> = {};
    for (const l of links) {
      const boneW = worlds.get(l.bone) ?? affIdentity();
      const drawable = mulAff(boneW, attachmentLocalAff(l.att));
      const tr = trsToTransform(affToPuppetTRS(drawable));
      const setupName = defMap.get(l.slot) ?? null;
      const current =
        activeAtt && activeAtt.has(l.slot)
          ? activeAtt.get(l.slot)!
          : setupName;
      let opacity = current === l.attKey ? 1 : 0;
      const a = slotAlpha.get(l.slot);
      if (a != null) opacity *= a;
      tr.opacity = round3(opacity);
      out[l.partName] = tr;
    }
    return out;
  }

  const setupPose = poseAt(0, new Map(), new Map(), new Map());
  const setupLocals = partsAt(setupPose, new Map());

  const animations: Record<string, PuppetAnimationData> = {};
  const animsRaw = isObject(skel.animations) ? skel.animations : {};

  for (const [animName, animVal] of Object.entries(animsRaw)) {
    if (!isObject(animVal)) continue;
    const name = String(animName).trim();
    if (!name) continue;

    const boneTimelines = isObject(animVal.bones) ? animVal.bones : {};
    const slotTimelines = isObject(animVal.slots) ? animVal.slots : {};

    const rot = new Map<string, TimelineRotate[]>();
    const trn = new Map<string, TimelineXY[]>();
    const scl = new Map<string, TimelineScale[]>();
    const alpha = new Map<string, TimelineAlpha[]>();
    const attach = new Map<string, TimelineAttach[]>();

    for (const [bName, tl] of Object.entries(boneTimelines)) {
      if (!isObject(tl)) continue;
      if (tl.rotate) {
        rot.set(bName, parseRotateTimeline(tl.rotate));
      }
      if (tl.translate) {
        const keys = parseTranslateTimeline(tl.translate);
        // setup bone/att уже ×atlasScale; timeline translate — в тех же единицах.
        if (atlasScale !== 1) {
          for (const k of keys) {
            k.x *= atlasScale;
            k.y *= atlasScale;
          }
        }
        trn.set(bName, keys);
      }
      if (tl.scale) scl.set(bName, parseScaleTimeline(tl.scale));
      if (tl.shear) warnings.push(`anim ${name}: shear on ${bName} ignored`);
    }
    for (const [sName, tl] of Object.entries(slotTimelines)) {
      if (!isObject(tl)) continue;
      if (tl.rgba || tl.rgba2 || tl.alpha || tl.color) {
        alpha.set(
          sName,
          parseAlphaFromSlotColor(tl.rgba ?? tl.rgba2 ?? tl.color ?? tl.alpha),
        );
      }
      if (tl.attachment) {
        attach.set(sName, parseAttachmentTimeline(tl.attachment));
      }
    }

    /**
     * Setup.attachment=null, но в анимации есть color/attachment:
     * если в скине есть att с именем слота — считаем его default (как skin entry).
     * Не трогаем multi-att слоты вроде parti_0 (иначе FX «в космосе»).
     */
    const animSlotDefault = new Map(slotDefaultAtt);
    for (const sName of new Set([...alpha.keys(), ...attach.keys()])) {
      if (animSlotDefault.get(sName) != null) continue;
      const slotMap = skinAtts.get(sName);
      if (slotMap?.has(sName)) animSlotDefault.set(sName, sName);
    }

    const duration = animDuration(animVal);
    const keys: PuppetKeyframe[] = [];
    const sampleTimes = collectAnimTimes(animVal, duration);
    for (const t of sampleTimes) {
      const pose = poseAt(t, rot, trn, scl);
      const slotA = new Map<string, number>();
      for (const [sName, keysA] of alpha) {
        // Setup без attachment: до первого color-ключа не показываем (alpha=0).
        const alphaFallback =
          slotDefaultAtt.get(sName) != null ? 1 : 0;
        slotA.set(
          sName,
          sampleKeyed(
            keysA,
            t,
            (a, b2, u) => lerpNum(a.a, b2.a, u),
            (k) => k.a,
            alphaFallback,
          ),
        );
      }
      const activeAtt = new Map<string, string | null>();
      for (const [sName, keysAtt] of attach) {
        activeAtt.set(
          sName,
          sampleAttachmentName(
            keysAtt,
            t,
            animSlotDefault.get(sName) ?? null,
          ),
        );
      }
      keys.push({
        t,
        parts: partsAt(pose, slotA, activeAtt, animSlotDefault),
      });
    }

    // atan2 даёт скачки ±π между соседними ключами — разворачиваем по частям.
    for (const partName of Object.keys(parts)) {
      let prevR: number | null = null;
      for (const key of keys) {
        const tr = key.parts[partName];
        if (!tr || tr.rotation == null) {
          prevR = null;
          continue;
        }
        if (prevR != null) {
          tr.rotation = round3(unwrapAngleRad(prevR, tr.rotation));
        }
        prevR = tr.rotation;
      }
    }

    animations[name] = {
      duration,
      loop: true,
      keys,
    };
  }

  if (!Object.keys(animations).length) {
    animations.Idle = {
      duration: 1,
      loop: true,
      keys: [
        { t: 0, parts: setupLocals },
        { t: 1, parts: setupLocals },
      ],
    };
    warnings.push("no animations in skeleton; added Idle from setup pose");
  } else {
    // Setup-поза как Idle, если в скелете её нет — удобно смотреть в редакторе.
    if (!animations.Idle && !animations.idle) {
      animations.Idle = {
        duration: 1,
        loop: true,
        keys: [
          { t: 0, parts: setupLocals },
          { t: 1, parts: setupLocals },
        ],
      };
    }
  }

  // skeleton.x/y/w/h — уже setup AABB в world JSON; ×atlasScale только если
  // мы сами масштабировали кости, не трогая root magnitude.
  const setupView = spineSkeletonView(
    skel.skeleton,
    rootMagMatchesPage ? 1 : atlasScale,
  );
  const puppetDraft = parsePuppetData({
    meta: {
      image: "atlas.png",
      size: { w: derotatePlan.width, h: derotatePlan.height },
      scale: "1",
      ...(setupView ? { view: setupView } : {}),
    },
    parts,
    animations,
  });
  // У каждой анимации свой viewport (death ≠ Idle).
  const puppet = withComputedAnimationViews(puppetDraft);

  return {
    puppet,
    warnings,
    atlasImageName,
    atlasScale,
    derotatePlan,
  };
}

/**
 * Перезборка atlas PNG по derotatePlan (Node/canvas-agnostic через callback).
 * `drawRegion(src, dst, rotate90cw)` копирует пиксели; rotate90cw=true → unrotate в dst.
 */
export function applyDerotatePlanMeta(plan: SpineToPuppetResult["derotatePlan"]): {
  width: number;
  height: number;
  placements: DerotatedPlacement[];
} {
  return plan;
}
