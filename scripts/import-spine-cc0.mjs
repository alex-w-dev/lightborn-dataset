/**
 * Bulk-import commercial-safe (CC0) Spine packs → dataset puppets.
 * Usage: node scripts/import-spine-cc0.mjs
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { spineExportToPuppet } from "../packages/dataset/dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SW_ROOT = path.join(
  ROOT,
  ".tmp/spine-import/SuperWEIRDGameKit/SuperWEIRDGameKit_assets",
);
const API = process.env.DATASET_API_URL || "http://localhost:3006/api";
const DRY = process.env.DRY === "1";

const STYLE = {
  alchemist: "fantasy alchemist / cultist look",
  boxboy: "boxy geometric cutout style",
  gnomes: "gnome / fairy-tale style",
  patapon: "Patapon-like tribal silhouette style",
  robots: "cute robots style",
  vikings: "viking / nordic style",
};

const ROLE = {
  main: "player / worker character",
  customer: "customer NPC",
  shop: "shop building prop",
  trashbin: "trash bin prop",
  workbench: "workbench / crafting station",
  generator1: "production generator tier 1",
  generator2: "production generator tier 2",
  generator3: "production generator tier 3",
};

function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** Simple shelf packer → { width, height, placements: [{name,x,y,w,h}] } */
function packRects(items) {
  const sorted = [...items].sort((a, b) => b.h - a.h || b.w - a.w);
  const pad = 2;
  let shelfY = pad;
  let shelfH = 0;
  let shelfX = pad;
  let maxW = pad;
  let maxH = pad;
  const placements = [];
  const binW = Math.max(
    nextPow2(Math.ceil(Math.sqrt(sorted.reduce((s, i) => s + i.w * i.h, 0)))),
    sorted.reduce((m, i) => Math.max(m, i.w + pad * 2), 0),
  );

  for (const it of sorted) {
    if (shelfX + it.w + pad > binW) {
      shelfY += shelfH + pad;
      shelfX = pad;
      shelfH = 0;
    }
    placements.push({
      name: it.name,
      x: shelfX,
      y: shelfY,
      w: it.w,
      h: it.h,
    });
    shelfX += it.w + pad;
    shelfH = Math.max(shelfH, it.h);
    maxW = Math.max(maxW, shelfX);
    maxH = Math.max(maxH, shelfY + it.h + pad);
  }
  return {
    width: nextPow2(maxW),
    height: nextPow2(maxH),
    placements,
  };
}

function collectAttachmentRefs(skel) {
  /** @type {Array<{ regionName: string, fileHints: string[] }>} */
  const refs = [];
  const seen = new Set();
  const skins = Array.isArray(skel.skins) ? skel.skins : [];
  for (const skin of skins) {
    const atts = skin?.attachments;
    if (!atts || typeof atts !== "object") continue;
    for (const slotMap of Object.values(atts)) {
      if (!slotMap || typeof slotMap !== "object") continue;
      for (const [attName, att] of Object.entries(slotMap)) {
        const pathName =
          att && typeof att === "object" && typeof att.path === "string"
            ? att.path
            : attName;
        const regionName = String(pathName).replace(/\\/g, "/");
        if (seen.has(regionName)) continue;
        seen.add(regionName);
        const hints = [regionName];
        const seq =
          att && typeof att === "object" ? att.sequence : undefined;
        if (seq && typeof seq === "object") {
          const count = Number(seq.count) || 0;
          const start = Number(seq.start) || 0;
          const digits = Number(seq.digits) || 0;
          // Spine sequence: first frame is enough for cutout import.
          const idx = String(start).padStart(Math.max(digits, 1), "0");
          hints.push(`${regionName}${idx}`);
          // common alt: underscore already in path, 0-padded without extra _
          if (digits >= 2) {
            hints.push(`${regionName}${String(start).padStart(digits, "0")}`);
          }
        }
        refs.push({ regionName, fileHints: hints });
      }
    }
  }
  return refs;
}

async function resolveImage(imagesDir, name) {
  const base = name.replace(/\.(png|jpg|jpeg|webp)$/i, "");
  const candidates = [
    path.join(imagesDir, `${base}.png`),
    path.join(imagesDir, `${name}.png`),
    path.join(imagesDir, name),
  ];
  for (const c of candidates) {
    try {
      await fs.access(c);
      return c;
    } catch {
      /* next */
    }
  }
  return null;
}

