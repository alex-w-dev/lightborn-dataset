import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  animationNamesFromPuppet,
  assertPuppetId,
  parsePuppetData,
  parsePuppetsFile,
  puppetAtlasKey,
  puppetIdFromAssetKey,
  puppetJsonKey,
  type PuppetAsset,
  type PuppetData,
} from "@l-fight/dataset";
import {
  readGeneratedJson,
  writeGeneratedJson,
} from "../admin/dataset-files";
import { DatasetSearchService } from "../admin/dataset-search.service";
import { AssetEmbeddingsService } from "../admin/asset-embeddings.service";
import { S3Service } from "../s3/s3.service";

export const PUPPETS_ATLAS_MAX_BYTES = 20 * 1024 * 1024;

@Injectable()
export class AdminPuppetsService {
  constructor(
    private readonly s3: S3Service,
    private readonly search: DatasetSearchService,
    private readonly embeddings: AssetEmbeddingsService,
  ) {}

  private async readCatalog(): Promise<PuppetAsset[]> {
    const raw = await readGeneratedJson("puppets.json");
    return parsePuppetsFile(raw);
  }

  private async writeCatalog(rows: PuppetAsset[]): Promise<void> {
    await writeGeneratedJson("puppets.json", parsePuppetsFile(rows));
    this.search.reindex();
    this.embeddings.scheduleReindex();
  }

  async listCatalog(): Promise<PuppetAsset[]> {
    return this.readCatalog();
  }

  async listS3Ids(): Promise<string[]> {
    const keys = await this.s3.listKeys("puppets/");
    const ids = new Set<string>();
    for (const key of keys) {
      const id = puppetIdFromAssetKey(key);
      if (id) ids.add(id);
    }
    return [...ids].sort((a, b) => a.localeCompare(b, "en"));
  }

  private parseId(idRaw: string): string {
    try {
      return assertPuppetId(idRaw);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "Invalid puppet id",
      );
    }
  }

  async create(
    idRaw: string,
    description = "",
    tags: string[] = [],
  ): Promise<PuppetAsset> {
    const id = this.parseId(idRaw);
    const rows = await this.readCatalog();
    if (rows.some((r) => r.id === id)) {
      throw new BadRequestException(`Puppet already exists: ${id}`);
    }
    const entry = parsePuppetsFile([
      {
        id,
        description: String(description ?? "").trim(),
        tags: Array.isArray(tags) ? tags : [],
      },
    ])[0]!;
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
      throw new NotFoundException(`Unknown puppet id: ${id}`);
    }
    if (buffer.byteLength > PUPPETS_ATLAS_MAX_BYTES) {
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

    const key = puppetAtlasKey(id);
    const uploaded = await this.s3.uploadFile({
      key,
      body: buffer,
      contentType: "image/png",
    });
    return { id, key: uploaded.key, url: uploaded.url };
  }

  async getPuppetJson(idRaw: string): Promise<PuppetData | null> {
    const id = this.parseId(idRaw);
    const buf = await this.s3.getFileBufferOrNull(puppetJsonKey(id));
    if (!buf) return null;
    try {
      return parsePuppetData(JSON.parse(buf.toString("utf8")));
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error
          ? `Invalid puppet.json: ${error.message}`
          : "Invalid puppet.json",
      );
    }
  }

  async putPuppetJson(
    idRaw: string,
    body: unknown,
  ): Promise<{ id: string; key: string; animations: string[] }> {
    const id = this.parseId(idRaw);
    const rows = await this.readCatalog();
    const idx = rows.findIndex((r) => r.id === id);
    if (idx < 0) {
      throw new NotFoundException(`Unknown puppet id: ${id}`);
    }

    let data: PuppetData;
    try {
      data = parsePuppetData(body);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "Invalid puppet",
      );
    }

    data.meta.image = "atlas.png";
    const animations = animationNamesFromPuppet(data);
    const key = puppetJsonKey(id);
    await this.s3.uploadFile({
      key,
      body: Buffer.from(`${JSON.stringify(data, null, 2)}\n`, "utf8"),
      contentType: "application/json",
    });

    return { id, key, animations };
  }

  async remove(idRaw: string): Promise<{ id: string; deletedKeys: string[] }> {
    const id = this.parseId(idRaw);
    const rows = await this.readCatalog();
    const next = rows.filter((r) => r.id !== id);
    if (next.length === rows.length) {
      throw new NotFoundException(`Unknown puppet id: ${id}`);
    }

    const keys = [puppetAtlasKey(id), puppetJsonKey(id)];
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
