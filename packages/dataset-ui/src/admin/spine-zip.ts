/** Минимальный unzip (store + deflate) для Spine export zip в браузере. */

export type SpineZipFiles = {
  skeletonJson: unknown;
  atlasText: string;
  pngBlob: Blob;
  skeletonName: string;
  skeletonPath: string;
};

export type SpineZipCandidate = {
  skeletonPath: string;
  atlasPath: string;
  pngPath: string;
  /** Короткое имя, напр. alien-ess */
  label: string;
  animNames: string[];
  skinNames: string[];
  boneCount: number;
  slotCount: number;
};

export type SpineZipScan = {
  candidates: SpineZipCandidate[];
  /** .spine проекты в архиве (не импортируются напрямую). */
  spineProjects: string[];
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
    // bit 3: sizes after data (data descriptor)
    if ((flags & 0x8) !== 0 && compSize === 0) {
      throw new Error(
        `zip entry uses data descriptor (unsupported): ${name}`,
      );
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

function isSpineSkeletonJson(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, unknown>;
  return Array.isArray(o.bones) || Array.isArray(o.slots) || o.skeleton != null;
}

/** Spine иногда кладёт atlas как `.atlas.txt` (Windows / web export). */
function isAtlasPath(path: string): boolean {
  return /\.atlas(\.txt)?$/i.test(baseName(path));
}

function atlasStem(atlasPath: string): string {
  return baseName(atlasPath).replace(/\.atlas(\.txt)?$/i, "");
}

function resolveAtlasPath(
  paths: string[],
  skeletonPath: string,
): string | null {
  const atlases = paths.filter(isAtlasPath);
  if (!atlases.length) return null;
  const stem = baseName(skeletonPath).replace(/(-ess|-pro)?\.json$/i, "");
  const sameDir = atlases.filter((p) => dirName(p) === dirName(skeletonPath));
  const pool = sameDir.length ? sameDir : atlases;
  return (
    pool.find((p) =>
      atlasStem(p).toLowerCase().startsWith(stem.toLowerCase()),
    ) ??
    pool[0] ??
    null
  );
}

function resolvePngPath(
  paths: string[],
  atlasText: string,
  atlasPath: string,
): string | null {
  const pngs = paths.filter((p) => /\.png$/i.test(baseName(p)));
  if (!pngs.length) return null;
  const firstLine = atlasText.split(/\r?\n/).find((l) => l.trim())?.trim();
  if (firstLine && /\.png$/i.test(firstLine)) {
    const byName = pngs.find((p) => baseName(p) === firstLine);
    if (byName) return byName;
    const sameDir = pngs.find(
      (p) =>
        dirName(p) === dirName(atlasPath) && baseName(p) === firstLine,
    );
    if (sameDir) return sameDir;
  }
  const stem = atlasStem(atlasPath);
  const sameDir = pngs.filter((p) => dirName(p) === dirName(atlasPath));
  const pool = sameDir.length ? sameDir : pngs;
  return (
    pool.find((p) =>
      baseName(p).toLowerCase().startsWith(stem.toLowerCase()),
    ) ??
    pool[0] ??
    null
  );
}

function candidateFromPaths(
  entries: Map<string, Uint8Array>,
  skeletonPath: string,
): SpineZipCandidate | null {
  const paths = [...entries.keys()];
  const jsonBytes = entries.get(skeletonPath);
  if (!jsonBytes) return null;
  let skeletonJson: unknown;
  try {
    skeletonJson = JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch {
    return null;
  }
  if (!isSpineSkeletonJson(skeletonJson)) return null;
  const atlasPath = resolveAtlasPath(paths, skeletonPath);
  if (!atlasPath) return null;
  const atlasText = new TextDecoder().decode(entries.get(atlasPath)!);
  const pngPath = resolvePngPath(paths, atlasText, atlasPath);
  if (!pngPath) return null;

  const skel = skeletonJson as {
    bones?: unknown[];
    slots?: unknown[];
    animations?: Record<string, unknown>;
    skins?: Array<{ name?: string }> | Record<string, unknown>;
  };
  const skinNames = Array.isArray(skel.skins)
    ? skel.skins
        .map((s) => String(s?.name ?? "").trim())
        .filter(Boolean)
    : Object.keys(skel.skins ?? {});

  return {
    skeletonPath,
    atlasPath,
    pngPath,
    label: baseName(skeletonPath).replace(/\.json$/i, ""),
    animNames: Object.keys(skel.animations ?? {}),
    skinNames,
    boneCount: Array.isArray(skel.bones) ? skel.bones.length : 0,
    slotCount: Array.isArray(skel.slots) ? skel.slots.length : 0,
  };
}

/** Найти все импортируемые Spine JSON+atlas+png в zip (не .spine проекты). */
export async function scanSpineZip(file: File): Promise<SpineZipScan> {
  const entries = await readZip(await file.arrayBuffer());
  const paths = [...entries.keys()];
  const spineProjects = paths
    .filter((p) => /\.spine$/i.test(baseName(p)))
    .map(baseName)
    .sort();
  const jsonPaths = paths.filter(
    (p) =>
      /\.json$/i.test(baseName(p)) && !/puppet\.json$/i.test(baseName(p)),
  );
  const candidates: SpineZipCandidate[] = [];
  for (const skeletonPath of jsonPaths) {
    const c = candidateFromPaths(entries, skeletonPath);
    if (c) candidates.push(c);
  }
  candidates.sort((a, b) => {
    const ae = /-ess$/i.test(a.label) ? 0 : 1;
    const be = /-ess$/i.test(b.label) ? 0 : 1;
    if (ae !== be) return ae - be;
    return a.skeletonPath.localeCompare(b.skeletonPath);
  });
  return { candidates, spineProjects };
}

/** Загрузить выбранный кандидат из того же zip. */
export async function loadSpineZipCandidate(
  file: File,
  candidate: SpineZipCandidate,
): Promise<SpineZipFiles> {
  const entries = await readZip(await file.arrayBuffer());
  const jsonBytes = entries.get(candidate.skeletonPath);
  const atlasBytes = entries.get(candidate.atlasPath);
  const pngBytes = entries.get(candidate.pngPath);
  if (!jsonBytes || !atlasBytes || !pngBytes) {
    throw new Error("zip entry missing for selected export");
  }
  return {
    skeletonJson: JSON.parse(new TextDecoder().decode(jsonBytes)),
    atlasText: new TextDecoder().decode(atlasBytes),
    pngBlob: new Blob([pngBytes], { type: "image/png" }),
    skeletonName: candidate.label,
    skeletonPath: candidate.skeletonPath,
  };
}