async function packLooseImages(skel, imagesDir) {
  const refs = collectAttachmentRefs(skel);
  const items = [];
  for (const ref of refs) {
    let file = null;
    for (const hint of ref.fileHints) {
      file = await resolveImage(imagesDir, hint);
      if (file) break;
    }
    if (!file) continue;
    const meta = await sharp(file).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (w < 1 || h < 1) continue;
    items.push({
      name: ref.regionName.replace(/\.(png|jpg|jpeg|webp)$/i, ""),
      file,
      w,
      h,
    });
  }
  if (!items.length) throw new Error(`no images resolved in ${imagesDir}`);

  const packed = packRects(items);
  const composites = [];
  for (const p of packed.placements) {
    const it = items.find((x) => x.name === p.name);
    if (!it) continue;
    composites.push({ input: it.file, left: p.x, top: p.y });
  }

  const png = await sharp({
    create: {
      width: packed.width,
      height: packed.height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();

  const lines = [
    "atlas.png",
    `size: ${packed.width}, ${packed.height}`,
    "format: RGBA8888",
    "filter: Linear,Linear",
    "repeat: none",
  ];
  for (const p of packed.placements) {
    lines.push(p.name);
    lines.push("  rotate: false");
    lines.push(`  xy: ${p.x}, ${p.y}`);
    lines.push(`  size: ${p.w}, ${p.h}`);
    lines.push(`  orig: ${p.w}, ${p.h}`);
    lines.push("  offset: 0, 0");
    lines.push("  index: -1");
  }
  return { png, atlasText: `${lines.join("\n")}\n` };
}

async function bakeDerotate(srcPng, derotatePlan) {
  const src = sharp(srcPng);
  const composites = [];
  for (const p of derotatePlan.placements) {
    const { src: s, dst } = p;
    let tile;
    if (s.rotate) {
      // Spine pack-rotate 90° CW in atlas → unrotate by 90° CCW
      tile = await sharp(srcPng)
        .extract({ left: s.x, top: s.y, width: s.w, height: s.h })
        .rotate(-90)
        .png()
        .toBuffer();
    } else {
      tile = await sharp(srcPng)
        .extract({ left: s.x, top: s.y, width: s.w, height: s.h })
        .png()
        .toBuffer();
    }
    composites.push({ input: tile, left: dst.x, top: dst.y });
  }
  return sharp({
    create: {
      width: derotatePlan.width,
      height: derotatePlan.height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();
}

async function apiJson(method, urlPath, body) {
  const res = await fetch(`${API}${urlPath}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw new Error(`${method} ${urlPath} → ${res.status}: ${text}`);
  }
  return data;
}

async function uploadAtlas(id, pngBuf) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([pngBuf], { type: "image/png" }),
    "atlas.png",
  );
  const res = await fetch(
    `${API}/admin/puppets/${encodeURIComponent(id)}/atlas`,
    { method: "POST", body: form },
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`atlas upload ${id}: ${res.status} ${text}`);
  return JSON.parse(text);
}

function describeSw(packKey, roleKey, _skel) {
  const style = STYLE[packKey] || packKey;
  const role = ROLE[roleKey] || roleKey;
  // Catalog descriptions/tags are curated in puppets.json — this is only a create fallback.
  return `${role} (${style}).`;
}

function idForSw(packDir, roleFile) {
  const pack = packDir.replace(/_art_pack$/, "");
  const role = roleFile.replace(/\.spinejson$/, "");
  return `pup_sw_${pack}_${role}`.toLowerCase();
}

async function importPacked(id, description, skeletonJson, atlasText, png) {
  const { puppet, warnings, derotatePlan } = spineExportToPuppet({
    skeletonJson,
    atlasText,
  });
  const baked = await bakeDerotate(png, derotatePlan);
  if (DRY) {
    console.log(
      `[dry] ${id}: parts=${Object.keys(puppet.parts).length} anims=${Object.keys(puppet.animations).length} warn=${warnings.length}`,
    );
    return { id, warnings, dry: true };
  }
  try {
    await apiJson("POST", "/admin/puppets", { id, description });
  } catch (err) {
    if (!String(err.message).includes("already exists")) throw err;
  }
  await uploadAtlas(id, baked);
  await apiJson("PUT", `/admin/puppets/${encodeURIComponent(id)}/puppet`, puppet);
  return {
    id,
    warnings,
    parts: Object.keys(puppet.parts).length,
    anims: Object.keys(puppet.animations).length,
  };
}

async function importSuperWeird() {
  const results = [];
  const packs = await fs.readdir(SW_ROOT);
  for (const packDir of packs.sort()) {
    const packKey = packDir.replace(/_art_pack$/, "");
    const spineRoot = path.join(SW_ROOT, packDir, "spine");
    let groups;
    try {
      groups = await fs.readdir(spineRoot);
    } catch {
      continue;
    }
    for (const group of groups.sort()) {
      const groupDir = path.join(spineRoot, group);
      const st = await fs.stat(groupDir);
      if (!st.isDirectory()) continue;
      const files = (await fs.readdir(groupDir)).filter((f) =>
        f.endsWith(".spinejson"),
      );
      const imagesDir = path.join(groupDir, "images");
      for (const file of files.sort()) {
        const id = idForSw(packDir, file);
        const roleKey = file.replace(/\.spinejson$/, "");
        const jsonPath = path.join(groupDir, file);
        const skel = JSON.parse(await fs.readFile(jsonPath, "utf8"));
        const description = describeSw(packKey, roleKey, skel);
        process.stdout.write(`→ ${id} ... `);
        try {
          const { png, atlasText } = await packLooseImages(skel, imagesDir);
          const r = await importPacked(
            id,
            description,
            skel,
            atlasText,
            png,
          );
          console.log(
            `ok parts=${r.parts ?? "?"} anims=${r.anims ?? "?"} warn=${r.warnings?.length ?? 0}`,
          );
          if (r.warnings?.length) {
            console.log(`   warnings: ${r.warnings.slice(0, 3).join("; ")}`);
          }
          results.push({ ok: true, ...r, description });
        } catch (err) {
          console.log(`FAIL ${err instanceof Error ? err.message : err}`);
          results.push({
            ok: false,
            id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  }
  return results;
}

async function importExportFolder(folder, id, description) {
  const entries = await fs.readdir(folder);
  const jsonName = entries.find(
    (f) =>
      f.endsWith(".json") ||
      f.endsWith(".spinejson") ||
      f.endsWith(".txt.bytes"),
  );
  const atlasName = entries.find((f) => f.endsWith(".atlas"));
  const pngName = entries.find((f) => f.endsWith(".png"));
  if (!jsonName || !atlasName || !pngName) {
    throw new Error(
      `need json+atlas+png in ${folder} (got ${entries.join(",")})`,
    );
  }
  const skeletonJson = JSON.parse(
    await fs.readFile(path.join(folder, jsonName), "utf8"),
  );
  const atlasText = await fs.readFile(path.join(folder, atlasName), "utf8");
  const png = await fs.readFile(path.join(folder, pngName));
  return importPacked(id, description, skeletonJson, atlasText, png);
}

async function importExtraExports() {
  const extraRoot = path.join(ROOT, ".tmp/spine-import/extra");
  let dirs = [];
  try {
    dirs = await fs.readdir(extraRoot);
  } catch {
    return [];
  }
  const results = [];
  for (const name of dirs) {
    const folder = path.join(extraRoot, name);
    const st = await fs.stat(folder);
    if (!st.isDirectory()) continue;
    const metaPath = path.join(folder, "import.json");
    let meta = { id: `pup_cc0_${name}`, description: `CC0 Spine: ${name}` };
    try {
      meta = {
        ...meta,
        ...JSON.parse(await fs.readFile(metaPath, "utf8")),
      };
    } catch {
      /* default */
    }
    process.stdout.write(`→ ${meta.id} (extra/${name}) ... `);
    try {
      // Prefer nested export/ if present
      let target = folder;
      const nested = path.join(folder, "export");
      try {
        const nst = await fs.stat(nested);
        if (nst.isDirectory()) target = nested;
      } catch {
        /* flat */
      }
      // Or first child with atlas
      const kids = await fs.readdir(target);
      if (!kids.some((k) => k.endsWith(".atlas"))) {
        for (const k of kids) {
          const sub = path.join(target, k);
          try {
            const sst = await fs.stat(sub);
            if (!sst.isDirectory()) continue;
            const subFiles = await fs.readdir(sub);
            if (subFiles.some((f) => f.endsWith(".atlas"))) {
              target = sub;
              break;
            }
          } catch {
            /* */
          }
        }
      }
      const r = await importExportFolder(target, meta.id, meta.description);
      console.log(
        `ok parts=${r.parts ?? "?"} anims=${r.anims ?? "?"} warn=${r.warnings?.length ?? 0}`,
      );
      results.push({ ok: true, ...r });
    } catch (err) {
      console.log(`FAIL ${err instanceof Error ? err.message : err}`);
      results.push({
        ok: false,
        id: meta.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return results;
}

const sw = await importSuperWeird();
const extra = await importExtraExports();
const all = [...sw, ...extra];
const ok = all.filter((r) => r.ok).length;
const fail = all.filter((r) => !r.ok).length;
console.log(`\nDone: ${ok} ok, ${fail} failed (total ${all.length})`);
await fs.writeFile(
  path.join(ROOT, ".tmp/spine-import/import-report.json"),
  JSON.stringify(all, null, 2),
);
if (fail) process.exitCode = 1;
