import type {
  PuppetAnimationData,
  PuppetData,
  PuppetKeyframe,
  PuppetPartData,
  PuppetPartTransform,
} from "../types";
import { parsePuppetData, withComputedAnimationViews } from "./puppets";
import {
  buildDerotatePlan,
  type DerotatedPlacement,
  type SpineAtlasRegion,
} from "./spine-to-puppet";

const DEG = Math.PI / 180;
/** Доп. сэмплы между DB-ключами (кадров/сек). */
const RESAMPLE_FPS = 6;

export type DragonBonesToPuppetResult = {
  puppet: PuppetData;
  warnings: string[];
  atlasImageName: string;
  armatureName: string;
  derotatePlan: {
    width: number;
    height: number;
    placements: DerotatedPlacement[];
  };
};

type Aff2 = {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
};

type BoneSetup = {
  name: string;
  parent: string | null;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  inheritScale: boolean;
  inheritRotation: boolean;
};

type SlotInfo = {
  name: string;
  parent: string;
  displayIndex: number;
  /** Setup alpha 0..1 from color.aM. */
  alpha: number;
};

type DisplayInfo = {
  name: string;
  path: string;
  type: string;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  pivotX: number;
  pivotY: number;
};

type PartLink = {
  partName: string;
  slot: string;
  bone: string;
  displayIndex: number;
  display: DisplayInfo;
  region: SpineAtlasRegion;
};

type Timed<T> = { t: number; v: T };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function affIdentity(): Aff2 {
  return { a: 1, b: 0, c: 0, d: 1, x: 0, y: 0 };
}

/** Local TRS → Aff2 (DB/canvas Y-down; rotation CCW in matrix form matching DB). */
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

function applyAff(m: Aff2, x: number, y: number): { x: number; y: number } {
  return {
    x: m.a * x + m.b * y + m.x,
    y: m.c * x + m.d * y + m.y,
  };
}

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

