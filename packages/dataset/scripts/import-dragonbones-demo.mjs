/**
 * Импорт free DragonBones demo (DragonBonesJS / MIT) → puppets каталог + S3.
 * Usage: node packages/dataset/scripts/import-dragonbones-demo.mjs
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import sharp from "sharp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../../..");
const requireApi = createRequire(
  resolve(__dirname, "../../dataset-api/package.json"),
);
const { S3Client, PutObjectCommand } = requireApi("@aws-sdk/client-s3");

function loadEnv(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    const key = m[1];
    let val = m[2] ?? "";
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] == null) process.env[key] = val;
  }
}

loadEnv(join(root, ".env"));
loadEnv(join(root, "packages/dataset-api/.env"));

const {
  dragonbonesExportToPuppet,
  parsePuppetsFile,
  puppetAtlasKey,
  puppetJsonKey,
} = await import("../dist/index.js");

async function bakeAtlas(pngPath, derotatePlan) {
  const src = sharp(pngPath);
  const composites = [];
  for (const p of derotatePlan.placements) {
    const { src: s, dst } = p;
    let buf;
    if (s.rotate) {
      buf = await sharp(pngPath)
        .extract({ left: s.x, top: s.y, width: s.w, height: s.h })
        .rotate(90)
        .png()
        .toBuffer();
    } else {
      buf = await sharp(pngPath)
        .extract({ left: s.x, top: s.y, width: s.w, height: s.h })
        .png()
        .toBuffer();
    }
    composites.push({ input: buf, left: dst.x, top: dst.y });
  }
  return sharp({
    create: {
      width: Math.max(1, derotatePlan.width),
      height: Math.max(1, derotatePlan.height),
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();
}

function s3Client() {
  const endpoint = process.env.S3_ENDPOINT;
  const region = process.env.S3_REGION ?? "ru-central1";
  const accessKeyId =
    process.env.S3_ACCESS_KEY_ID ?? process.env.S3_ACCESS_KEY;
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY ?? process.env.S3_SECRET_KEY;
  const bucket = process.env.S3_BUCKET;
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("S3 credentials / S3_BUCKET missing in env");
  }
  return {
    bucket,
    client: new S3Client({
      endpoint,
      region,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
      credentials: { accessKeyId, secretAccessKey },
    }),
  };
}

async function upload(client, bucket, key, body, contentType) {
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
}

const jobs = [
  {
    id: "pup_db_mecha_1004d",
    ske: join(root, "tmp/dragonbones/mecha_1004d_ske.json"),
    tex: join(root, "tmp/dragonbones/mecha_1004d_tex.json"),
    png: join(root, "tmp/dragonbones/mecha_1004d_tex.png"),
    description:
      "Side-view olive-drab combat mecha with segmented grey joints, small blue-visor helmet and bulky chest plating. Wields a wide serrated energy sword with a cyan core and red tip; attacks leave orange fire slash trails. Idle stance, walk cycle, melee swings, skill bursts, hit react, death collapse and victory pose.",
    tags: [
      "character",
      "mecha",
      "robot",
      "dragonbones",
      "demo",
      "side-view",
      "combat",
    ],
  },
  {
    id: "pup_db_mecha_1406",
    ske: join(root, "tmp/dragonbones/mecha_1406/mecha_1406_ske.json"),
    tex: join(root, "tmp/dragonbones/mecha_1406/mecha_1406_tex.json"),
    png: join(root, "tmp/dragonbones/mecha_1406/mecha_1406_tex.png"),
    description:
      "Side-view blue-grey heavy mecha with hard-surface armor, circular joint sockets and a glowing core on the torso. Carries a large rectangular railgun/cannon plus a boxy forearm launcher. Idle, walk, jump, aim stance, cannon attack, skill fire, hit react and death.",
    tags: [
      "character",
      "mecha",
      "robot",
      "dragonbones",
      "demo",
      "side-view",
    ],
  },
];

const catalogPath = join(root, "packages/dataset/src/generated/puppets.json");
let catalog = parsePuppetsFile(JSON.parse(readFileSync(catalogPath, "utf8")));
const { client, bucket } = s3Client();

for (const job of jobs) {
  if (!existsSync(job.ske) || !existsSync(job.tex) || !existsSync(job.png)) {
    console.warn("skip missing files", job.id);
    continue;
  }
  const ske = JSON.parse(readFileSync(job.ske, "utf8"));
  const tex = JSON.parse(readFileSync(job.tex, "utf8"));
  const { puppet, warnings, derotatePlan, armatureName } =
    dragonbonesExportToPuppet({
      skeletonJson: ske,
      textureJson: tex,
    });
  const atlasBuf = await bakeAtlas(job.png, derotatePlan);
  const jsonBuf = Buffer.from(`${JSON.stringify(puppet, null, 2)}\n`, "utf8");

  await upload(client, bucket, puppetAtlasKey(job.id), atlasBuf, "image/png");
  await upload(
    client,
    bucket,
    puppetJsonKey(job.id),
    jsonBuf,
    "application/json",
  );

  catalog = catalog.filter((r) => r.id !== job.id);
  catalog.push({
    id: job.id,
    description: job.description,
    tags: job.tags,
  });
  catalog.sort((a, b) => a.id.localeCompare(b.id, "en"));
  console.log(
    `OK ${job.id}: armature=${armatureName} parts=${Object.keys(puppet.parts).length} anims=${Object.keys(puppet.animations).length} warnings=${warnings.length}`,
  );
}

writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
console.log("catalog updated", catalogPath);
