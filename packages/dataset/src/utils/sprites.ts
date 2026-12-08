import spritesJson from "../generated/sprites.json";
import type {
  SpriteAsset,
  SpriteEditorAnimation,
  SpriteEditorFrame,
  SpriteSheetData,
  SpriteSheetFrameData,
} from "../types";
import { normalizeHexColor } from "./sprite-dynamic-color";

/** Id спрайта: `spr_unit_archer`. */
export const SPRITE_ID_RE = /^spr_[a-z0-9_]+$/;

/**
 * Рекомендуемые имена анимаций персонажа (PascalCase).
 * Варианты атаки/смерти — суффикс через дефис: `Attack-2`, `Death-2`.
 */
export const SPRITE_CHARACTER_ANIMATION_SUGGESTIONS = [
  "Idle",
  "Run",
  "Attack",
  "Attack-2",
  "Attack-3",
  "Death",
  "Death-2",
  "Cast",
] as const;

export const SPRITE_CHARACTER_ANIMATION_HINT =
  "Character: Idle, Run, Attack, Attack-2, Attack-3, Death, Death-2, Cast";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(raw: unknown, index: number): SpriteAsset {
  if (!isObject(raw)) {
    throw new Error(`sprites[${index}]: must be an object`);
  }
  const id = String(raw.id ?? "").trim();
  const description =
    typeof raw.description === "string" ? raw.description.trim() : "";
  if (!id) throw new Error(`sprites[${index}]: id required`);
  if (!SPRITE_ID_RE.test(id)) {
    throw new Error(
      `sprites[${index}]: id must match ${SPRITE_ID_RE} (got "${id}")`,
    );
  }
  return { id, description };
}

export function parseSpritesFile(body: unknown): SpriteAsset[] {
  if (!Array.isArray(body)) {
    throw new Error("sprites: root must be an array");
  }
  const seen = new Set<string>();
  const rows = body.map((row, i) => parseEntry(row, i));
  for (const row of rows) {
    if (seen.has(row.id)) {
      throw new Error(`sprites: duplicate id "${row.id}"`);
    }
    seen.add(row.id);
  }
  return rows;
}

export function assertSpriteId(raw: string): string {
  const id = String(raw ?? "").trim();
  if (!SPRITE_ID_RE.test(id)) {
    throw new Error(`Invalid sprite id: ${raw}. Expected pattern spr_<name>`);
  }
  return id;
}

const CATALOG = parseSpritesFile(spritesJson);

export function listSprites(): SpriteAsset[] {
  return CATALOG.slice();
}

export function getSpriteById(id: string): SpriteAsset | undefined {
  return CATALOG.find((s) => s.id === id);
}

export function updateAnimationParameters(
  animation: SpriteEditorAnimation,
  frames: SpriteEditorFrame[],
): void {
  const animationFrames = frames.filter((f) =>
    animation.frames.includes(f.name),
  );

  if (animationFrames.length) {
    const maxAnchorLeft = Math.max(...animationFrames.map((f) => f.anchor.x));
    const maxAnchorRight = Math.max(
      ...animationFrames.map((f) => f.w - f.anchor.x),
    );
    const maxAnchorTop = Math.max(...animationFrames.map((f) => f.anchor.y));
    const maxAnchorBottom = Math.max(
      ...animationFrames.map((f) => f.h - f.anchor.y),
    );
    animation.anchor.y = maxAnchorTop;
    animation.anchor.x = maxAnchorLeft;
    animation.w = maxAnchorRight + maxAnchorLeft;
    animation.h = maxAnchorTop + maxAnchorBottom;
  } else {
    animation.anchor.y = 0;
    animation.anchor.x = 0;
    animation.w = 0;
    animation.h = 0;
  }
}

