import type { PuppetPartPose } from "@l-fight/dataset";

/** Отрисовка куска с optional Spine slot tint (multiply). */
export function drawPuppetPart(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  p: PuppetPartPose,
  tint: string | undefined,
): void {
  const w = p.frame.w;
  const h = p.frame.h;
  const dx = -p.pivot.x;
  const dy = -p.pivot.y;
  const tintNorm = tint?.trim().toLowerCase() ?? "";
  const isWhite =
    !tintNorm ||
    tintNorm === "#ffffff" ||
    tintNorm === "#ffffffff" ||
    tintNorm === "#fff";
  if (isWhite) {
    ctx.drawImage(source, p.frame.x, p.frame.y, w, h, dx, dy, w, h);
    return;
  }

  const hex = tintNorm.replace(/^#/, "");
  const rgb = hex.slice(0, 6);
  const alpha =
    hex.length >= 8 ? Math.max(0, Math.min(1, parseInt(hex.slice(6, 8), 16) / 255)) : 1;

  const off = document.createElement("canvas");
  off.width = Math.max(1, w);
  off.height = Math.max(1, h);
  const octx = off.getContext("2d");
  if (!octx) {
    ctx.drawImage(source, p.frame.x, p.frame.y, w, h, dx, dy, w, h);
    return;
  }
  octx.drawImage(source, p.frame.x, p.frame.y, w, h, 0, 0, w, h);
  octx.globalCompositeOperation = "multiply";
  octx.fillStyle = `#${rgb}`;
  octx.fillRect(0, 0, w, h);
  octx.globalCompositeOperation = "destination-in";
  octx.drawImage(source, p.frame.x, p.frame.y, w, h, 0, 0, w, h);

  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * alpha;
  ctx.drawImage(off, dx, dy);
  ctx.globalAlpha = prev;
}
