/**
 * Чинит `img/locations/{id}/512.jpg`: копирует из `original.jpg` без square-crop.
 * Миграция `migrate-s3-asset-paths.mjs` ошибочно делала 512×512 cover.
 *
 *   node scripts/repair-location-512-from-original.mjs
 *   node scripts/repair-location-512-from-original.mjs --dry-run
 */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fantazyRoot = path.resolve(root, "..", "lightborn-fantazy-rpg");
const requireApi = createRequire(
  path.join(fantazyRoot, "packages/lightborn-api/package.json"),
);
const { config } = requireApi("dotenv");
const {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
} = requireApi("@aws-sdk/client-s3");

config({ path: path.join(fantazyRoot, "packages/lightborn-api/.env") });

const DRY = process.argv.includes("--dry-run");
const CONCURRENCY = 6;

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function listLocationOriginals(client, bucket) {
  const ids = [];
  let token;
  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: "img/locations/",
        ContinuationToken: token,
      }),
    );
    for (const obj of res.Contents ?? []) {
      const key = obj.Key;
      if (!key) continue;
      const m = /^img\/locations\/([^/]+)\/original\.jpg$/i.exec(key);
      if (m) ids.push(m[1]);
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return ids;
}

async function getBuffer(client, bucket, key) {
  const res = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key }),
  );
  const chunks = [];
  for await (const chunk of res.Body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function put(client, bucket, key, body) {
  if (DRY) {
    console.log(`  PUT ${key} (${body.length} bytes)`);
    return;
  }
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: "image/jpeg",
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
}

async function mapPool(items, concurrency, fn) {
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker()),
  );
}

async function main() {
  const endpoint = process.env.S3_ENDPOINT?.trim();
  const region = process.env.S3_REGION?.trim() || "ru-central1";
  const accessKeyId =
    process.env.S3_ACCESS_KEY_ID?.trim() || process.env.S3_ACCESS_KEY?.trim();
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY?.trim() ||
    process.env.S3_SECRET_KEY?.trim();
  const bucket = requiredEnv("S3_BUCKET");
  const forcePathStyle = process.env.S3_FORCE_PATH_STYLE === "true";
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("S3 credentials not set");
  }

  const client = new S3Client({
    endpoint,
    region,
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
  });

  console.log(DRY ? "DRY-RUN" : "REPAIR", `bucket=${bucket}`);
  const ids = await listLocationOriginals(client, bucket);
  console.log(`Locations with original.jpg: ${ids.length}`);

  let done = 0;
  let failed = 0;
  await mapPool(ids, CONCURRENCY, async (id) => {
    const src = `img/locations/${id}/original.jpg`;
    const dest = `img/locations/${id}/512.jpg`;
    try {
      const buf = await getBuffer(client, bucket, src);
      await put(client, bucket, dest, buf);
      done += 1;
      if (done % 10 === 0) console.log(`  ${done}/${ids.length}`);
    } catch (e) {
      failed += 1;
      console.error(`FAIL ${id}:`, e.message || e);
    }
  });

  console.log(`Done. ok=${done} fail=${failed}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