function trsToTransform(w: {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}): PuppetPartTransform {
  let rot = w.rotation;
  let sx = w.scaleX;
  let sy = w.scaleY;
  if (sy < 0) {
    sy = -sy;
    sx = -sx;
    rot += Math.PI;
  }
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

function unwrapAngleRad(prev: number, next: number): number {
  let d = next - prev;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return prev + d;
}

function lerpNum(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function parseTransform(raw: unknown): {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
} {
  if (!isObject(raw)) {
    return { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };
  }
  // JSON: skX/skY в градусах; rotation ≈ skY (skew = skX - skY, игнорим).
  const skY = num(raw.skY, 0);
  return {
    x: num(raw.x, 0),
    y: num(raw.y, 0),
    rotation: skY * DEG,
    scaleX: num(raw.scX, 1),
    scaleY: num(raw.scY, 1),
  };
}

function parseColorAlpha(raw: unknown): number {
  if (!isObject(raw)) return 1;
  const aM = num(raw.aM, 100);
  return Math.max(0, Math.min(1, aM / 100));
}

/** DragonBones `*_tex.json` → регионы в форме SpineAtlasRegion для buildDerotatePlan. */
export function parseDragonBonesTextureJson(
  raw: unknown,
): { regions: SpineAtlasRegion[]; imagePath: string; width: number; height: number } {
  if (!isObject(raw)) throw new Error("dragonbones tex: must be object");
  const imagePath = String(raw.imagePath ?? "atlas.png");
  const width = Math.max(1, Math.floor(num(raw.width, 1)));
  const height = Math.max(1, Math.floor(num(raw.height, 1)));
  const subs = Array.isArray(raw.SubTexture) ? raw.SubTexture : [];
  const regions: SpineAtlasRegion[] = [];
  for (const s of subs) {
    if (!isObject(s)) continue;
    const name = String(s.name ?? "").trim();
    if (!name) continue;
    const w = Math.max(1, Math.floor(num(s.width, 0)));
    const h = Math.max(1, Math.floor(num(s.height, 0)));
    const rotated = Boolean(s.rotated);
    regions.push({
      name,
      x: Math.floor(num(s.x, 0)),
      y: Math.floor(num(s.y, 0)),
      w,
      h,
      rotate: rotated,
      page: imagePath,
      pageW: width,
      pageH: height,
      scale: 1,
    });
  }
  return { regions, imagePath, width, height };
}

function isDragonBonesSkeleton(raw: unknown): boolean {
  if (!isObject(raw)) return false;
  return Array.isArray(raw.armature);
}

function listArmatures(raw: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(raw.armature)) return [];
  return raw.armature.filter(isObject) as Record<string, unknown>[];
}

export function listDragonBonesArmatureNames(skeletonJson: unknown): string[] {
  if (!isDragonBonesSkeleton(skeletonJson)) return [];
  return listArmatures(skeletonJson as Record<string, unknown>)
    .map((a) => String(a.name ?? "").trim())
    .filter(Boolean);
}

function pickArmature(
  skeletonJson: Record<string, unknown>,
  armatureName?: string,
): Record<string, unknown> {
  const list = listArmatures(skeletonJson);
  if (!list.length) throw new Error("dragonbones: no armature");
  if (armatureName) {
    const hit = list.find((a) => String(a.name ?? "") === armatureName);
    if (hit) return hit;
  }
  // Предпочитаем armature с анимациями и image-слотами.
  const scored = [...list].sort((a, b) => {
    const aa = Array.isArray(a.animation) ? a.animation.length : 0;
    const ba = Array.isArray(b.animation) ? b.animation.length : 0;
    if (ba !== aa) return ba - aa;
    const as_ = Array.isArray(a.slot) ? a.slot.length : 0;
    const bs = Array.isArray(b.slot) ? b.slot.length : 0;
    return bs - as_;
  });
  return scored[0]!;
}

function parseBones(arm: Record<string, unknown>): BoneSetup[] {
  const raw = Array.isArray(arm.bone) ? arm.bone : [];
  const out: BoneSetup[] = [];
  for (const b of raw) {
    if (!isObject(b)) continue;
    const name = String(b.name ?? "").trim();
    if (!name) continue;
    const tr = parseTransform(b.transform);
    out.push({
      name,
      parent: b.parent != null ? String(b.parent) : null,
      x: tr.x,
      y: tr.y,
      rotation: tr.rotation,
      scaleX: tr.scaleX,
      scaleY: tr.scaleY,
      inheritScale: b.inheritScale !== false,
      inheritRotation: b.inheritRotation !== false,
    });
  }
  return out;
}

function parseSlots(arm: Record<string, unknown>): SlotInfo[] {
  const raw = Array.isArray(arm.slot) ? arm.slot : [];
  const out: SlotInfo[] = [];
  for (const s of raw) {
    if (!isObject(s)) continue;
    const name = String(s.name ?? "").trim();
    const parent = String(s.parent ?? "").trim();
    if (!name || !parent) continue;
    out.push({
      name,
      parent,
      displayIndex: Math.floor(num(s.displayIndex, 0)),
      alpha: parseColorAlpha(s.color),
    });
  }
  return out;
}

function parseDisplays(raw: unknown): DisplayInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: DisplayInfo[] = [];
  for (const d of raw) {
    if (!isObject(d)) continue;
    const name = String(d.name ?? "").trim();
    if (!name) continue;
    const tr = parseTransform(d.transform);
    const pivot = isObject(d.pivot) ? d.pivot : null;
    out.push({
      name,
      path: d.path != null ? String(d.path) : name,
      type: String(d.type ?? "image"),
      x: tr.x,
      y: tr.y,
      rotation: tr.rotation,
      scaleX: tr.scaleX,
      scaleY: tr.scaleY,
      pivotX: pivot ? num(pivot.x, 0.5) : 0.5,
      pivotY: pivot ? num(pivot.y, 0.5) : 0.5,
    });
  }
  return out;
}

