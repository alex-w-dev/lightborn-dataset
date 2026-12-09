import puppetsJson from "../generated/puppets.json";
import type {
  PuppetAnimationData,
  PuppetAsset,
  PuppetData,
  PuppetKeyframe,
  PuppetPartData,
  PuppetPartPose,
  PuppetPartTransform,
  PuppetViewRect,
} from "../types";
import { normalizeHexColor } from "./sprite-dynamic-color";

/** Id кукольного ассета: `pup_proto_person`. */
export const PUPPET_ID_RE = /^pup_[a-z0-9_]+$/;

export const PUPPET_ANIMATION_SUGGESTIONS = [
  "Idle",
  "Walk",
  "Attack",
  "Death",
] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTags(raw: unknown, index: number): string[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw new Error(`puppets[${index}]: tags must be an array of strings`);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new Error(`puppets[${index}]: tags must be an array of strings`);
    }
    const tag = item.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function parseEntry(raw: unknown, index: number): PuppetAsset {
  if (!isObject(raw)) {
    throw new Error(`puppets[${index}]: must be an object`);
  }
  const id = String(raw.id ?? "").trim();
  const description =
    typeof raw.description === "string" ? raw.description.trim() : "";
  if (!id) throw new Error(`puppets[${index}]: id required`);
  if (!PUPPET_ID_RE.test(id)) {
    throw new Error(
      `puppets[${index}]: id must match ${PUPPET_ID_RE} (got "${id}")`,
    );
  }
  return { id, description, tags: parseTags(raw.tags, index) };
}

export function parsePuppetsFile(body: unknown): PuppetAsset[] {
  if (!Array.isArray(body)) {
    throw new Error("puppets: root must be an array");
  }
  const seen = new Set<string>();
  const rows = body.map((row, i) => parseEntry(row, i));
  for (const row of rows) {
    if (seen.has(row.id)) {
      throw new Error(`puppets: duplicate id "${row.id}"`);
    }
    seen.add(row.id);
  }
  return rows;
}

export function assertPuppetId(raw: string): string {
  const id = String(raw ?? "").trim();
  if (!PUPPET_ID_RE.test(id)) {
    throw new Error(`Invalid puppet id: ${raw}. Expected pattern pup_<name>`);
  }
  return id;
}

const CATALOG = parsePuppetsFile(puppetsJson);

export function listPuppets(): PuppetAsset[] {
  return CATALOG.slice();
}

export function getPuppetById(id: string): PuppetAsset | undefined {
  return CATALOG.find((p) => p.id === id);
}

function parsePart(name: string, raw: unknown): PuppetPartData {
  if (!isObject(raw) || !isObject(raw.frame) || !isObject(raw.pivot)) {
    throw new Error(`puppet.parts[${name}]: invalid part`);
  }
  const fx = Number(raw.frame.x);
  const fy = Number(raw.frame.y);
  const fw = Number(raw.frame.w);
  const fh = Number(raw.frame.h);
  const px = Number(raw.pivot.x);
  const py = Number(raw.pivot.y);
  if (![fx, fy, fw, fh, px, py].every((n) => Number.isFinite(n))) {
    throw new Error(`puppet.parts[${name}]: frame/pivot must be numbers`);
  }
  let parent: string | null = null;
  if (raw.parent != null && raw.parent !== "") {
    parent = String(raw.parent);
  }
  const out: PuppetPartData = {
    frame: { x: fx, y: fy, w: fw, h: fh },
    pivot: { x: px, y: py },
    parent,
    z: Number.isFinite(Number(raw.z)) ? Number(raw.z) : 0,
  };
  if (raw.tint != null && String(raw.tint).trim()) {
    const tint = normalizePartTint(String(raw.tint));
    if (tint) out.tint = tint;
  }
  return out;
}

/** Spine `RRGGBBAA` / `#rrggbb[aa]` → `#rrggbb` или `#rrggbbaa`. */
export function normalizePartTint(raw: string): string | null {
  const s = raw.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`;
  if (/^[0-9a-f]{8}$/.test(s)) return `#${s}`;
  return null;
}

