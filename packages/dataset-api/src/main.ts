import "reflect-metadata";
import { json, urlencoded } from "express";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  // puppet/spine imports: keyframe JSON can exceed Nest/Express default ~100kb
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.use(json({ limit: "8mb" }));
  app.use(urlencoded({ limit: "8mb", extended: true }));
  app.setGlobalPrefix("api");
  app.enableCors({ origin: true, credentials: true });
  const port = Number(process.env.PORT || process.env.DATASET_API_PORT || 3006);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`dataset api listening on ${port}`);
}

void bootstrap();