function parseSkinDisplays(
  arm: Record<string, unknown>,
  skinName: string | undefined,
  warnings: string[],
): Map<string, DisplayInfo[]> {
  const skins = Array.isArray(arm.skin) ? arm.skin : [];
  let chosen: Record<string, unknown> | null = null;
  if (skinName != null && skinName !== "") {
    chosen =
      (skins.find(
        (s) => isObject(s) && String(s.name ?? "") === skinName,
      ) as Record<string, unknown> | undefined) ?? null;
  }
  if (!chosen) {
    chosen =
      (skins.find((s) => isObject(s) && String(s.name ?? "") === "") as
        | Record<string, unknown>
        | undefined) ?? null;
  }
  if (!chosen && skins.length) {
    chosen = isObject(skins[0]) ? (skins[0] as Record<string, unknown>) : null;
  }
  if (!chosen) {
    warnings.push("dragonbones: no skin");
    return new Map();
  }
  const out = new Map<string, DisplayInfo[]>();
  const slots = Array.isArray(chosen.slot) ? chosen.slot : [];
  for (const s of slots) {
    if (!isObject(s)) continue;
    const name = String(s.name ?? "").trim();
    if (!name) continue;
    out.set(name, parseDisplays(s.display));
  }
  return out;
}

function boneWorlds(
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
    const local = pose.get(name) ?? bones.find((b) => b.name === name);
    if (!local) {
      visiting.delete(name);
      const id = affIdentity();
      cache.set(name, id);
      return id;
    }
    const localAff = affFromTRS(
      local.x,
      local.y,
      local.rotation,
      local.scaleX,
      local.scaleY,
    );
    let out: Aff2;
    if (!local.parent) {
      out = localAff;
    } else {
      const parent = world(local.parent);
      const parentTr = affToTRS(parent);
      if (local.inheritScale && local.inheritRotation) {
        out = mulAff(parent, localAff);
      } else {
        const p = applyAff(parent, local.x, local.y);
        const rot = local.inheritRotation
          ? parentTr.rotation + local.rotation
          : local.rotation;
        const sx = local.inheritScale
          ? parentTr.scaleX * local.scaleX
          : local.scaleX;
        const sy = local.inheritScale
          ? parentTr.scaleY * local.scaleY
          : local.scaleY;
        out = affFromTRS(p.x, p.y, rot, sx, sy);
      }
    }
    visiting.delete(name);
    cache.set(name, out);
    return out;
  }

  for (const b of bones) world(b.name);
  return cache;
}

type BoneAnim = {
  translate: Timed<{ x: number; y: number }>[];
  rotate: Timed<{ rotate: number; clockwise: number }>[];
  scale: Timed<{ x: number; y: number }>[];
};

type SlotAnim = {
  display: Timed<number>[];
  alpha: Timed<number>[];
};

function framesToTimed<T>(
  frames: unknown,
  fps: number,
  read: (f: Record<string, unknown>) => T,
): Timed<T>[] {
  if (!Array.isArray(frames) || !frames.length) return [];
  const out: Timed<T>[] = [];
  let frame = 0;
  for (const raw of frames) {
    if (!isObject(raw)) continue;
    out.push({ t: frame / fps, v: read(raw) });
    frame += Math.max(0, Math.floor(num(raw.duration, 1)));
  }
  return out;
}

function sampleTimed<T>(
  keys: Timed<T>[],
  t: number,
  lerp: (a: T, b: T, u: number) => T,
  fallback: T,
): T {
  if (!keys.length) return fallback;
  if (t <= keys[0]!.t) return keys[0]!.v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (t > b.t) continue;
    const span = b.t - a.t;
    const u = span > 1e-8 ? (t - a.t) / span : 0;
    return lerp(a.v, b.v, Math.max(0, Math.min(1, u)));
  }
  return keys[keys.length - 1]!.v;
}

function sampleStep<T>(keys: Timed<T>[], t: number, fallback: T): T {
  if (!keys.length) return fallback;
  let v = keys[0]!.v;
  for (const k of keys) {
    if (t + 1e-8 < k.t) break;
    v = k.v;
  }
  return v;
}