function parseTransform(raw: unknown): PuppetPartTransform {
  if (!isObject(raw)) return {};
  const out: PuppetPartTransform = {};
  if (raw.x != null) out.x = Number(raw.x) || 0;
  if (raw.y != null) out.y = Number(raw.y) || 0;
  if (raw.rotation != null) out.rotation = Number(raw.rotation) || 0;
  if (raw.scaleX != null) {
    const v = Number(raw.scaleX);
    if (Number.isFinite(v)) out.scaleX = v;
  }
  if (raw.scaleY != null) {
    const v = Number(raw.scaleY);
    if (Number.isFinite(v)) out.scaleY = v;
  }
  if (raw.opacity != null) {
    const v = Number(raw.opacity);
    if (Number.isFinite(v)) out.opacity = Math.max(0, Math.min(1, v));
  }
  return out;
}

function parseKeyframe(raw: unknown, index: number): PuppetKeyframe {
  if (!isObject(raw)) {
    throw new Error(`puppet keyframe[${index}]: must be an object`);
  }
  const t = Number(raw.t);
  if (!Number.isFinite(t) || t < 0) {
    throw new Error(`puppet keyframe[${index}]: t must be >= 0`);
  }
  if (!isObject(raw.parts)) {
    throw new Error(`puppet keyframe[${index}]: parts must be an object`);
  }
  const parts: Record<string, PuppetPartTransform> = {};
  for (const [name, tr] of Object.entries(raw.parts)) {
    parts[name] = parseTransform(tr);
  }
  return { t, parts };
}

function parseAnimation(name: string, raw: unknown): PuppetAnimationData {
  if (!isObject(raw)) {
    throw new Error(`puppet.animations[${name}]: must be an object`);
  }
  const duration = Number(raw.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`puppet.animations[${name}]: duration must be > 0`);
  }
  if (!Array.isArray(raw.keys)) {
    throw new Error(`puppet.animations[${name}]: keys must be an array`);
  }
  const keys = raw.keys.map((k, i) => parseKeyframe(k, i));
  keys.sort((a, b) => a.t - b.t);
  const out: PuppetAnimationData = {
    duration,
    loop: raw.loop !== false,
    keys,
  };
  const view = parseViewRect(raw.view);
  if (view) out.view = view;
  return out;
}

export function parsePuppetData(body: unknown): PuppetData {
  if (!isObject(body)) {
    throw new Error("puppet: must be an object");
  }
  if (!isObject(body.meta)) {
    throw new Error("puppet.meta: must be an object");
  }
  if (!isObject(body.parts)) {
    throw new Error("puppet.parts: must be an object");
  }
  const sizeRaw = body.meta.size;
  if (!isObject(sizeRaw)) {
    throw new Error("puppet.meta.size: must be an object");
  }
  const w = Number(sizeRaw.w);
  const h = Number(sizeRaw.h);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error("puppet.meta.size: w/h must be positive numbers");
  }

  const parts: Record<string, PuppetPartData> = {};
  for (const [name, raw] of Object.entries(body.parts)) {
    const key = String(name ?? "").trim();
    if (!key) throw new Error("puppet.parts: empty name");
    parts[key] = parsePart(key, raw);
  }

  for (const [name, part] of Object.entries(parts)) {
    if (part.parent != null && !parts[part.parent]) {
      throw new Error(
        `puppet.parts[${name}]: unknown parent "${part.parent}"`,
      );
    }
  }

  const animations: Record<string, PuppetAnimationData> = {};
  if (body.animations != null) {
    if (!isObject(body.animations)) {
      throw new Error("puppet.animations: must be an object");
    }
    for (const [name, raw] of Object.entries(body.animations)) {
      const key = String(name ?? "").trim();
      if (!key) throw new Error("puppet.animations: empty name");
      if (animations[key]) {
        throw new Error(`puppet.animations: duplicate name "${key}"`);
      }
      animations[key] = parseAnimation(key, raw);
    }
  }

  const data: PuppetData = {
    meta: {
      image: String(body.meta.image ?? "atlas.png"),
      size: { w, h },
      scale: String(body.meta.scale ?? "1"),
    },
    parts,
    animations,
  };
  const view = parseViewRect(body.meta.view);
  if (view) data.meta.view = view;
  if (body.dynamicColor != null && body.dynamicColor !== "") {
    const hex = normalizeHexColor(body.dynamicColor);
    if (!hex) throw new Error("puppet.dynamicColor: must be #RRGGBB");
    data.dynamicColor = hex;
  }
  return data;
}

function parseViewRect(raw: unknown): PuppetViewRect | null {
  if (!isObject(raw)) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const w = Number(raw.w);
  const h = Number(raw.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n)) || w <= 0 || h <= 0) {
    return null;
  }
  return { x, y, w, h };
}

