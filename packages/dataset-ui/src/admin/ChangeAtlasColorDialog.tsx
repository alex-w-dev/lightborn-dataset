import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import {
  normalizeHexColor,
  remapImageDataDynamicColor,
  rgbToHex,
} from "@l-fight/dataset";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

type Point = { x: number; y: number };

type Props = {
  open: boolean;
  onClose: () => void;
  atlasSrc: string;
  palette: readonly string[];
  onSave: (file: File) => Promise<void>;
};

const SNAP_PX = 10;

function dist(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

/** Растеризация замкнутых полигонов в mask (1 = inside). */
function buildPolygonMask(
  width: number,
  height: number,
  polygons: Point[][],
): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (polygons.length === 0) return mask;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return mask;
  ctx.fillStyle = "#fff";
  for (const poly of polygons) {
    if (poly.length < 3) continue;
    ctx.beginPath();
    ctx.moveTo(poly[0]!.x, poly[0]!.y);
    for (let i = 1; i < poly.length; i++) {
      ctx.lineTo(poly[i]!.x, poly[i]!.y);
    }
    ctx.closePath();
    ctx.fill();
  }
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    if (data[i]! > 0) mask[p] = 1;
  }
  return mask;
}

export default function ChangeAtlasColorDialog({
  open,
  onClose,
  atlasSrc,
  palette,
  onSave,
}: Props) {
  const [imgReady, setImgReady] = useState(false);
  const [imgW, setImgW] = useState(0);
  const [imgH, setImgH] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [closedPolys, setClosedPolys] = useState<Point[][]>([]);
  const [draft, setDraft] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [mode, setMode] = useState<"draw" | "eyedropper">("draw");
  const [sourceHex, setSourceHex] = useState<string | null>(null);
  const [targetHex, setTargetHex] = useState<string>(palette[0] ?? "#1e88e5");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const origPixelsRef = useRef<ImageData | null>(null);
  const displayRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const draftRef = useRef<Point[]>([]);
  const modeRef = useRef(mode);
  draftRef.current = draft;
  modeRef.current = mode;

  const resetState = useCallback(() => {
    setClosedPolys([]);
    draftRef.current = [];
    setDraft([]);
    setCursor(null);
    setMode("draw");
    modeRef.current = "draw";
    setSourceHex(null);
    setTargetHex(palette[0] ?? "#1e88e5");
    setError(null);
    setBusy(false);
    setImgReady(false);
    origPixelsRef.current = null;
  }, [palette]);

  useEffect(() => {
    if (!open) return;
    resetState();
  }, [open, atlasSrc, resetState]);

  const toImageCoords = (
    e: ReactPointerEvent<HTMLCanvasElement>,
  ): Point | null => {
    const canvas = e.currentTarget;
    if (!canvas || !imgW || !imgH) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = ((e.clientX - rect.left) / rect.width) * imgW;
    const y = ((e.clientY - rect.top) / rect.height) * imgH;
    return {
      x: Math.max(0, Math.min(imgW, x)),
      y: Math.max(0, Math.min(imgH, y)),
    };
  };

  const paintDisplay = useCallback(() => {
    const canvas = displayRef.current;
    const orig = origPixelsRef.current;
    if (!canvas || !orig || !imgW || !imgH) return;
    canvas.width = imgW;
    canvas.height = imgH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const src = normalizeHexColor(sourceHex);
    const tgt = normalizeHexColor(targetHex);
    if (src && tgt && closedPolys.length > 0 && src !== tgt) {
      const copy = new ImageData(
        new Uint8ClampedArray(orig.data),
        orig.width,
        orig.height,
      );
      const mask = buildPolygonMask(imgW, imgH, closedPolys);
      remapImageDataDynamicColor(copy, src, tgt, { mask });
      ctx.putImageData(copy, 0, 0);
    } else {
      ctx.putImageData(orig, 0, 0);
    }
  }, [closedPolys, imgH, imgW, sourceHex, targetHex]);

  const paintOverlay = useCallback(() => {
    const canvas = overlayRef.current;
    if (!canvas || !imgW || !imgH) return;
    canvas.width = imgW;
    canvas.height = imgH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, imgW, imgH);

    const strokeClosed = (poly: Point[]) => {
      if (poly.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(poly[0]!.x, poly[0]!.y);
      for (let i = 1; i < poly.length; i++) {
        ctx.lineTo(poly[i]!.x, poly[i]!.y);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(33, 150, 243, 0.22)";
      ctx.fill();
      ctx.strokeStyle = "#2196f3";
      ctx.lineWidth = 1.5 / zoom;
      ctx.stroke();
    };

    for (const poly of closedPolys) strokeClosed(poly);

    if (draft.length > 0) {
      ctx.beginPath();
      ctx.moveTo(draft[0]!.x, draft[0]!.y);
      for (let i = 1; i < draft.length; i++) {
        ctx.lineTo(draft[i]!.x, draft[i]!.y);
      }
      if (cursor) ctx.lineTo(cursor.x, cursor.y);
      ctx.strokeStyle = "#ff9800";
      ctx.lineWidth = 1.5 / zoom;
      ctx.stroke();

      for (const p of draft) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3 / zoom, 0, Math.PI * 2);
        ctx.fillStyle = "#ff9800";
        ctx.fill();
      }

      if (draft.length >= 3 && cursor) {
        const first = draft[0]!;
        const snapScreen = SNAP_PX / zoom;
        if (dist(cursor, first) <= snapScreen) {
          ctx.beginPath();
          ctx.arc(first.x, first.y, 6 / zoom, 0, Math.PI * 2);
          ctx.strokeStyle = "#4caf50";
          ctx.lineWidth = 2 / zoom;
          ctx.stroke();
        }
      }
    }
  }, [closedPolys, cursor, draft, imgH, imgW, zoom]);

  useEffect(() => {
    paintDisplay();
  }, [paintDisplay]);

  useEffect(() => {
    paintOverlay();
  }, [paintOverlay]);

  const onImgLoad = () => {
    const img = imgRef.current;
    if (!img) return;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    setImgW(w);
    setImgH(h);
    try {
      const buf = document.createElement("canvas");
      buf.width = w;
      buf.height = h;
      const ctx = buf.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.drawImage(img, 0, 0);
      origPixelsRef.current = ctx.getImageData(0, 0, w, h);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Cannot read atlas pixels (CORS?)",
      );
      return;
    }
    const fit =
      typeof window !== "undefined"
        ? Math.min(1, (window.innerWidth * 0.7) / Math.max(1, w))
        : 1;
    setZoom(Math.max(0.25, Math.round(fit * 4) / 4));
    setImgReady(true);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (busy) return;
    const pt = toImageCoords(e);
    if (!pt) return;

    if (modeRef.current === "eyedropper") {
      const orig = origPixelsRef.current;
      if (!orig) return;
      const x = Math.min(imgW - 1, Math.max(0, Math.floor(pt.x)));
      const y = Math.min(imgH - 1, Math.max(0, Math.floor(pt.y)));
      const i = (y * imgW + x) * 4;
      const r = orig.data[i]!;
      const g = orig.data[i + 1]!;
      const b = orig.data[i + 2]!;
      const a = orig.data[i + 3]!;
      if (a === 0) return;
      setSourceHex(rgbToHex(r, g, b));
      setMode("draw");
      modeRef.current = "draw";
      return;
    }

    const current = draftRef.current;
    if (current.length >= 3) {
      const first = current[0]!;
      const snapImage = SNAP_PX / zoom;
      if (dist(pt, first) <= snapImage) {
        setClosedPolys((prev) => [...prev, current]);
        draftRef.current = [];
        setDraft([]);
        setCursor(null);
        return;
      }
    }
    const next = [...current, pt];
    draftRef.current = next;
    setDraft(next);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (mode !== "draw" || draft.length === 0) {
      setCursor(null);
      return;
    }
    setCursor(toImageCoords(e));
  };

  const undoLastPoint = () => {
    if (draftRef.current.length > 0) {
      const next = draftRef.current.slice(0, -1);
      draftRef.current = next;
      setDraft(next);
      return;
    }
    if (closedPolys.length > 0) {
      const last = closedPolys[closedPolys.length - 1]!;
      setClosedPolys((prev) => prev.slice(0, -1));
      draftRef.current = last;
      setDraft(last);
    }
  };

  const clearSelections = () => {
    setClosedPolys([]);
    draftRef.current = [];
    setDraft([]);
    setCursor(null);
  };

  const canSave =
    !busy &&
    imgReady &&
    closedPolys.length > 0 &&
    !!normalizeHexColor(sourceHex) &&
    !!normalizeHexColor(targetHex);

  const handleSave = async () => {
    const orig = origPixelsRef.current;
    const src = normalizeHexColor(sourceHex);
    const tgt = normalizeHexColor(targetHex);
    if (!orig || !src || !tgt || closedPolys.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const copy = new ImageData(
        new Uint8ClampedArray(orig.data),
        orig.width,
        orig.height,
      );
      const mask = buildPolygonMask(imgW, imgH, closedPolys);
      remapImageDataDynamicColor(copy, src, tgt, { mask });
      const out = document.createElement("canvas");
      out.width = imgW;
      out.height = imgH;
      const ctx = out.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.putImageData(copy, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) => {
        out.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("PNG encode failed"))),
          "image/png",
        );
      });
      const file = new File([blob], "atlas.png", { type: "image/png" });
      await onSave(file);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onClose}
      maxWidth="lg"
      fullWidth
    >
      <DialogTitle>Change color</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            <Button
              size="small"
              variant={mode === "draw" ? "contained" : "outlined"}
              disabled={busy}
              onClick={() => setMode("draw")}
            >
              Draw
            </Button>
            <Button
              size="small"
              variant={mode === "eyedropper" ? "contained" : "outlined"}
              color={mode === "eyedropper" ? "warning" : "inherit"}
              disabled={busy}
              onClick={() => setMode("eyedropper")}
            >
              ◎ Source
            </Button>
            <Button
              size="small"
              disabled={busy || (draft.length === 0 && closedPolys.length === 0)}
              onClick={undoLastPoint}
            >
              Undo point
            </Button>
            <Button
              size="small"
              disabled={busy || (draft.length === 0 && closedPolys.length === 0)}
              onClick={clearSelections}
            >
              Clear
            </Button>
            <Button
              size="small"
              disabled={busy || zoom <= 0.25}
              onClick={() => setZoom((z) => Math.max(0.25, z - 0.25))}
            >
              −
            </Button>
            <Typography
              variant="body2"
              sx={{ alignSelf: "center", minWidth: 48, textAlign: "center" }}
            >
              {Math.round(zoom * 100)}%
            </Typography>
            <Button
              size="small"
              disabled={busy || zoom >= 8}
              onClick={() => setZoom((z) => Math.min(8, z + 0.25))}
            >
              +
            </Button>
          </Stack>

          <Typography variant="body2" color="text.secondary">
            Кликай вершины полигона; замкни кликом по первой точке. Можно
            несколько зон. Пипеткой выбери source, палитрой — target.
          </Typography>

          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <Typography variant="body2">Source</Typography>
            <Box
              sx={{
                width: 28,
                height: 28,
                bgcolor: sourceHex ?? "transparent",
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 0.5,
              }}
            />
            <TextField
              size="small"
              value={sourceHex ?? ""}
              placeholder="#rrggbb"
              onChange={(e) => {
                const v = e.target.value.trim();
                const hex = normalizeHexColor(v);
                if (hex) setSourceHex(hex);
                else setSourceHex(v ? (v.startsWith("#") ? v : `#${v}`) : null);
              }}
              onBlur={() => {
                const hex = normalizeHexColor(sourceHex);
                setSourceHex(hex);
              }}
              sx={{ width: 110 }}
              inputProps={{ style: { fontFamily: "monospace", fontSize: 13 } }}
            />
            <Typography variant="body2">→ Target</Typography>
            <Box
              component="input"
              type="color"
              title="Настроить target"
              value={normalizeHexColor(targetHex) ?? palette[0] ?? "#1e88e5"}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const hex = normalizeHexColor(e.target.value);
                if (hex) setTargetHex(hex);
              }}
              sx={{
                width: 28,
                height: 28,
                p: 0,
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 0.5,
                bgcolor: "transparent",
                cursor: "pointer",
                flexShrink: 0,
                "&::-webkit-color-swatch-wrapper": { p: 0 },
                "&::-webkit-color-swatch": {
                  border: "none",
                  borderRadius: 0.5,
                },
              }}
            />
            <TextField
              size="small"
              value={targetHex}
              onChange={(e) => {
                const v = e.target.value.trim();
                const hex = normalizeHexColor(v);
                if (hex) setTargetHex(hex);
                else setTargetHex(v.startsWith("#") ? v : `#${v}`);
              }}
              onBlur={() => {
                const hex = normalizeHexColor(targetHex);
                setTargetHex(hex ?? palette[0] ?? "#1e88e5");
              }}
              sx={{ width: 110 }}
              inputProps={{ style: { fontFamily: "monospace", fontSize: 13 } }}
            />
            <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
              {palette.map((hex) => {
                const active =
                  normalizeHexColor(targetHex)?.toLowerCase() ===
                  hex.toLowerCase();
                return (
                  <Box
                    key={hex}
                    component="button"
                    type="button"
                    title={hex}
                    onClick={() => setTargetHex(hex)}
                    sx={{
                      width: 28,
                      height: 28,
                      p: 0,
                      borderRadius: 0.5,
                      bgcolor: hex,
                      cursor: "pointer",
                      border: active ? "2px solid" : "1px solid",
                      borderColor: active ? "primary.main" : "divider",
                      boxShadow:
                        hex.toLowerCase() === "#ffffff"
                          ? "inset 0 0 0 1px #ccc"
                          : "none",
                    }}
                  />
                );
              })}
            </Stack>
          </Stack>

          {mode === "eyedropper" && (
            <Alert severity="info" sx={{ py: 0 }}>
              Кликни пиксель на PNG — source color
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}

          <Box
            sx={{
              overflow: "auto",
              maxHeight: "60vh",
              border: "1px solid",
              borderColor: "divider",
              bgcolor: "#1a1a1a",
              position: "relative",
            }}
          >
            {/* Hidden loader for original pixels */}
            <Box
              component="img"
              ref={imgRef}
              src={atlasSrc}
              alt=""
              crossOrigin="anonymous"
              onLoad={onImgLoad}
              sx={{ display: "none" }}
            />
            {imgReady && (
              <Box
                sx={{
                  position: "relative",
                  width: imgW * zoom,
                  height: imgH * zoom,
                  imageRendering: "pixelated",
                }}
              >
                <Box
                  component="canvas"
                  ref={displayRef}
                  sx={{
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    imageRendering: "pixelated",
                  }}
                />
                <Box
                  component="canvas"
                  ref={overlayRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerLeave={() => setCursor(null)}
                  sx={{
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    cursor:
                      mode === "eyedropper" ? "crosshair" : "crosshair",
                    touchAction: "none",
                  }}
                />
              </Box>
            )}
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={!canSave}
          onClick={() => void handleSave()}
        >
          {busy ? "Saving…" : "Save"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