export function buildSheetJson(params: {
  frames: SpriteEditorFrame[];
  animations: SpriteEditorAnimation[];
  atlasFileName: string;
  atlasWidth: number;
  atlasHeight: number;
  /** `#rrggbb` или null/undefined — поле не пишется. */
  dynamicColor?: string | null;
}): SpriteSheetData {
  const {
    frames,
    animations,
    atlasFileName,
    atlasWidth,
    atlasHeight,
    dynamicColor,
  } = params;

  const frameMap: Record<string, SpriteSheetFrameData> = {};
  for (const frame of frames) {
    const myAnimation = animations.find((a) => a.frames.includes(frame.name));
    const entry: SpriteSheetFrameData = {
      frame: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      rotated: false,
      trimmed: true,
    };
    if (myAnimation && myAnimation.w > 0 && myAnimation.h > 0) {
      entry.anchor = {
        x: Math.round((myAnimation.anchor.x / myAnimation.w) * 1000) / 1000,
        y: Math.round((myAnimation.anchor.y / myAnimation.h) * 1000) / 1000,
      };
      entry.sourceSize = { w: myAnimation.w, h: myAnimation.h };
      entry.spriteSourceSize = {
        x: myAnimation.anchor.x - frame.anchor.x,
        y: myAnimation.anchor.y - frame.anchor.y,
      };
    } else {
      entry.anchor = { x: frame.anchor.x, y: frame.anchor.y };
    }
    frameMap[frame.name] = entry;
  }

  const animMap: Record<string, string[]> = {};
  for (const animation of animations) {
    const name = String(animation.name ?? "").trim();
    if (!name) throw new Error("Animation name is required");
    if (animMap[name]) {
      throw new Error(`Duplicate animation name: "${name}"`);
    }
    animMap[name] = [...animation.frames];
  }

  const sheet: SpriteSheetData = {
    frames: frameMap,
    meta: {
      image: atlasFileName,
      size: { w: atlasWidth, h: atlasHeight },
      scale: "1",
    },
    animations: animMap,
  };
  if (dynamicColor != null && dynamicColor !== "") {
    const hex = normalizeHexColor(dynamicColor);
    if (!hex) throw new Error("sheet.dynamicColor: must be #RRGGBB");
    sheet.dynamicColor = hex;
  }
  return sheet;
}

/** Sheet → редакторские кадры/анимации (для загрузки в UI). */
export function sheetToEditorState(sheet: SpriteSheetData): {
  frames: SpriteEditorFrame[];
  animations: SpriteEditorAnimation[];
} {
  const frames: SpriteEditorFrame[] = [];
  for (const [name, data] of Object.entries(sheet.frames ?? {})) {
    const fr = data.frame;
    const sourceSize = data.sourceSize;
    const spriteSourceSize = data.spriteSourceSize;
    let anchorX = fr.w / 2;
    let anchorY = fr.h / 2;
    if (
      sourceSize &&
      spriteSourceSize &&
      typeof data.anchor?.x === "number" &&
      typeof data.anchor?.y === "number" &&
      sourceSize.w > 0 &&
      sourceSize.h > 0
    ) {
      const animAnchorX = data.anchor.x * sourceSize.w;
      const animAnchorY = data.anchor.y * sourceSize.h;
      anchorX = animAnchorX - spriteSourceSize.x;
      anchorY = animAnchorY - spriteSourceSize.y;
    } else if (
      typeof data.anchor?.x === "number" &&
      typeof data.anchor?.y === "number" &&
      data.anchor.x <= 1 &&
      data.anchor.y <= 1
    ) {
      anchorX = data.anchor.x * fr.w;
      anchorY = data.anchor.y * fr.h;
    } else if (
      typeof data.anchor?.x === "number" &&
      typeof data.anchor?.y === "number"
    ) {
      anchorX = data.anchor.x;
      anchorY = data.anchor.y;
    }
    frames.push({
      name,
      x: fr.x,
      y: fr.y,
      w: fr.w,
      h: fr.h,
      anchor: { x: anchorX, y: anchorY },
    });
  }

  const animations: SpriteEditorAnimation[] = [];
  for (const [name, frameNames] of Object.entries(sheet.animations ?? {})) {
    const animation: SpriteEditorAnimation = {
      name,
      frames: [...frameNames],
      w: 0,
      h: 0,
      anchor: { x: 0, y: 0 },
    };
    updateAnimationParameters(animation, frames);
    animations.push(animation);
  }

  return { frames, animations };
}

