type DerotatePlan = {
  width: number;
  height: number;
  placements: Array<{
    src: { x: number; y: number; w: number; h: number; rotate: boolean };
    dst: { x: number; y: number; w: number; h: number };
  }>;
};

/** Unrotate packed Spine regions → PNG под кадры puppet. */
export async function bakeDerotatedAtlasFile(
  pngSource: Blob | ImageBitmapSource,
  derotatePlan: DerotatePlan,
): Promise<File> {
  const srcBitmap = await createImageBitmap(pngSource as ImageBitmapSource);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = derotatePlan.width;
    canvas.height = derotatePlan.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d unavailable");
    for (const p of derotatePlan.placements) {
      const { src, dst } = p;
      if (src.rotate) {
        const tmp = document.createElement("canvas");
        tmp.width = src.h;
        tmp.height = src.w;
        const tctx = tmp.getContext("2d");
        if (!tctx) throw new Error("tmp canvas 2d unavailable");
        tctx.translate(src.h, 0);
        tctx.rotate(Math.PI / 2);
        tctx.drawImage(
          srcBitmap,
          src.x,
          src.y,
          src.w,
          src.h,
          0,
          0,
          src.w,
          src.h,
        );
        ctx.drawImage(tmp, dst.x, dst.y);
      } else {
        ctx.drawImage(
          srcBitmap,
          src.x,
          src.y,
          src.w,
          src.h,
          dst.x,
          dst.y,
          dst.w,
          dst.h,
        );
      }
    }
    const bakedBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
        "image/png",
      );
    });
    return new File([bakedBlob], "atlas.png", { type: "image/png" });
  } finally {
    srcBitmap.close();
  }
}