function parseBoneAnims(
  anim: Record<string, unknown>,
  fps: number,
): Map<string, BoneAnim> {
  const out = new Map<string, BoneAnim>();
  const list = Array.isArray(anim.bone) ? anim.bone : [];
  for (const b of list) {
    if (!isObject(b)) continue;
    const name = String(b.name ?? "").trim();
    if (!name) continue;
    let rotAcc = 0;
    const rotate = framesToTimed(b.rotateFrame, fps, (f) => {
      const clockwise = Math.floor(num(f.clockwise, 0));
      const rotateDeg = num(f.rotate, 0);
      // clockwise: дополнительные полные обороты к следующему ключу —
      // учитываем как смещение текущего абсолютного угла.
      const rad = rotateDeg * DEG + rotAcc;
      rotAcc += clockwise * Math.PI * 2;
      return { rotate: rad, clockwise };
    });
    out.set(name, {
      translate: framesToTimed(b.translateFrame, fps, (f) => ({
        x: num(f.x, 0),
        y: num(f.y, 0),
      })),
      rotate,
      scale: framesToTimed(b.scaleFrame, fps, (f) => ({
        x: num(f.x, 1),
        y: num(f.y, 1),
      })),
    });
  }
  return out;
}

function parseSlotAnims(
  anim: Record<string, unknown>,
  fps: number,
): Map<string, SlotAnim> {
  const out = new Map<string, SlotAnim>();
  const list = Array.isArray(anim.slot) ? anim.slot : [];
  for (const s of list) {
    if (!isObject(s)) continue;
    const name = String(s.name ?? "").trim();
    if (!name) continue;
    out.set(name, {
      display: framesToTimed(s.displayFrame, fps, (f) =>
        Math.floor(num(f.value, 0)),
      ),
      alpha: framesToTimed(s.colorFrame, fps, (f) => parseColorAlpha(f.color)),
    });
  }
  return out;
}

function collectTimes(
  boneAnims: Map<string, BoneAnim>,
  slotAnims: Map<string, SlotAnim>,
  durationSec: number,
): number[] {
  const times = new Set<number>([0, durationSec]);
  const addKeys = (keys: Timed<unknown>[]) => {
    for (const k of keys) times.add(k.t);
  };
  for (const a of boneAnims.values()) {
    addKeys(a.translate);
    addKeys(a.rotate);
    addKeys(a.scale);
  }
  for (const a of slotAnims.values()) {
    addKeys(a.display);
    addKeys(a.alpha);
  }
  const sorted = [...times].filter((t) => t >= 0 && t <= durationSec + 1e-8).sort(
    (a, b) => a - b,
  );
  // Resample between sparse keys.
  const out: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    out.push(a);
    const b = sorted[i + 1];
    if (b == null) continue;
    const span = b - a;
    if (span <= 1 / RESAMPLE_FPS) continue;
    const steps = Math.min(8, Math.floor(span * RESAMPLE_FPS));
    for (let s = 1; s < steps; s++) {
      out.push(a + (span * s) / steps);
    }
  }
  return [...new Set(out.map((t) => round3(t)))].sort((a, b) => a - b);
}

function sanitizePartName(slot: string, displayName: string, index: number): string {
  const base = `${slot}__${displayName}`.replace(/[^\w.-]+/g, "_");
  const cut = base.slice(0, 80);
  return `${cut}_${index}`;
}

/**
 * Конвертация DragonBones skeleton JSON + texture JSON → PuppetData (region cutout).
 * Кости только на этапе bake → world-позы parts с parent=null.
 */
