/**
 * Типы общего ассет-датасета (картинки, аудио + текстовые описания).
 */

/**
 * Картинка ассета (монстр / NPC / иконка / аватар / локация).
 * Каталог отвечает только за картинку; description — промпт генерации.
 */
export interface AssetImage {
  id: string;
  description: string;
}

/** Запись в sfx.json (бинарник в S3 `sfx/{id}/original.ogg`). */
export interface SfxAsset {
  id: string;
  description: string;
}

export type MusicWaveId = "peace" | "battle" | "lobby";

/** Запись в music.json (бинарник в S3 `music/{wave}/{id}/original.ogg`). */
export interface MusicAsset {
  id: string;
  wave: MusicWaveId;
  description: string;
}

/** @see AssetImage — запись в monster-images.json (`m0001`, …) */
export type MonsterImage = AssetImage;

/** @see AssetImage — запись в npc-images.json (`n0001`, …) */
export type NpcImage = AssetImage;

/**
 * Запись в `item-icons.json` (`g*`) / `skill-icons.json` (`s*`).
 * Флаги workflow — только `true` (отсутствие = false).
 */
export interface GameIconImage extends AssetImage {
  /** Локально обновлена, Sync в S3 ещё не сделан. */
  pendingS3Sync?: boolean;
  /** Ещё нужно обновить локально. */
  needLocalUpdate?: boolean;
  /** Доработка: локальная 512 есть, Sync в S3 не сделан. */
  retouchPendingS3Sync?: boolean;
  /** Доработка: ещё нужно обновить локально. */
  retouchNeedLocalUpdate?: boolean;
  /** Доработка: локальная 512 уже есть. */
  retouchUpdatedLocally?: boolean;
  /** Доработка: уже залита в S3. */
  retouchUpdatedInS3?: boolean;
}

/** @see AssetImage — запись в avatar-images.json (`1`, `2`, …) */
export type AvatarImage = AssetImage;

/** Запись в location-images.json (S3 `img/locations/{id}/`). */
export interface LocationImage {
  id: string;
  /** Legacy имя файла; публичный ключ — по `id`. */
  file: string;
  description: string;
}

/** Запись в sprites.json (S3 `sprites/{id}/atlas.png` + `sheet.json`). */
export interface SpriteAsset {
  id: string;
  description: string;
}

/** Кадр в редакторе (координаты на атласе, anchor в пикселях внутри rect). */
export type SpriteEditorFrame = {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  anchor: { x: number; y: number };
};

/** Анимация в редакторе. */
export type SpriteEditorAnimation = {
  name: string;
  frames: string[];
  w: number;
  h: number;
  anchor: { x: number; y: number };
};

/** Кадр в Pixi-совместимом sheet.json. */
export type SpriteSheetFrameData = {
  frame: { x: number; y: number; w: number; h: number };
  rotated: boolean;
  trimmed: boolean;
  anchor?: { x: number; y: number };
  sourceSize?: { w: number; h: number };
  spriteSourceSize?: { x: number; y: number };
};

/** Pixi-совместимый spritesheet JSON. */
export type SpriteSheetData = {
  frames: Record<string, SpriteSheetFrameData>;
  meta: {
    image: string;
    size: { w: number; h: number };
    scale: string;
  };
  animations?: Record<string, string[]>;
  /**
   * Опциональный team/dynamic цвет (`#rrggbb`).
   * Потребитель (Pixi и т.п.) подменяет оттенки, близкие к этому цвету,
   * на цвет команды / фракции. Pixi стандартный парсер поле игнорирует.
   */
  dynamicColor?: string;
};

/** Запись в puppets.json (S3 `puppets/{id}/atlas.png` + `puppet.json`). */
export interface PuppetAsset {
  id: string;
  /** Что это визуально: внешность, роль объекта — без источника и списка анимаций. */
  description: string;
  /** Свободные теги для фильтра (`character`, `plant`, `robot`, стиль…). */
  tags: string[];
}

/** Кусок персонажа на атласе. */
export type PuppetPartData = {
  frame: { x: number; y: number; w: number; h: number };
  /** Точка крепления в координатах куска (пиксели). */
  pivot: { x: number; y: number };
  /** Родитель в иерархии; `null` — корень. */
  parent: string | null;
  /** Порядок отрисовки (больше — выше). */
  z: number;
  /**
   * Tint слота Spine (`#rrggbb` / `#rrggbbaa`), multiply на текстуру.
   * Пример: eye `#fed700ff` — белый спрайт становится жёлтым.
   */
  tint?: string;
};

/** Локальный трансформ куска в ключе анимации (Spine-совместимый cutout). */
export type PuppetPartTransform = {
  x?: number;
  y?: number;
  /** Радианы. */
  rotation?: number;
  /** Default 1. */
  scaleX?: number;
  /** Default 1. */
  scaleY?: number;
  /** 0..1, default 1. */
  opacity?: number;
};

export type PuppetKeyframe = {
  /** Время в секундах от начала клипа. */
  t: number;
  parts: Record<string, PuppetPartTransform>;
};

export type PuppetAnimationData = {
  duration: number;
  loop: boolean;
  keys: PuppetKeyframe[];
  /**
   * Фиксированный AABB превью для этой анимации (union её ключей).
   * Чтобы death не раздувал Idle/run.
   */
  view?: PuppetViewRect;
};

/** Фиксированный viewport превью в world-space (не bbox текущего кадра). */
export type PuppetViewRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

/** Cutout/puppet JSON: части + ключевые трансформы. */
export type PuppetData = {
  meta: {
    image: string;
    size: { w: number; h: number };
    scale: string;
    /**
     * Fallback viewport (каталог / если у анимации нет своего `view`).
     * Предпочтительно — `animations[name].view`.
     */
    view?: PuppetViewRect;
  };
  parts: Record<string, PuppetPartData>;
  animations: Record<string, PuppetAnimationData>;
  /**
   * Опциональный team/dynamic цвет (`#rrggbb`).
   * Remap — тот же, что у sprites (`sprite-dynamic-color`).
   */
  dynamicColor?: string;
};

/** Абсолютная поза куска после sample (pivot в мире + угол + scale). */
export type PuppetPartPose = {
  name: string;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  z: number;
  frame: { x: number; y: number; w: number; h: number };
  pivot: { x: number; y: number };
};