/** AABB поз в world-space (углы кадров с учётом pivot/rotate/scale). */
export function boundsOfPuppetPoses(
  poses: readonly PuppetPartPose[],
): PuppetViewRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poses) {
    if (p.opacity <= 0.001) continue;
    const cos = Math.cos(p.rotation);
    const sin = Math.sin(p.rotation);
    const sx = p.scaleX;
    const sy = p.scaleY;
    const corners = [
      { x: -p.pivot.x * sx, y: -p.pivot.y * sy },
      { x: (p.frame.w - p.pivot.x) * sx, y: -p.pivot.y * sy },
      { x: -p.pivot.x * sx, y: (p.frame.h - p.pivot.y) * sy },
      {
        x: (p.frame.w - p.pivot.x) * sx,
        y: (p.frame.h - p.pivot.y) * sy,
      },
    ];
    for (const c of corners) {
      const wx = p.x + cos * c.x - sin * c.y;
      const wy = p.y + sin * c.x + cos * c.y;
      minX = Math.min(minX, wx);
      minY = Math.min(minY, wy);
      maxX = Math.max(maxX, wx);
      maxY = Math.max(maxY, wy);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY),
  };
}

/** Union AABB по всем ключам одной анимации. */
export function computeAnimationView(
  data: PuppetData,
  animName: string,
): PuppetViewRect | null {
  const anim = data.animations[animName];
  if (!anim) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const times = anim.keys.length ? anim.keys.map((k) => k.t) : [0];
  for (const t of times) {
    const box = boundsOfPuppetPoses(samplePuppetPose(data, animName, t));
    if (!box) continue;
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.w);
    maxY = Math.max(maxY, box.y + box.h);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY),
  };
}

/** Проставляет `animations[*].view` (и `meta.view` = Idle/первая). */
export function withComputedAnimationViews(data: PuppetData): PuppetData {
  const animations: Record<string, PuppetAnimationData> = {};
  for (const name of Object.keys(data.animations)) {
    const anim = data.animations[name]!;
    const view = computeAnimationView(data, name) ?? anim.view;
    animations[name] = view ? { ...anim, view } : { ...anim };
  }
  const fallbackName = animations.Idle
    ? "Idle"
    : Object.keys(animations)[0];
  const metaView =
    (fallbackName ? animations[fallbackName]?.view : null) ?? data.meta.view;
  return {
    ...data,
    meta: metaView ? { ...data.meta, view: metaView } : { ...data.meta },
    animations,
  };
}

/**
 * Viewport превью для анимации: `anim.view` → compute → `meta.view`.
 */
export function resolvePuppetView(
  data: PuppetData,
  animName?: string,
): PuppetViewRect | null {
  const name =
    animName && data.animations[animName]
      ? animName
      : data.animations.Idle
        ? "Idle"
        : Object.keys(data.animations)[0];
  if (name) {
    const anim = data.animations[name];
    if (anim?.view) return anim.view;
    const computed = computeAnimationView(data, name);
    if (computed) return computed;
  }
  return data.meta.view ?? null;
}

export function buildPuppetJson(params: {
  parts: Record<string, PuppetPartData>;
  animations: Record<string, PuppetAnimationData>;
  atlasFileName: string;
  atlasWidth: number;
  atlasHeight: number;
  dynamicColor?: string | null;
  view?: PuppetViewRect | null;
}): PuppetData {
  const {
    parts,
    animations,
    atlasFileName,
    atlasWidth,
    atlasHeight,
    dynamicColor,
    view,
  } = params;

  const data: PuppetData = {
    meta: {
      image: atlasFileName,
      size: { w: atlasWidth, h: atlasHeight },
      scale: "1",
    },
    parts: { ...parts },
    animations: { ...animations },
  };
  if (view) data.meta.view = view;
  if (dynamicColor != null && dynamicColor !== "") {
    const hex = normalizeHexColor(dynamicColor);
    if (!hex) throw new Error("puppet.dynamicColor: must be #RRGGBB");
    data.dynamicColor = hex;
  }
  return parsePuppetData(data);
}

export function animationNamesFromPuppet(data: PuppetData): string[] {
  return Object.keys(data.animations ?? {}).sort((a, b) =>
    a.localeCompare(b, "en"),
  );
}

type FullLocal = {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
};

type WorldXform = FullLocal;

