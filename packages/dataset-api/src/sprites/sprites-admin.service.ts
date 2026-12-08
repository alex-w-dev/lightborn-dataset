import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  animationNamesFromSheet,
  assertSpriteId,
  parseSpriteSheetData,
  parseSpritesFile,
  spriteAtlasKey,
  spriteIdFromAssetKey,
  spriteSheetKey,
  type SpriteAsset,
  type SpriteSheetData,
} from "@l-fight/dataset";
import {
  readGeneratedJson,
  writeGeneratedJson,
} from "../admin/dataset-files";
import { DatasetSearchService } from "../admin/dataset-search.service";
import { AssetEmbeddingsService } from "../admin/asset-embeddings.service";
import { S3Service } from "../s3/s3.service";

export const SPRITES_ATLAS_MAX_BYTES = 20 * 1024 * 1024;

@Injectable()
export class AdminSpritesService {
  constructor(
    private readonly s3: S3Service,
    private readonly search: DatasetSearchService,
    private readonly embeddings: AssetEmbeddingsService,
  ) {}

  private async readCatalog(): Promise<SpriteAsset[]> {
    const raw = await readGeneratedJson("sprites.json");
    return parseSpritesFile(raw);
  }

  private async writeCatalog(rows: SpriteAsset[]): Promise<void> {
    await writeGeneratedJson("sprites.json", parseSpritesFile(rows));
    this.search.reindex();
    this.embeddings.scheduleReindex();
  }

  async listCatalog(): Promise<SpriteAsset[]> {
    return this.readCatalog();
  }

  async listS3Ids(): Promise<string[]> {
    const keys = await this.s3.listKeys("sprites/");
    const ids = new Set<string>();
    for (const key of keys) {
      const id = spriteIdFromAssetKey(key);
      if (id) ids.add(id);
    }
    return [...ids].sort((a, b) => a.localeCompare(b, "en"));
  }

  private parseId(idRaw: string): string {
    try {
      return assertSpriteId(idRaw);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "Invalid sprite id",
      );
    }
  }

  async create(idRaw: string, description = ""): Promise<SpriteAsset> {
    const id = this.parseId(idRaw);
    const rows = await this.readCatalog();
    if (rows.some((r) => r.id === id)) {
      throw new BadRequestException(`Sprite already exists: ${id}`);
    }
    const entry: SpriteAsset = { id, description: String(description ?? "").trim() };
    rows.push(entry);
    rows.sort((a, b) => a.id.localeCompare(b.id, "en"));
    await this.writeCatalog(rows);
    return entry;
  }

  async uploadAtlas(
    idRaw: string,
    buffer: Buffer,
    originalName?: string,
  ): Promise<{ id: string; key: string; url?: string }> {
    const id = this.parseId(idRaw);
    const rows = await this.readCatalog();
    if (!rows.some((r) => r.id === id)) {
      throw new NotFoundException(`Unknown sprite id: ${id}`);
    }
    if (buffer.byteLength > SPRITES_ATLAS_MAX_BYTES) {
      throw new BadRequestException("Atlas file too large");
    }
    const name = (originalName ?? "").toLowerCase();
    const isPng =
      (buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47) ||
      name.endsWith(".png");
    if (!isPng) {
      throw new BadRequestException("Atlas must be a PNG file");
    }

    const key = spriteAtlasKey(id);
    const uploaded = await this.s3.uploadFile({
      key,
      body: buffer,
      contentType: "image/png",
    });
    return { id, key: uploaded.key, url: uploaded.url };
  }

  async getSheet(idRaw: string): Promise<SpriteSheetData | null> {
    const id = this.parseId(idRaw);
    const buf = await this.s3.getFileBufferOrNull(spriteSheetKey(id));
    if (!buf) return null;
    try {
      return parseSpriteSheetData(JSON.parse(buf.toString("utf8")));
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error
          ? `Invalid sheet.json: ${error.message}`
          : "Invalid sheet.json",
      );
    }
  }

  async putSheet(
    idRaw: string,
    body: unknown,
  ): Promise<{ id: string; key: string; animations: string[] }> {
    const id = this.parseId(idRaw);
    const rows = await this.readCatalog();
    const idx = rows.findIndex((r) => r.id === id);
    if (idx < 0) {
      throw new NotFoundException(`Unknown sprite id: ${id}`);
    }

    let sheet: SpriteSheetData;
    try {
      sheet = parseSpriteSheetData(body);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "Invalid sheet",
      );
    }

    sheet.meta.image = "atlas.png";
    const animations = animationNamesFromSheet(sheet);
    const key = spriteSheetKey(id);
    await this.s3.uploadFile({
      key,
      body: Buffer.from(`${JSON.stringify(sheet, null, 2)}\n`, "utf8"),
      contentType: "application/json",
    });

    return { id, key, animations };
  }

  async remove(idRaw: string): Promise<{ id: string; deletedKeys: string[] }> {
    const id = this.parseId(idRaw);
    const rows = await this.readCatalog();
    const next = rows.filter((r) => r.id !== id);
    if (next.length === rows.length) {
      throw new NotFoundException(`Unknown sprite id: ${id}`);
    }

    const keys = [spriteAtlasKey(id), spriteSheetKey(id)];
    const deletedKeys: string[] = [];
    for (const key of keys) {
      try {
        await this.s3.deleteObject(key);
        deletedKeys.push(key);
      } catch {
        /* object may be missing */
      }
    }

    await this.writeCatalog(next);
    return { id, deletedKeys };
  }
}
