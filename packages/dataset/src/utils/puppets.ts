import puppetsJson from "../generated/puppets.json";
import type {
  PuppetAnimationData,
  PuppetAsset,
  PuppetData,
  PuppetKeyframe,
  PuppetPartData,
  PuppetPartPose,
  PuppetPartTransform,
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
  return { id, description };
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
  return {
    frame: { x: fx, y: fy, w: fw, h: fh },
    pivot: { x: px, y: py },
    parent,
    z: Number.isFinite(Number(raw.z)) ? Number(raw.z) : 0,
  };
}

function parseTransform(raw: unknown): PuppetPartTransform {
  if (!isObject(raw)) return {};
  const out: PuppetPartTransform = {};
  if (raw.x != null) out.x = Number(raw.x) || 0;
  if (raw.y != null) out.y = Number(raw.y) || 0;
  if (raw.rotation != null) out.rotation = Number(raw.rotation) || 0;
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
  return {
    duration,
    loop: raw.loop !== false,
    keys,
  };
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
  if (body.dynamicColor != null && body.dynamicColor !== "") {
    const hex = normalizeHexColor(body.dynamicColor);
    if (!hex) throw new Error("puppet.dynamicColor: must be #RRGGBB");
    data.dynamicColor = hex;
  }
  return data;
}

export function buildPuppetJson(params: {
  parts: Record<string, PuppetPartData>;
  animations: Record<string, PuppetAnimationData>;
  atlasFileName: string;
  atlasWidth: number;
  atlasHeight: number;
  dynamicColor?: string | null;
}): PuppetData {
  const {
    parts,
    animations,
    atlasFileName,
    atlasWidth,
    atlasHeight,
    dynamicColor,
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

function fullTransform(
  tr: PuppetPartTransform | undefined,
): { x: number; y: number; rotation: number } {
  return {
    x: tr?.x ?? 0,
    y: tr?.y ?? 0,
    rotation: tr?.rotation ?? 0,
  };
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

/** Локальный трансформ части в момент `timeSec` для клипа. */
export function samplePartLocal(
  anim: PuppetAnimationData | undefined,
  partName: string,
  timeSec: number,
): { x: number; y: number; rotation: number } {
  if (!anim || anim.keys.length === 0) {
    return { x: 0, y: 0, rotation: 0 };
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
    rotation: lerp(pa.rotation, pb.rotation, u),
  };
}

/**
 * Абсолютные позы кусков: pivot ребёнка в мире = pivot родителя + локальный offset
 * в системе родителя; rotation накапливается по иерархии.
 */
export function samplePuppetPose(
  data: PuppetData,
  animName: string,
  timeSec: number,
): PuppetPartPose[] {
  const anim = data.animations[animName];
  const locals = new Map<string, { x: number; y: number; rotation: number }>();
  for (const name of Object.keys(data.parts)) {
    locals.set(name, samplePartLocal(anim, name, timeSec));
  }

  const cache = new Map<
    string,
    { x: number; y: number; rotation: number }
  >();

  const visiting = new Set<string>();

  function worldPivot(name: string): { x: number; y: number; rotation: number } {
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
    const local = locals.get(name) ?? { x: 0, y: 0, rotation: 0 };
    let out: { x: number; y: number; rotation: number };
    if (part.parent == null) {
      out = { x: local.x, y: local.y, rotation: local.rotation };
    } else {
      const parent = worldPivot(part.parent);
      const cos = Math.cos(parent.rotation);
      const sin = Math.sin(parent.rotation);
      out = {
        x: parent.x + cos * local.x - sin * local.y,
        y: parent.y + sin * local.x + cos * local.y,
        rotation: parent.rotation + local.rotation,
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
      z: part.z,
      frame: { ...part.frame },
      pivot: { ...part.pivot },
    });
  }
  poses.sort((a, b) => a.z - b.z || a.name.localeCompare(b.name, "en"));
  return poses;
}