export function dragonbonesExportToPuppet(params: {
  skeletonJson: unknown;
  textureJson: unknown;
  /** Имя armature; иначе берём с наибольшим числом анимаций. */
  armatureName?: string;
  /** Имя skin; пустая строка / default — первая/безымянная. */
  skinName?: string;
}): DragonBonesToPuppetResult {
  const warnings: string[] = [];
  if (!isDragonBonesSkeleton(params.skeletonJson)) {
    throw new Error("dragonbones: skeleton must contain armature[]");
  }
  const root = params.skeletonJson as Record<string, unknown>;
  const fps = Math.max(1, num(root.frameRate, 24));
  const arm = pickArmature(root, params.armatureName);
  const armatureName = String(arm.name ?? "armature");
  const armFps = Math.max(1, num(arm.frameRate, fps));

  const { regions, imagePath, width, height } = parseDragonBonesTextureJson(
    params.textureJson,
  );
  if (!regions.length) throw new Error("dragonbones: texture has no SubTexture");
  const regionByName = new Map(regions.map((r) => [r.name, r]));

  const bones = parseBones(arm);
  if (!bones.length) throw new Error("dragonbones: no bones");
  const slots = parseSlots(arm);
  const skinDisplays = parseSkinDisplays(arm, params.skinName, warnings);

  if (Array.isArray(arm.ik) && arm.ik.length) {
    warnings.push(`ik constraints (${arm.ik.length}) ignored in bake`);
  }

  const links: PartLink[] = [];
  const usedRegions: SpineAtlasRegion[] = [];
  const usedRegionNames = new Set<string>();

  for (let zi = 0; zi < slots.length; zi++) {
    const slot = slots[zi]!;
    const displays = skinDisplays.get(slot.name) ?? [];
    for (let di = 0; di < displays.length; di++) {
      const display = displays[di]!;
      if (display.type === "armature" || display.type === "boundingBox") {
        warnings.push(
          `skip display ${slot.name}/${display.name} type=${display.type}`,
        );
        continue;
      }
      if (display.type === "mesh") {
        warnings.push(
          `mesh ${slot.name}/${display.name}: imported as flat region (no deform)`,
        );
      }
      const region =
        regionByName.get(display.path) ?? regionByName.get(display.name);
      if (!region) {
        warnings.push(
          `missing texture for ${slot.name}/${display.name} (path=${display.path})`,
        );
        continue;
      }
      if (!usedRegionNames.has(region.name)) {
        usedRegionNames.add(region.name);
        usedRegions.push(region);
      }
      links.push({
        partName: sanitizePartName(slot.name, display.name, di),
        slot: slot.name,
        bone: slot.parent,
        displayIndex: di,
        display,
        region,
      });
    }
  }

  if (!links.length) {
    throw new Error("dragonbones: no drawable image/mesh displays");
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

  const parts: Record<string, PuppetPartData> = {};
  for (let zi = 0; zi < links.length; zi++) {
    const l = links[zi]!;
    const dst = dstByName.get(l.region.name) ?? {
      x: 0,
      y: 0,
      w: l.region.w,
      h: l.region.h,
    };
    parts[l.partName] = {
      frame: { x: dst.x, y: dst.y, w: dst.w, h: dst.h },
      pivot: {
        x: l.display.pivotX * dst.w,
        y: l.display.pivotY * dst.h,
      },
      parent: null,
      z: zi,
    };
  }

  const setupPose = new Map(bones.map((b) => [b.name, { ...b }]));

  function poseAt(
    t: number,
    boneAnims: Map<string, BoneAnim>,
  ): Map<string, BoneSetup> {
    const pose = new Map<string, BoneSetup>();
    for (const b of bones) {
      const anim = boneAnims.get(b.name);
      let x = b.x;
      let y = b.y;
      let rotation = b.rotation;
      let scaleX = b.scaleX;
      let scaleY = b.scaleY;
      if (anim?.translate.length) {
        const tr = sampleTimed(
          anim.translate,
          t,
          (a, b2, u) => ({
            x: lerpNum(a.x, b2.x, u),
            y: lerpNum(a.y, b2.y, u),
          }),
          { x: 0, y: 0 },
        );
        x = b.x + tr.x;
        y = b.y + tr.y;
      }
      if (anim?.rotate.length) {
        // rotateFrame — относительный угол к setup (градусы→рад в parse).
        const r = sampleTimed(
          anim.rotate,
          t,
          (a, b2, u) => ({
            rotate: lerpNum(a.rotate, b2.rotate, u),
            clockwise: 0,
          }),
          { rotate: 0, clockwise: 0 },
        );
        rotation = b.rotation + r.rotate;
      }
      if (anim?.scale.length) {
        const s = sampleTimed(
          anim.scale,
          t,
          (a, b2, u) => ({
            x: lerpNum(a.x, b2.x, u),
            y: lerpNum(a.y, b2.y, u),
          }),
          { x: 1, y: 1 },
        );
        // scaleFrame — множитель к setup (1 = без изменения).
        scaleX = b.scaleX * s.x;
        scaleY = b.scaleY * s.y;
      }
      pose.set(b.name, {
        ...b,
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
    activeDisplay: Map<string, number>,
    slotAlpha: Map<string, number>,
  ): Record<string, PuppetPartTransform> {
    const worlds = boneWorlds(bones, pose);
    const out: Record<string, PuppetPartTransform> = {};
    for (const l of links) {
      const boneW = worlds.get(l.bone) ?? affIdentity();
      const d = l.display;
      const local = affFromTRS(d.x, d.y, d.rotation, d.scaleX, d.scaleY);
      const world = mulAff(boneW, local);
      const tr = trsToTransform(affToTRS(world));
      const active = activeDisplay.has(l.slot)
        ? activeDisplay.get(l.slot)!
        : (slots.find((s) => s.name === l.slot)?.displayIndex ?? 0);
      let opacity = active === l.displayIndex ? 1 : 0;
      const a =
        slotAlpha.get(l.slot) ??
        slots.find((s) => s.name === l.slot)?.alpha ??
        1;
      opacity *= a;
      tr.opacity = round3(opacity);
      out[l.partName] = tr;
    }
    return out;
  }

  const setupLocals = partsAt(setupPose, new Map(), new Map());

  const animations: Record<string, PuppetAnimationData> = {};
  const animList = Array.isArray(arm.animation) ? arm.animation : [];
  for (const rawAnim of animList) {
    if (!isObject(rawAnim)) continue;
    const name = String(rawAnim.name ?? "").trim();
    if (!name) continue;
    const durationFrames = Math.max(1, Math.floor(num(rawAnim.duration, 1)));
    const durationSec = durationFrames / armFps;
    const playTimes = Math.floor(num(rawAnim.playTimes, 0));
    const loop = playTimes === 0;
    const boneAnims = parseBoneAnims(rawAnim, armFps);
    const slotAnims = parseSlotAnims(rawAnim, armFps);
    if (Array.isArray(rawAnim.ffd) && rawAnim.ffd.length) {
      warnings.push(`anim ${name}: ffd/mesh deform ignored`);
    }

    const sampleTimes = collectTimes(boneAnims, slotAnims, durationSec);
    const keys: PuppetKeyframe[] = [];
    for (const t of sampleTimes) {
      const pose = poseAt(t, boneAnims);
      const activeDisplay = new Map<string, number>();
      const slotAlpha = new Map<string, number>();
      for (const slot of slots) {
        const sa = slotAnims.get(slot.name);
        if (sa?.display.length) {
          activeDisplay.set(
            slot.name,
            sampleStep(sa.display, t, slot.displayIndex),
          );
        }
        if (sa?.alpha.length) {
          slotAlpha.set(
            slot.name,
            sampleTimed(
              sa.alpha,
              t,
              (a, b, u) => lerpNum(a, b, u),
              slot.alpha,
            ),
          );
        }
      }
      keys.push({
        t: round3(t),
        parts: partsAt(pose, activeDisplay, slotAlpha),
      });
    }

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

    animations[name] = { duration: round3(durationSec), loop, keys };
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
    warnings.push("no animations; added Idle from setup pose");
  } else if (!animations.Idle && !animations.idle) {
    animations.Idle = {
      duration: 1,
      loop: true,
      keys: [
        { t: 0, parts: setupLocals },
        { t: 1, parts: setupLocals },
      ],
    };
  }

  const puppetDraft = parsePuppetData({
    meta: {
      image: "atlas.png",
      size: {
        w: derotatePlan.width || width,
        h: derotatePlan.height || height,
      },
      scale: "1",
    },
    parts,
    animations,
  });
  const puppet = withComputedAnimationViews(puppetDraft);

  return {
    puppet,
    warnings: [...new Set(warnings)],
    atlasImageName: imagePath,
    armatureName,
    derotatePlan,
  };
}
