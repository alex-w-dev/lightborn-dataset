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
  AdminPuppetsService,
  PUPPETS_ATLAS_MAX_BYTES,
} from "./puppets-admin.service";

@Controller("admin/puppets")
export class PuppetsController {
  constructor(private readonly puppets: AdminPuppetsService) {}

  @Get("catalog")
  async getCatalog() {
    return { puppets: await this.puppets.listCatalog() };
  }

  @Get("s3")
  async listS3() {
    const files = await this.puppets.listS3Ids();
    return { files };
  }

  @Post()
  async create(
    @Body() body: { id?: string; description?: string; tags?: string[] },
  ) {
    const entry = await this.puppets.create(
      String(body?.id ?? ""),
      body?.description,
      body?.tags,
    );
    return { ok: true, puppet: entry };
  }

  @Post(":id/atlas")
  @UseInterceptors(
    FileInterceptor("file", { limits: { fileSize: PUPPETS_ATLAS_MAX_BYTES } }),
  )
  async uploadAtlas(
    @Param("id") id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file?.buffer) {
      throw new BadRequestException("File is required");
    }
    const result = await this.puppets.uploadAtlas(
      id,
      file.buffer,
      file.originalname,
    );
    return { ok: true, ...result };
  }

  @Get(":id/puppet")
  async getPuppet(@Param("id") id: string) {
    const puppet = await this.puppets.getPuppetJson(id);
    return { puppet };
  }

  @Put(":id/puppet")
  async putPuppet(@Param("id") id: string, @Body() body: unknown) {
    const result = await this.puppets.putPuppetJson(id, body);
    return { ok: true, ...result };
  }

  @Delete(":id")
  async remove(@Param("id") id: string) {
    const result = await this.puppets.remove(id);
    return { ok: true, ...result };
  }
}