function fullTransform(tr: PuppetPartTransform | undefined): FullLocal {
  return {
    x: tr?.x ?? 0,
    y: tr?.y ?? 0,
    rotation: tr?.rotation ?? 0,
    scaleX: tr?.scaleX ?? 1,
    scaleY: tr?.scaleY ?? 1,
    opacity: tr?.opacity ?? 1,
  };
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

/** Кратчайшая дуга (радианы) — без полного оборота при переходе через ±π. */
function lerpAngle(a: number, b: number, u: number): number {
  let d = b - a;
  d = ((d + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a + d * u;
}

/** Локальный трансформ части в момент `timeSec` для клипа. */
export function samplePartLocal(
  anim: PuppetAnimationData | undefined,
  partName: string,
  timeSec: number,
): FullLocal {
  if (!anim || anim.keys.length === 0) {
    return { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1 };
  }
  let t = timeSec;
  if (anim.loop && anim.duration > 0) {
    t = ((t % anim.duration) + anim.duration) % anim.duration;
  } else {
    t = Math.max(0, Math.min(anim.duration, t));
  }

  const keys = anim.keys;
  let prev = keys[0]!;
  let next = keys[keys.length - 1]!;
  if (t <= prev.t) return fullTransform(prev.parts[partName]);
  if (t >= next.t) return fullTransform(next.parts[partName]);

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (t >= a.t && t <= b.t) {
      prev = a;
      next = b;
      break;
    }
  }
  const span = next.t - prev.t;
  const u = span > 0 ? (t - prev.t) / span : 0;
  const pa = fullTransform(prev.parts[partName]);
  const pb = fullTransform(next.parts[partName]);
  return {
    x: lerp(pa.x, pb.x, u),
    y: lerp(pa.y, pb.y, u),
    rotation: lerpAngle(pa.rotation, pb.rotation, u),
    scaleX: lerp(pa.scaleX, pb.scaleX, u),
    scaleY: lerp(pa.scaleY, pb.scaleY, u),
    opacity: lerp(pa.opacity, pb.opacity, u),
  };
}

/**
 * Абсолютные позы кусков: pivot ребёнка в мире = pivot родителя + локальный offset
 * (с учётом scale родителя); rotation/scale/opacity накапливаются по иерархии.
 */
export function samplePuppetPose(
  data: PuppetData,
  animName: string,
  timeSec: number,
): PuppetPartPose[] {
  const anim = data.animations[animName];
  const locals = new Map<string, FullLocal>();
  for (const name of Object.keys(data.parts)) {
    locals.set(name, samplePartLocal(anim, name, timeSec));
  }

  const cache = new Map<string, WorldXform>();
  const visiting = new Set<string>();

  function worldPivot(name: string): WorldXform {
    const hit = cache.get(name);
    if (hit) return hit;
    if (visiting.has(name)) {
      throw new Error(`puppet: cycle in hierarchy at "${name}"`);
    }
    visiting.add(name);
    const part = data.parts[name];
    if (!part) {
      throw new Error(`puppet: unknown part "${name}"`);
    }
    const local =
      locals.get(name) ??
      ({ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1 } satisfies FullLocal);
    let out: WorldXform;
    if (part.parent == null) {
      out = { ...local };
    } else {
      const parent = worldPivot(part.parent);
      const cos = Math.cos(parent.rotation);
      const sin = Math.sin(parent.rotation);
      const lx = local.x * parent.scaleX;
      const ly = local.y * parent.scaleY;
      out = {
        x: parent.x + cos * lx - sin * ly,
        y: parent.y + sin * lx + cos * ly,
        rotation: parent.rotation + local.rotation,
        scaleX: parent.scaleX * local.scaleX,
        scaleY: parent.scaleY * local.scaleY,
        opacity: parent.opacity * local.opacity,
      };
    }
    visiting.delete(name);
    cache.set(name, out);
    return out;
  }

  const poses: PuppetPartPose[] = [];
  for (const [name, part] of Object.entries(data.parts)) {
    const w = worldPivot(name);
    poses.push({
      name,
      x: w.x,
      y: w.y,
      rotation: w.rotation,
      scaleX: w.scaleX,
      scaleY: w.scaleY,
      opacity: w.opacity,
      z: part.z,
      frame: { ...part.frame },
      pivot: { ...part.pivot },
    });
  }
  poses.sort((a, b) => a.z - b.z || a.name.localeCompare(b.name, "en"));
  return poses;
}