export function parseSpriteSheetData(body: unknown): SpriteSheetData {
  if (!isObject(body)) {
    throw new Error("sheet: must be an object");
  }
  if (!isObject(body.frames)) {
    throw new Error("sheet.frames: must be an object");
  }
  if (!isObject(body.meta)) {
    throw new Error("sheet.meta: must be an object");
  }
  const sizeRaw = body.meta.size;
  if (!isObject(sizeRaw)) {
    throw new Error("sheet.meta.size: must be an object");
  }
  const w = Number(sizeRaw.w);
  const h = Number(sizeRaw.h);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error("sheet.meta.size: w/h must be positive numbers");
  }

  const frames: Record<string, SpriteSheetFrameData> = {};
  for (const [name, raw] of Object.entries(body.frames)) {
    if (!isObject(raw) || !isObject(raw.frame)) {
      throw new Error(`sheet.frames[${name}]: invalid frame`);
    }
    const fx = Number(raw.frame.x);
    const fy = Number(raw.frame.y);
    const fw = Number(raw.frame.w);
    const fh = Number(raw.frame.h);
    if (![fx, fy, fw, fh].every((n) => Number.isFinite(n))) {
      throw new Error(`sheet.frames[${name}]: frame coords must be numbers`);
    }
    const entry: SpriteSheetFrameData = {
      frame: { x: fx, y: fy, w: fw, h: fh },
      rotated: Boolean(raw.rotated),
      trimmed: raw.trimmed !== false,
    };
    if (isObject(raw.anchor)) {
      entry.anchor = {
        x: Number(raw.anchor.x) || 0,
        y: Number(raw.anchor.y) || 0,
      };
    }
    if (isObject(raw.sourceSize)) {
      entry.sourceSize = {
        w: Number(raw.sourceSize.w) || 0,
        h: Number(raw.sourceSize.h) || 0,
      };
    }
    if (isObject(raw.spriteSourceSize)) {
      entry.spriteSourceSize = {
        x: Number(raw.spriteSourceSize.x) || 0,
        y: Number(raw.spriteSourceSize.y) || 0,
      };
    }
    frames[name] = entry;
  }

  const animations: Record<string, string[]> = {};
  if (body.animations != null) {
    if (!isObject(body.animations)) {
      throw new Error("sheet.animations: must be an object");
    }
    for (const [name, list] of Object.entries(body.animations)) {
      if (!Array.isArray(list)) {
        throw new Error(`sheet.animations[${name}]: must be an array`);
      }
      const key = String(name ?? "").trim();
      if (!key) throw new Error("sheet.animations: empty name");
      if (animations[key]) {
        throw new Error(`sheet.animations: duplicate name "${key}"`);
      }
      animations[key] = list.map((f) => String(f));
    }
  }

  const sheet: SpriteSheetData = {
    frames,
    meta: {
      image: String(body.meta.image ?? "atlas.png"),
      size: { w, h },
      scale: String(body.meta.scale ?? "1"),
    },
    animations,
  };
  if (body.dynamicColor != null && body.dynamicColor !== "") {
    const hex = normalizeHexColor(body.dynamicColor);
    if (!hex) throw new Error("sheet.dynamicColor: must be #RRGGBB");
    sheet.dynamicColor = hex;
  }
  return sheet;
}

export function animationNamesFromSheet(sheet: SpriteSheetData): string[] {
  return Object.keys(sheet.animations ?? {}).sort((a, b) =>
    a.localeCompare(b, "en"),
  );
}
