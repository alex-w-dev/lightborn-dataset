/** Unzip + scan DragonBones export (`*_ske.json` + `*_tex.json` + png) в браузере. */

export type DragonBonesZipFiles = {
  skeletonJson: unknown;
  textureJson: unknown;
  pngBlob: Blob;
  skeletonName: string;
  skeletonPath: string;
  armatureNames: string[];
};

export type DragonBonesZipCandidate = {
  skeletonPath: string;
  texturePath: string;
  pngPath: string;
  label: string;
  armatureNames: string[];
  animNames: string[];
  boneCount: number;
  slotCount: number;
};

function u16(view: DataView, o: number): number {
  return view.getUint16(o, true);
}
function u32(view: DataView, o: number): number {
  return view.getUint32(o, true);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Browser cannot inflate zip (no DecompressionStream)");
  }
  const stream = new Blob([data]).stream().pipeThrough(
    new DecompressionStream("deflate-raw"),
  );
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

async function readZip(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const out = new Map<string, Uint8Array>();
  let o = 0;
  while (o + 30 <= bytes.length) {
    const sig = u32(view, o);
    if (sig !== 0x04034b50) break;
    const method = u16(view, o + 8);
    const flags = u16(view, o + 6);
    let compSize = u32(view, o + 18);
    const nameLen = u16(view, o + 26);
    const extraLen = u16(view, o + 28);
    const nameStart = o + 30;
    const nameEnd = nameStart + nameLen;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameEnd));
    const dataStart = nameEnd + extraLen;
    if ((flags & 0x8) !== 0 && compSize === 0) {
      throw new Error(`zip entry uses data descriptor (unsupported): ${name}`);
    }
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) {
      throw new Error(`zip truncated: ${name}`);
    }
    const payload = bytes.subarray(dataStart, dataEnd);
    let raw: Uint8Array;
    if (method === 0) {
      raw = payload.slice();
    } else if (method === 8) {
      raw = await inflateRaw(payload);
    } else {
      throw new Error(`zip method ${method} unsupported (${name})`);
    }
    if (!name.endsWith("/") && !name.includes("__MACOSX")) {
      out.set(name.replace(/\\/g, "/"), raw);
    }
    o = dataEnd;
  }
  if (!out.size) throw new Error("zip is empty or not a zip");
  return out;
}

