import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  AdminSpritesService,
  SPRITES_ATLAS_MAX_BYTES,
} from "./sprites-admin.service";

@Controller("admin/sprites")
export class SpritesController {
  constructor(private readonly sprites: AdminSpritesService) {}

  @Get("catalog")
  async getCatalog() {
    return { sprites: await this.sprites.listCatalog() };
  }

  @Get("s3")
  async listS3() {
    const files = await this.sprites.listS3Ids();
    return { files };
  }

  @Post()
  async create(@Body() body: { id?: string; description?: string }) {
    const entry = await this.sprites.create(
      String(body?.id ?? ""),
      body?.description,
    );
    return { ok: true, sprite: entry };
  }

  @Post(":id/atlas")
  @UseInterceptors(
    FileInterceptor("file", { limits: { fileSize: SPRITES_ATLAS_MAX_BYTES } }),
  )
  async uploadAtlas(
    @Param("id") id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file?.buffer) {
      throw new BadRequestException("File is required");
    }
    const result = await this.sprites.uploadAtlas(
      id,
      file.buffer,
      file.originalname,
    );
    return { ok: true, ...result };
  }

  @Get(":id/sheet")
  async getSheet(@Param("id") id: string) {
    const sheet = await this.sprites.getSheet(id);
    return { sheet };
  }

  @Put(":id/sheet")
  async putSheet(@Param("id") id: string, @Body() body: unknown) {
    const result = await this.sprites.putSheet(id, body);
    return { ok: true, ...result };
  }

  @Delete(":id")
  async remove(@Param("id") id: string) {
    const result = await this.sprites.remove(id);
    return { ok: true, ...result };
  }
}