function baseName(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function dirName(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isDragonBonesSkeleton(raw: unknown): boolean {
  return isObject(raw) && Array.isArray(raw.armature);
}

function isDragonBonesTexture(raw: unknown): boolean {
  return isObject(raw) && Array.isArray(raw.SubTexture);
}

function armatureMeta(skel: Record<string, unknown>): {
  armatureNames: string[];
  animNames: string[];
  boneCount: number;
  slotCount: number;
} {
  const arms = Array.isArray(skel.armature) ? skel.armature : [];
  const armatureNames: string[] = [];
  let animNames: string[] = [];
  let boneCount = 0;
  let slotCount = 0;
  let bestAnims = -1;
  for (const a of arms) {
    if (!isObject(a)) continue;
    const name = String(a.name ?? "").trim();
    if (name) armatureNames.push(name);
    const anims = Array.isArray(a.animation) ? a.animation : [];
    const bones = Array.isArray(a.bone) ? a.bone.length : 0;
    const slots = Array.isArray(a.slot) ? a.slot.length : 0;
    if (anims.length > bestAnims) {
      bestAnims = anims.length;
      animNames = anims
        .map((x) => (isObject(x) ? String(x.name ?? "").trim() : ""))
        .filter(Boolean);
      boneCount = bones;
      slotCount = slots;
    }
  }
  return { armatureNames, animNames, boneCount, slotCount };
}

function resolveTexturePath(
  paths: string[],
  skeletonPath: string,
): string | null {
  const texJsons = paths.filter((p) => {
    if (!/\.json$/i.test(baseName(p))) return false;
    if (p === skeletonPath) return false;
    return /_tex\.json$/i.test(baseName(p)) || /tex\.json$/i.test(baseName(p));
  });
  const sameDir = texJsons.filter((p) => dirName(p) === dirName(skeletonPath));
  const pool = sameDir.length ? sameDir : texJsons;
  if (pool.length) {
    const stem = baseName(skeletonPath)
      .replace(/_ske\.json$/i, "")
      .replace(/\.json$/i, "");
    return (
      pool.find((p) =>
        baseName(p).toLowerCase().startsWith(stem.toLowerCase()),
      ) ??
      pool[0] ??
      null
    );
  }
  // Fallback: любой json с SubTexture рядом.
  return null;
}

function resolvePngPath(
  paths: string[],
  textureJson: Record<string, unknown>,
  texturePath: string,
): string | null {
  const pngs = paths.filter((p) => /\.png$/i.test(baseName(p)));
  if (!pngs.length) return null;
  const imagePath = String(textureJson.imagePath ?? "").trim();
  if (imagePath) {
    const byName = pngs.find((p) => baseName(p) === baseName(imagePath));
    if (byName) return byName;
    const sameDir = pngs.find(
      (p) =>
        dirName(p) === dirName(texturePath) &&
        baseName(p) === baseName(imagePath),
    );
    if (sameDir) return sameDir;
  }
  const stem = baseName(texturePath).replace(/\.json$/i, "");
  const sameDir = pngs.filter((p) => dirName(p) === dirName(texturePath));
  const pool = sameDir.length ? sameDir : pngs;
  return (
    pool.find((p) =>
      baseName(p).toLowerCase().startsWith(stem.toLowerCase()),
    ) ??
    pool[0] ??
    null
  );
}

function candidateFromSkeleton(
  entries: Map<string, Uint8Array>,
  skeletonPath: string,
): DragonBonesZipCandidate | null {
  const paths = [...entries.keys()];
  const jsonBytes = entries.get(skeletonPath);
  if (!jsonBytes) return null;
  let skeletonJson: unknown;
  try {
    skeletonJson = JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch {
    return null;
  }
  if (!isDragonBonesSkeleton(skeletonJson)) return null;

  let texturePath = resolveTexturePath(paths, skeletonPath);
  if (!texturePath) {
    // Попробовать любой json в той же папке с SubTexture.
    for (const p of paths) {
      if (p === skeletonPath || !/\.json$/i.test(p)) continue;
      if (dirName(p) !== dirName(skeletonPath)) continue;
      try {
        const raw = JSON.parse(new TextDecoder().decode(entries.get(p)!));
        if (isDragonBonesTexture(raw)) {
          texturePath = p;
          break;
        }
      } catch {
        /* skip */
      }
    }
  }
  if (!texturePath) return null;
  let textureJson: unknown;
  try {
    textureJson = JSON.parse(
      new TextDecoder().decode(entries.get(texturePath)!),
    );
  } catch {
    return null;
  }
  if (!isDragonBonesTexture(textureJson)) return null;
  const pngPath = resolvePngPath(
    paths,
    textureJson as Record<string, unknown>,
    texturePath,
  );
  if (!pngPath) return null;

  const meta = armatureMeta(skeletonJson as Record<string, unknown>);
  return {
    skeletonPath,
    texturePath,
    pngPath,
    label: baseName(skeletonPath)
      .replace(/_ske\.json$/i, "")
      .replace(/\.json$/i, ""),
    ...meta,
  };
}

/** Найти все импортируемые DragonBones JSON+tex+png в zip. */
export async function scanDragonBonesZip(
  file: File,
): Promise<{ candidates: DragonBonesZipCandidate[] }> {
  const entries = await readZip(await file.arrayBuffer());
  const paths = [...entries.keys()];
  const jsonPaths = paths.filter(
    (p) =>
      /\.json$/i.test(baseName(p)) &&
      !/puppet\.json$/i.test(baseName(p)) &&
      !/_tex\.json$/i.test(baseName(p)),
  );
  const candidates: DragonBonesZipCandidate[] = [];
  const seen = new Set<string>();
  for (const skeletonPath of jsonPaths) {
    const c = candidateFromSkeleton(entries, skeletonPath);
    if (!c || seen.has(c.skeletonPath)) continue;
    seen.add(c.skeletonPath);
    candidates.push(c);
  }
  // Также _ske.json могли отфильтроваться — уже в jsonPaths.
  candidates.sort((a, b) => a.skeletonPath.localeCompare(b.skeletonPath));
  return { candidates };
}

export async function loadDragonBonesZipCandidate(
  file: File,
  candidate: DragonBonesZipCandidate,
): Promise<DragonBonesZipFiles> {
  const entries = await readZip(await file.arrayBuffer());
  const jsonBytes = entries.get(candidate.skeletonPath);
  const texBytes = entries.get(candidate.texturePath);
  const pngBytes = entries.get(candidate.pngPath);
  if (!jsonBytes || !texBytes || !pngBytes) {
    throw new Error("zip entry missing for selected DragonBones export");
  }
  return {
    skeletonJson: JSON.parse(new TextDecoder().decode(jsonBytes)),
    textureJson: JSON.parse(new TextDecoder().decode(texBytes)),
    pngBlob: new Blob([pngBytes], { type: "image/png" }),
    skeletonName: candidate.label,
    skeletonPath: candidate.skeletonPath,
    armatureNames: candidate.armatureNames,
  };
}
