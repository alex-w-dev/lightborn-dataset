import {
  Alert,
  Box,
  Button,
  Checkbox,
  Collapse,
  Divider,
  FormControl,
  FormControlLabel,
  InputLabel,
  List,
  ListItemButton,
  ListItemText,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from "@mui/material";
import {
  SPRITE_CHARACTER_ANIMATION_HINT,
  SPRITE_CHARACTER_ANIMATION_SUGGESTIONS,
  buildSheetJson,
  normalizeHexColor,
  remapCanvasDynamicColor,
  rgbToHex,
  sheetToEditorState,
  updateAnimationParameters,
  type SpriteEditorAnimation,
  type SpriteEditorFrame,
  type SpriteSheetData,
} from "@l-fight/dataset";
import { spriteAtlasUrl } from "@l-fight/shared-ui/config/game-icons-cdn";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Link, useParams } from "react-router-dom";
import { detectPngRectangles } from "../sprites/detect-png-rectangles";
import ChangeAtlasColorDialog from "./ChangeAtlasColorDialog";
import { datasetAdminApi as adminApi } from "./datasetAdminApi";

/** Популярные team-цвета для Preview remap. */
const PREVIEW_REMAP_COLORS = [
  "#e53935",
  "#fb8c00",
  "#fdd835",
  "#43a047",
  "#1e88e5",
  "#8e24aa",
  "#ffffff",
] as const;

type DragMode =
  | { kind: "move"; startX: number; startY: number; ox: number; oy: number }
  | {
      kind: "resize";
      dir: string;
      startX: number;
      startY: number;
      ox: number;
      oy: number;
      ow: number;
      oh: number;
    }
  | {
      kind: "anchor";
      startX: number;
      startY: number;
      ox: number;
      oy: number;
    };

export default function AdminSpriteEditor() {
  const { id: idParam } = useParams();
  const id = decodeURIComponent(idParam ?? "");

  const [cacheBust, setCacheBust] = useState(0);
  const [atlasLocalUrl, setAtlasLocalUrl] = useState<string | null>(null);
  const [atlasW, setAtlasW] = useState(0);
  const [atlasH, setAtlasH] = useState(0);
  const [frames, setFrames] = useState<SpriteEditorFrame[]>([]);
  const [animations, setAnimations] = useState<SpriteEditorAnimation[]>([]);
  const [activeFrameName, setActiveFrameName] = useState<string | null>(null);
  const [activeAnimName, setActiveAnimName] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rawJson, setRawJson] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    severity: "success" | "error";
    text: string;
  } | null>(null);
  const [drag, setDrag] = useState<DragMode | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [sideTab, setSideTab] = useState<"frames" | "animations" | "color">(
    "frames",
  );
  const [dynamicColor, setDynamicColor] = useState<string | null>(null);
  const [previewTargetColor, setPreviewTargetColor] = useState<string>(
    PREVIEW_REMAP_COLORS[4]!,
  );
  const [eyedropper, setEyedropper] = useState(false);
  const [colorPreviewAnimName, setColorPreviewAnimName] = useState<
    string | null
  >(null);
  const [colorHelpOpen, setColorHelpOpen] = useState(false);
  const [changeColorOpen, setChangeColorOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const atlasViewportRef = useRef<HTMLDivElement | null>(null);
  const atlasImgRef = useRef<HTMLImageElement | null>(null);
  const atlasPixelsRef = useRef<ImageData | null>(null);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const animationsRef = useRef(animations);
  animationsRef.current = animations;
  const dynamicColorRef = useRef(dynamicColor);
  dynamicColorRef.current = dynamicColor;
  const atlasSrc = atlasLocalUrl ?? spriteAtlasUrl(id, cacheBust);

  // CORS-safe пиксели атласа для пипетки (display <img> без crossOrigin — tainted).
  useEffect(() => {
    let cancelled = false;
    atlasPixelsRef.current = null;
    if (!atlasSrc) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled || !img.naturalWidth) return;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        atlasPixelsRef.current = ctx.getImageData(
          0,
          0,
          canvas.width,
          canvas.height,
        );
      } catch {
        atlasPixelsRef.current = null;
      }
    };
    img.onerror = () => {
      atlasPixelsRef.current = null;
    };
    img.src = atlasSrc;
    return () => {
      cancelled = true;
    };
  }, [atlasSrc]);

  useEffect(() => {
    const el = atlasViewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const step = e.deltaY > 0 ? -0.25 : 0.25;
      setZoom((z) =>
        Math.min(8, Math.max(0.25, Math.round((z + step) * 100) / 100)),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const activeFrame = frames.find((f) => f.name === activeFrameName) ?? null;
  const activeAnim =
    animations.find((a) => a.name === activeAnimName) ?? null;
  const colorPreviewAnim =
    animations.find((a) => a.name === colorPreviewAnimName) ??
    animations[0] ??
    null;

  useEffect(() => {
    if (
      colorPreviewAnimName &&
      animations.some((a) => a.name === colorPreviewAnimName)
    ) {
      return;
    }
    setColorPreviewAnimName(animations[0]?.name ?? null);
  }, [animations, colorPreviewAnimName]);

  const syncRawFromState = useCallback(
    (
      nextFrames: SpriteEditorFrame[],
      nextAnims: SpriteEditorAnimation[],
      w: number,
      h: number,
      color: string | null = dynamicColorRef.current,
    ) => {
      const sheet = buildSheetJson({
        frames: nextFrames,
        animations: nextAnims,
        atlasFileName: "atlas.png",
        atlasWidth: w || 1,
        atlasHeight: h || 1,
        dynamicColor: color,
      });
      setRawJson(JSON.stringify(sheet, null, 2));
    },
    [],
  );

  const commitDynamicColor = (color: string | null) => {
    setDynamicColor(color);
    dynamicColorRef.current = color;
    syncRawFromState(
      framesRef.current,
      animationsRef.current,
      atlasW,
      atlasH,
      color,
    );
  };

  const applySheet = useCallback(
    (sheet: SpriteSheetData, w?: number, h?: number) => {
      const state = sheetToEditorState(sheet);
      const color = sheet.dynamicColor
        ? (normalizeHexColor(sheet.dynamicColor) ?? null)
        : null;
      setFrames(state.frames);
      setAnimations(state.animations);
      setDynamicColor(color);
      dynamicColorRef.current = color;
      setActiveFrameName(state.frames[0]?.name ?? null);
      setActiveAnimName(state.animations[0]?.name ?? null);
      setColorPreviewAnimName(state.animations[0]?.name ?? null);
      setEyedropper(false);
      // Размер атласа — только из реального PNG (onAtlasLoad), не из meta.size:
      // в старых sheet meta часто врёт и CSS растягивает картинку.
      if (w && h) {
        setAtlasW(w);
        setAtlasH(h);
        syncRawFromState(state.frames, state.animations, w, h, color);
      } else {
        syncRawFromState(
          state.frames,
          state.animations,
          sheet.meta.size.w || 1,
          sheet.meta.size.h || 1,
          color,
        );
      }
    },
    [syncRawFromState],
  );

  useEffect(() => {
    if (!id) return;
    setAtlasW(0);
    setAtlasH(0);
    setAtlasLocalUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    void (async () => {
      try {
        const { data } = await adminApi.getSpriteSheet(id);
        if (data.sheet) {
          applySheet(data.sheet as SpriteSheetData);
        } else {
          setFrames([]);
          setAnimations([]);
          setDynamicColor(null);
          dynamicColorRef.current = null;
          setRawJson(
            JSON.stringify(
              {
                frames: {},
                meta: { image: "atlas.png", size: { w: 1, h: 1 }, scale: "1" },
                animations: {},
              },
              null,
              2,
            ),
          );
        }
      } catch (err: unknown) {
        setBanner({
          severity: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  }, [id, applySheet]);

  const onAtlasLoad = (img: HTMLImageElement) => {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return;
    setAtlasW((prev) => (prev === w ? prev : w));
    setAtlasH((prev) => (prev === h ? prev : h));
    // meta.size в sheet подтягиваем к реальному PNG
    if (atlasW !== w || atlasH !== h) {
      syncRawFromState(framesRef.current, animationsRef.current, w, h);
    }
  };

  const commitEditor = (
    nextFrames: SpriteEditorFrame[],
    nextAnims: SpriteEditorAnimation[],
  ) => {
    const normalized = nextAnims.map((a) => {
      const copy = { ...a, frames: [...a.frames], anchor: { ...a.anchor } };
      updateAnimationParameters(copy, nextFrames);
      return copy;
    });
    setFrames(nextFrames);
    setAnimations(normalized);
    syncRawFromState(nextFrames, normalized, atlasW, atlasH);
  };

  const uploadAtlas = async (file: File) => {
    setBusy(true);
    setBanner(null);
    try {
      await adminApi.uploadSpriteAtlas(id, file);
      if (atlasLocalUrl) URL.revokeObjectURL(atlasLocalUrl);
      const local = URL.createObjectURL(file);
      setAtlasLocalUrl(local);
      setCacheBust(Date.now());
      setBanner({ severity: "success", text: "Atlas uploaded" });
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const runAutodetect = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const rects = await detectPngRectangles(atlasSrc);
      const nextFrames: SpriteEditorFrame[] = rects.map((r, i) => ({
        name: `frame_${i + 1}`,
        x: r.x,
        y: r.y,
        w: Math.max(1, r.w),
        h: Math.max(1, r.h),
        anchor: { x: Math.round(r.w / 2), y: Math.round(r.h / 2) },
      }));
      setFrames(nextFrames);
      setActiveFrameName(nextFrames[0]?.name ?? null);
      const nextAnims = animations.map((a) => {
        const copy = { ...a, frames: [...a.frames], anchor: { ...a.anchor } };
        updateAnimationParameters(copy, nextFrames);
        return copy;
      });
      setAnimations(nextAnims);
      syncRawFromState(nextFrames, nextAnims, atlasW, atlasH);
      setBanner({
        severity: "success",
        text: `Detected ${nextFrames.length} frames`,
      });
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const addFrame = () => {
    const name = `frame_${Date.now()}`;
    commitEditor(
      [
        ...frames,
        {
          name,
          x: 0,
          y: 0,
          w: 64,
          h: 64,
          anchor: { x: 32, y: 32 },
        },
      ],
      animations,
    );
    setActiveFrameName(name);
  };

  const removeActiveFrame = () => {
    if (!activeFrameName) return;
    const name = activeFrameName;
    commitEditor(
      frames.filter((f) => f.name !== name),
      animations.map((a) => ({
        ...a,
        frames: a.frames.filter((f) => f !== name),
      })),
    );
    setActiveFrameName(null);
  };

  const addAnimation = () => {
    const used = new Set(animations.map((a) => a.name));
    const name =
      SPRITE_CHARACTER_ANIMATION_SUGGESTIONS.find((n) => !used.has(n)) ??
      `Anim_${animations.length + 1}`;
    commitEditor(frames, [
      ...animations,
      { name, frames: [], w: 0, h: 0, anchor: { x: 0, y: 0 } },
    ]);
    setActiveAnimName(name);
    setSideTab("animations");
  };

  const removeActiveAnimation = () => {
    if (!activeAnimName) return;
    commitEditor(
      frames,
      animations.filter((a) => a.name !== activeAnimName),
    );
    setActiveAnimName(null);
  };

  const addFrameToActiveAnim = (frameName: string) => {
    if (!activeAnimName) return;
    commitEditor(
      frames,
      animations.map((a) =>
        a.name === activeAnimName && !a.frames.includes(frameName)
          ? { ...a, frames: [...a.frames, frameName] }
          : a,
      ),
    );
  };

  const removeFrameFromActiveAnim = (frameName: string) => {
    if (!activeAnimName) return;
    commitEditor(
      frames,
      animations.map((a) =>
        a.name === activeAnimName
          ? { ...a, frames: a.frames.filter((f) => f !== frameName) }
          : a,
      ),
    );
  };

  const saveSheet = async () => {
    setBusy(true);
    setBanner(null);
    try {
      // Редактор — источник истины (в т.ч. dynamicColor); rawJson может отставать.
      const sheet = buildSheetJson({
        frames,
        animations,
        atlasFileName: "atlas.png",
        atlasWidth: atlasW || 1,
        atlasHeight: atlasH || 1,
        dynamicColor: dynamicColorRef.current,
      });
      setRawJson(JSON.stringify(sheet, null, 2));
      const { data } = await adminApi.putSpriteSheet(id, sheet);
      setBanner({
        severity: "success",
        text: `Saved sheet (${data.animations.join(", ") || "no anims"}${
          sheet.dynamicColor ? `, color ${sheet.dynamicColor}` : ""
        })`,
      });
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const applyRawJson = () => {
    try {
      const sheet = JSON.parse(rawJson) as SpriteSheetData;
      applySheet(sheet);
      setBanner({ severity: "success", text: "Applied JSON to editor" });
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      if (!drag || !activeFrameName) return;
      const dx = (e.clientX - drag.startX) / zoom;
      const dy = (e.clientY - drag.startY) / zoom;
      setFrames((prev) => {
        const next = prev.map((f) => {
          if (f.name !== activeFrameName) return f;
          if (drag.kind === "move") {
            return {
              ...f,
              x: Math.round(drag.ox + dx),
              y: Math.round(drag.oy + dy),
            };
          }
          if (drag.kind === "anchor") {
            return {
              ...f,
              anchor: {
                x: Math.max(0, Math.min(f.w, Math.round(drag.ox + dx))),
                y: Math.max(0, Math.min(f.h, Math.round(drag.oy + dy))),
              },
            };
          }
          let { ox: x, oy: y } = drag;
          let w = drag.ow;
          let h = drag.oh;
          const dir = drag.dir;
          if (dir.includes("e")) w = Math.max(1, Math.round(drag.ow + dx));
          if (dir.includes("s")) h = Math.max(1, Math.round(drag.oh + dy));
          if (dir.includes("w")) {
            const nw = Math.max(1, Math.round(drag.ow - dx));
            x = Math.round(drag.ox + (drag.ow - nw));
            w = nw;
          }
          if (dir.includes("n")) {
            const nh = Math.max(1, Math.round(drag.oh - dy));
            y = Math.round(drag.oy + (drag.oh - nh));
            h = nh;
          }
          return {
            ...f,
            x,
            y,
            w,
            h,
            anchor: {
              x: Math.min(f.anchor.x, w),
              y: Math.min(f.anchor.y, h),
            },
          };
        });
        return next;
      });
    },
    [activeFrameName, drag, zoom],
  );

  useEffect(() => {
    if (!drag) return;
    const up = () => {
      setDrag(null);
      const nextFrames = framesRef.current;
      const nextAnims = animationsRef.current.map((a) => {
        const copy = { ...a, frames: [...a.frames], anchor: { ...a.anchor } };
        updateAnimationParameters(copy, nextFrames);
        return copy;
      });
      setAnimations(nextAnims);
      syncRawFromState(nextFrames, nextAnims, atlasW, atlasH);
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", up);
    };
  }, [drag, onPointerMove, atlasW, atlasH, syncRawFromState]);

  const startDrag = (
    frame: SpriteEditorFrame,
    mode: DragMode["kind"],
    e: ReactPointerEvent,
    dir?: string,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setActiveFrameName(frame.name);
    if (mode === "move") {
      setDrag({
        kind: "move",
        startX: e.clientX,
        startY: e.clientY,
        ox: frame.x,
        oy: frame.y,
      });
    } else if (mode === "anchor") {
      setDrag({
        kind: "anchor",
        startX: e.clientX,
        startY: e.clientY,
        ox: frame.anchor.x,
        oy: frame.anchor.y,
      });
    } else {
      setDrag({
        kind: "resize",
        dir: dir ?? "se",
        startX: e.clientX,
        startY: e.clientY,
        ox: frame.x,
        oy: frame.y,
        ow: frame.w,
        oh: frame.h,
      });
    }
  };

  if (!id) {
    return <Alert severity="error">Missing sprite id</Alert>;
  }

  const activeAnimFrameSet = useMemo(
    () => new Set(activeAnim?.frames ?? []),
    [activeAnim],
  );

  return (
    <Stack spacing={1.5} sx={{ minHeight: "calc(100vh - 120px)" }}>
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        justifyContent="space-between"
        flexWrap="wrap"
        useFlexGap
      >
        <Stack direction="row" spacing={1} alignItems="center">
          <Button component={Link} to="/sprites" size="small">
            ← sprites
          </Button>
          <Typography variant="h6" fontFamily="monospace">
            {id}
          </Typography>
          {atlasW > 0 && (
            <Typography variant="caption" color="text.secondary">
              {atlasW}×{atlasH} · {frames.length} frames · {animations.length} anim
            </Typography>
          )}
        </Stack>
        <Button
          variant="contained"
          disabled={busy}
          onClick={() => void saveSheet()}
        >
          Save sheet
        </Button>
      </Stack>

      {banner && (
        <Alert severity={banner.severity} onClose={() => setBanner(null)}>
          {banner.text}
        </Alert>
      )}

      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        flexWrap="wrap"
        useFlexGap
        sx={{
          py: 0.5,
          px: 1,
          borderRadius: 1,
          bgcolor: "action.hover",
        }}
      >
        <Button
          size="small"
          variant="outlined"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          Upload PNG
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void uploadAtlas(file);
          }}
        />
        <Button
          size="small"
          variant="outlined"
          disabled={busy || !atlasSrc}
          onClick={() => setChangeColorOpen(true)}
        >
          Change color
        </Button>
        <Button size="small" disabled={busy} onClick={() => void runAutodetect()}>
          Autodetect
        </Button>
        <Divider orientation="vertical" flexItem />
        <Button size="small" disabled={busy} onClick={addFrame}>
          + Frame
        </Button>
        <Button size="small" disabled={busy || !activeFrame} onClick={removeActiveFrame}>
          − Frame
        </Button>
        <Button size="small" disabled={busy} onClick={addAnimation}>
          + Anim
        </Button>
        <Button
          size="small"
          disabled={busy || !activeAnim}
          onClick={removeActiveAnimation}
        >
          − Anim
        </Button>
        <Divider orientation="vertical" flexItem />
        <Button
          size="small"
          disabled={zoom <= 0.25}
          onClick={() => setZoom((z) => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))}
        >
          −
        </Button>
        <Typography variant="body2" sx={{ minWidth: 52, textAlign: "center" }}>
          {Math.round(zoom * 100)}%
        </Typography>
        <Button
          size="small"
          onClick={() => setZoom((z) => Math.min(8, Math.round((z + 0.25) * 100) / 100))}
        >
          +
        </Button>
        <Button size="small" onClick={() => setZoom(1)}>
          100%
        </Button>
      </Stack>

      <Stack
        direction={{ xs: "column", md: "row" }}
        spacing={1.5}
        alignItems="stretch"
        sx={{ flex: 1, minHeight: 0 }}
      >
        <Paper
          ref={atlasViewportRef}
          sx={{
            p: 1,
            overflow: "auto",
            flex: "1 1 0",
            minWidth: 0,
            maxHeight: { xs: 420, md: "calc(100vh - 220px)" },
            bgcolor: "#141414",
            backgroundImage:
              "linear-gradient(45deg,#1c1c1c 25%,transparent 25%),linear-gradient(-45deg,#1c1c1c 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#1c1c1c 75%),linear-gradient(-45deg,transparent 75%,#1c1c1c 75%)",
            backgroundSize: "16px 16px",
            backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
          }}
        >
          <Box
            sx={{
              position: "relative",
              width: atlasW ? atlasW * zoom : "auto",
              height: atlasH ? atlasH * zoom : "auto",
              maxWidth: "none",
              flexShrink: 0,
              outline: eyedropper ? "2px solid #ff9800" : "none",
            }}
          >
            <Box
              component="img"
              src={atlasSrc}
              alt="atlas"
              crossOrigin="anonymous"
              ref={(el: HTMLImageElement | null) => {
                atlasImgRef.current = el;
                if (el?.complete && el.naturalWidth) onAtlasLoad(el);
              }}
              onLoad={(e) => onAtlasLoad(e.currentTarget)}
              sx={{
                display: "block",
                width: atlasW ? atlasW * zoom : "auto",
                height: atlasH ? atlasH * zoom : "auto",
                maxWidth: "none",
                imageRendering: "pixelated",
                pointerEvents: "none",
              }}
            />
            {frames.map((frame) => {
              const active = frame.name === activeFrameName;
              const inAnim = activeAnimFrameSet.has(frame.name);
              return (
                <Box
                  key={frame.name}
                  onPointerDown={(e) => {
                    if (eyedropper) return;
                    startDrag(frame, "move", e);
                  }}
                  sx={{
                    position: "absolute",
                    left: frame.x * zoom,
                    top: frame.y * zoom,
                    width: frame.w * zoom,
                    height: frame.h * zoom,
                    outline: active
                      ? "2px solid #338cf8"
                      : inAnim
                        ? "1px solid rgba(76,175,80,0.85)"
                        : "1px dashed rgba(255,255,255,0.35)",
                    boxSizing: "border-box",
                    cursor: "move",
                    pointerEvents: eyedropper ? "none" : "auto",
                    zIndex: active ? 2 : 1,
                  }}
                >
                  {active && (
                    <>
                      <Typography
                        variant="caption"
                        sx={{
                          position: "absolute",
                          top: -18,
                          left: 0,
                          color: "#fff",
                          bgcolor: "rgba(0,0,0,0.6)",
                          px: 0.5,
                          fontSize: 10,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {frame.name}
                      </Typography>
                      <Box
                        onPointerDown={(e) => startDrag(frame, "anchor", e)}
                        sx={{
                          position: "absolute",
                          left: frame.anchor.x * zoom - 6,
                          top: frame.anchor.y * zoom - 6,
                          width: 12,
                          height: 12,
                          bgcolor: "#ffeb3b",
                          border: "1px solid #000",
                          borderRadius: "50%",
                          cursor: "crosshair",
                          zIndex: 3,
                        }}
                      />
                      {(["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const).map(
                        (dir) => (
                          <Box
                            key={dir}
                            onPointerDown={(e) =>
                              startDrag(frame, "resize", e, dir)
                            }
                            sx={{
                              position: "absolute",
                              width: 10,
                              height: 10,
                              bgcolor: "#338cf8",
                              borderRadius: "50%",
                              ...resizeHandlePos(dir),
                              cursor: `${dir}-resize`,
                              zIndex: 3,
                            }}
                          />
                        ),
                      )}
                    </>
                  )}
                </Box>
              );
            })}
            {eyedropper && (
              <Box
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const img = atlasImgRef.current;
                  const pixels = atlasPixelsRef.current;
                  if (!img || !img.naturalWidth || !pixels) {
                    setBanner({
                      severity: "error",
                      text: "Пипетка: атлас ещё не готов (CORS/загрузка)",
                    });
                    return;
                  }
                  const rect = img.getBoundingClientRect();
                  if (rect.width <= 0 || rect.height <= 0) return;
                  const x = Math.floor(
                    ((e.clientX - rect.left) / rect.width) * pixels.width,
                  );
                  const y = Math.floor(
                    ((e.clientY - rect.top) / rect.height) * pixels.height,
                  );
                  if (
                    x < 0 ||
                    y < 0 ||
                    x >= pixels.width ||
                    y >= pixels.height
                  ) {
                    return;
                  }
                  const i = (y * pixels.width + x) * 4;
                  const a = pixels.data[i + 3] ?? 0;
                  if (a < 8) return;
                  commitDynamicColor(
                    rgbToHex(
                      pixels.data[i]!,
                      pixels.data[i + 1]!,
                      pixels.data[i + 2]!,
                    ),
                  );
                }}
                sx={{
                  position: "absolute",
                  inset: 0,
                  zIndex: 20,
                  cursor: "crosshair",
                }}
              />
            )}
          </Box>
        </Paper>

        <Paper
          sx={{
            width: { xs: "100%", md: 440 },
            flexShrink: 0,
            maxHeight: { md: "calc(100vh - 220px)" },
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            overflow: "hidden",
          }}
        >
          <Tabs
            value={sideTab}
            onChange={(_, v: "frames" | "animations" | "color") => {
              setSideTab(v);
              if (v !== "color") setEyedropper(false);
            }}
            variant="fullWidth"
            sx={{ borderBottom: 1, borderColor: "divider", minHeight: 40 }}
          >
            <Tab
              value="frames"
              label={`Frames (${frames.length})`}
              sx={{ minHeight: 40, textTransform: "none", px: 0.5 }}
            />
            <Tab
              value="animations"
              label={`Anims (${animations.length})`}
              sx={{ minHeight: 40, textTransform: "none", px: 0.5 }}
            />
            <Tab
              value="color"
              label={dynamicColor ? "Color ●" : "Color"}
              sx={{ minHeight: 40, textTransform: "none", px: 0.5 }}
            />
          </Tabs>

          {sideTab === "frames" ? (
            <Stack
              direction="row"
              spacing={0}
              sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
            >
              <List
                dense
                disablePadding
                sx={{
                  width: 168,
                  flexShrink: 0,
                  overflow: "auto",
                  borderRight: 1,
                  borderColor: "divider",
                  py: 0.5,
                }}
              >
                {frames.map((f) => (
                  <ListItemButton
                    key={f.name}
                    selected={f.name === activeFrameName}
                    onClick={() => setActiveFrameName(f.name)}
                    sx={{ py: 0.35, px: 1 }}
                  >
                    <ListItemText
                      primary={f.name}
                      secondary={`${f.w}×${f.h}`}
                      primaryTypographyProps={{
                        fontSize: 12,
                        fontFamily: "monospace",
                        noWrap: true,
                      }}
                      secondaryTypographyProps={{ fontSize: 10 }}
                    />
                  </ListItemButton>
                ))}
              </List>
              <Box sx={{ flex: 1, p: 1.5, overflow: "auto", minWidth: 0 }}>
                {activeFrame ? (
                  <Stack spacing={1}>
                    <Typography variant="subtitle2" fontFamily="monospace">
                      {activeFrame.name}
                    </Typography>
                    <TextField
                      size="small"
                      label="name"
                      value={activeFrame.name}
                      onChange={(e) => {
                        const oldName = activeFrame.name;
                        const val = e.target.value;
                        const nextFrames = frames.map((f) =>
                          f.name === oldName ? { ...f, name: val } : f,
                        );
                        const nextAnims = animations.map((a) => ({
                          ...a,
                          frames: a.frames.map((n) =>
                            n === oldName ? val : n,
                          ),
                        }));
                        commitEditor(nextFrames, nextAnims);
                        setActiveFrameName(val);
                      }}
                      fullWidth
                    />
                    {(
                      [
                        ["x", "y"],
                        ["w", "h"],
                      ] as const
                    ).map((pair) => (
                      <Stack
                        key={pair.join("-")}
                        direction="row"
                        spacing={0.75}
                      >
                        {pair.map((key) => (
                          <TextField
                            key={key}
                            size="small"
                            type="number"
                            label={key}
                            value={activeFrame[key]}
                            onChange={(e) => {
                              const val = Number(e.target.value) || 0;
                              const nextFrames = frames.map((f) =>
                                f.name === activeFrame.name
                                  ? { ...f, [key]: val }
                                  : f,
                              );
                              commitEditor(nextFrames, animations);
                            }}
                            sx={{ flex: 1 }}
                            inputProps={{ step: 1 }}
                          />
                        ))}
                      </Stack>
                    ))}
                    <Stack direction="row" spacing={0.75}>
                      {(["x", "y"] as const).map((axis) => (
                        <TextField
                          key={`anchor-${axis}`}
                          size="small"
                          type="number"
                          label={`anchor ${axis}`}
                          value={Math.round(activeFrame.anchor[axis])}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            const val = Number.isFinite(raw) ? raw : 0;
                            const nextFrames = frames.map((f) =>
                              f.name === activeFrame.name
                                ? {
                                    ...f,
                                    anchor: {
                                      ...f.anchor,
                                      [axis]: Math.max(
                                        0,
                                        Math.min(
                                          axis === "x" ? f.w : f.h,
                                          val,
                                        ),
                                      ),
                                    },
                                  }
                                : f,
                            );
                            commitEditor(nextFrames, animations);
                          }}
                          sx={{ flex: 1 }}
                          inputProps={{ step: 1 }}
                        />
                      ))}
                    </Stack>
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    Select a frame
                  </Typography>
                )}
              </Box>
            </Stack>
          ) : sideTab === "animations" ? (
            <Stack
              direction="row"
              spacing={0}
              sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
            >
              <List
                dense
                disablePadding
                sx={{
                  width: 140,
                  flexShrink: 0,
                  overflow: "auto",
                  borderRight: 1,
                  borderColor: "divider",
                  py: 0.5,
                }}
              >
                {animations.map((a) => (
                  <ListItemButton
                    key={a.name}
                    selected={a.name === activeAnimName}
                    onClick={() => setActiveAnimName(a.name)}
                    sx={{ py: 0.35, px: 1 }}
                  >
                    <ListItemText
                      primary={a.name}
                      secondary={`${a.frames.length} fr`}
                      primaryTypographyProps={{ fontSize: 12, noWrap: true }}
                      secondaryTypographyProps={{ fontSize: 10 }}
                    />
                  </ListItemButton>
                ))}
              </List>
              <Box sx={{ flex: 1, p: 1.5, overflow: "auto", minWidth: 0 }}>
                {activeAnim ? (
                  <Stack spacing={1}>
                    <AnimationPreview
                      atlasSrc={atlasSrc}
                      frames={frames}
                      animation={activeAnim}
                    />
                    <TextField
                      size="small"
                      label="name"
                      value={activeAnim.name}
                      helperText={SPRITE_CHARACTER_ANIMATION_HINT}
                      onChange={(e) => {
                        const name = e.target.value;
                        if (
                          name.trim() &&
                          animations.some(
                            (a) =>
                              a.name === name.trim() &&
                              a.name !== activeAnim.name,
                          )
                        ) {
                          setBanner({
                            severity: "error",
                            text: `Animation already exists: ${name.trim()}`,
                          });
                          return;
                        }
                        commitEditor(
                          frames,
                          animations.map((a) =>
                            a.name === activeAnim.name ? { ...a, name } : a,
                          ),
                        );
                        setActiveAnimName(name);
                      }}
                    />
                    <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                      {SPRITE_CHARACTER_ANIMATION_SUGGESTIONS.map((hint) => {
                        const taken = animations.some(
                          (a) =>
                            a.name === hint && a.name !== activeAnim.name,
                        );
                        return (
                          <Button
                            key={hint}
                            size="small"
                            variant={
                              activeAnim.name === hint
                                ? "contained"
                                : "outlined"
                            }
                            disabled={taken}
                            onClick={() => {
                              commitEditor(
                                frames,
                                animations.map((a) =>
                                  a.name === activeAnim.name
                                    ? { ...a, name: hint }
                                    : a,
                                ),
                              );
                              setActiveAnimName(hint);
                            }}
                            sx={{
                              textTransform: "none",
                              fontSize: 11,
                              py: 0.25,
                              minWidth: 0,
                            }}
                          >
                            {hint}
                          </Button>
                        );
                      })}
                    </Stack>
                    <Typography variant="caption" color="text.secondary">
                      Toggle frames in animation
                    </Typography>
                    <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                      {frames.map((f) => {
                        const inAnim = activeAnim.frames.includes(f.name);
                        return (
                          <Button
                            key={f.name}
                            size="small"
                            variant={inAnim ? "contained" : "outlined"}
                            color={inAnim ? "success" : "inherit"}
                            onClick={() =>
                              inAnim
                                ? removeFrameFromActiveAnim(f.name)
                                : addFrameToActiveAnim(f.name)
                            }
                            sx={{
                              textTransform: "none",
                              fontSize: 11,
                              py: 0.25,
                              minWidth: 0,
                            }}
                          >
                            {f.name.replace(/\.png$/i, "")}
                          </Button>
                        );
                      })}
                    </Stack>
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    Select an animation
                  </Typography>
                )}
              </Box>
            </Stack>
          ) : (
            <Box sx={{ flex: 1, p: 1.5, overflow: "auto", minWidth: 0 }}>
              <Stack spacing={1.5}>
                <FormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      checked={dynamicColor != null}
                      onChange={(e) => {
                        if (e.target.checked) {
                          commitDynamicColor(dynamicColor ?? "#cc2233");
                        } else {
                          commitDynamicColor(null);
                          setEyedropper(false);
                        }
                      }}
                    />
                  }
                  label="Dynamic color"
                />
                <Box>
                  <Button
                    size="small"
                    onClick={() => setColorHelpOpen((v) => !v)}
                    sx={{
                      textTransform: "none",
                      px: 0,
                      minWidth: 0,
                      fontSize: 12,
                      color: "text.secondary",
                    }}
                  >
                    {colorHelpOpen ? "▾ " : "▸ "}Ключ team-цвета / Pixi
                  </Button>
                  <Collapse in={colorHelpOpen}>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      component="div"
                      sx={{ mt: 0.5 }}
                    >
                      Ключ в атласе (`#rrggbb`). Пиксель-ключ → ровно цвет
                      команды; соседние оттенки (тени/блики) — со сдвигом
                      яркости; насыщенные «чужие» цвета не трогаем. Канон:{" "}
                      <Box component="span" fontFamily="monospace">
                        remapCanvasDynamicColor
                      </Box>{" "}
                      /{" "}
                      <Box component="span" fontFamily="monospace">
                        remapImageDataDynamicColor
                      </Box>
                      . Pixi: canvas →{" "}
                      <Box component="span" fontFamily="monospace">
                        Texture.from
                      </Box>{" "}
                      (или{" "}
                      <Box component="span" fontFamily="monospace">
                        SpriteSheet
                      </Box>{" "}
                      с пересобранным атласом); не{" "}
                      <Box component="span" fontFamily="monospace">
                        ColorMatrixFilter
                      </Box>
                      .
                    </Typography>
                  </Collapse>
                </Box>
                {dynamicColor != null && (
                  <>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Box
                        sx={{
                          width: 28,
                          height: 28,
                          borderRadius: 0.5,
                          bgcolor: dynamicColor,
                          border: "1px solid",
                          borderColor: "divider",
                          flexShrink: 0,
                        }}
                      />
                      <TextField
                        size="small"
                        label="source"
                        value={dynamicColor}
                        onChange={(e) => {
                          const v = e.target.value.trim();
                          if (normalizeHexColor(v)) commitDynamicColor(v);
                          else setDynamicColor(v.startsWith("#") ? v : `#${v}`);
                        }}
                        onBlur={() => {
                          const hex = normalizeHexColor(dynamicColor);
                          if (hex) commitDynamicColor(hex);
                          else commitDynamicColor("#cc2233");
                        }}
                        fullWidth
                        inputProps={{
                          style: { fontFamily: "monospace", fontSize: 13 },
                        }}
                      />
                      <Button
                        size="small"
                        variant={eyedropper ? "contained" : "outlined"}
                        color={eyedropper ? "warning" : "inherit"}
                        onClick={() => setEyedropper((v) => !v)}
                        sx={{ flexShrink: 0, minWidth: 0, px: 1 }}
                      >
                        ◎
                      </Button>
                    </Stack>
                    {eyedropper && (
                      <Alert severity="info" sx={{ py: 0 }}>
                        Кликни пиксель на атласе
                      </Alert>
                    )}
                    <Divider />
                    <Typography variant="subtitle2">Preview remap</Typography>
                    <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
                      {PREVIEW_REMAP_COLORS.map((hex) => {
                        const active =
                          previewTargetColor.toLowerCase() === hex.toLowerCase();
                        return (
                          <Box
                            key={hex}
                            component="button"
                            type="button"
                            title={hex}
                            onClick={() => setPreviewTargetColor(hex)}
                            sx={{
                              width: 28,
                              height: 28,
                              p: 0,
                              borderRadius: 0.5,
                              bgcolor: hex,
                              cursor: "pointer",
                              border: active ? "2px solid" : "1px solid",
                              borderColor: active ? "primary.main" : "divider",
                              outline: active
                                ? "2px solid"
                                : "1px solid transparent",
                              outlineColor: active
                                ? "primary.main"
                                : "transparent",
                              outlineOffset: 1,
                              boxShadow:
                                hex.toLowerCase() === "#ffffff"
                                  ? "inset 0 0 0 1px rgba(0,0,0,0.2)"
                                  : "none",
                            }}
                          />
                        );
                      })}
                    </Stack>
                    {animations.length > 0 ? (
                      <>
                        <FormControl size="small" fullWidth>
                          <InputLabel id="color-anim-label">animation</InputLabel>
                          <Select
                            labelId="color-anim-label"
                            label="animation"
                            value={colorPreviewAnim?.name ?? ""}
                            onChange={(e) =>
                              setColorPreviewAnimName(String(e.target.value))
                            }
                          >
                            {animations.map((a) => (
                              <MenuItem key={a.name} value={a.name}>
                                {a.name}
                              </MenuItem>
                            ))}
                          </Select>
                        </FormControl>
                        {colorPreviewAnim && (
                          <AnimationPreview
                            atlasSrc={atlasSrc}
                            frames={frames}
                            animation={colorPreviewAnim}
                            dynamicColor={
                              normalizeHexColor(dynamicColor) ?? dynamicColor
                            }
                            previewColor={
                              normalizeHexColor(previewTargetColor) ??
                              previewTargetColor
                            }
                          />
                        )}
                      </>
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        Нет анимаций — добавь на вкладке Anims
                      </Typography>
                    )}
                    <ColorRemapPreview
                      atlasSrc={atlasSrc}
                      sourceHex={
                        normalizeHexColor(dynamicColor) ?? dynamicColor
                      }
                      targetHex={
                        normalizeHexColor(previewTargetColor) ?? "#338cf8"
                      }
                    />
                  </>
                )}
              </Stack>
            </Box>
          )}
        </Paper>
      </Stack>

      <Paper sx={{ p: 1.5 }}>
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          sx={{ mb: showRawJson ? 1 : 0 }}
        >
          <Typography variant="subtitle2">sheet.json</Typography>
          <Stack direction="row" spacing={1}>
            <Button size="small" onClick={() => setShowRawJson((v) => !v)}>
              {showRawJson ? "Hide" : "Show"}
            </Button>
            {showRawJson && (
              <>
                <Button size="small" onClick={applyRawJson}>
                  Apply → editor
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  disabled={busy}
                  onClick={() => void saveSheet()}
                >
                  Save
                </Button>
              </>
            )}
          </Stack>
        </Stack>
        {showRawJson && (
          <TextField
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
            multiline
            minRows={10}
            fullWidth
            InputProps={{ sx: { fontFamily: "monospace", fontSize: 12 } }}
          />
        )}
      </Paper>

      <ChangeAtlasColorDialog
        open={changeColorOpen}
        onClose={() => setChangeColorOpen(false)}
        atlasSrc={atlasSrc}
        palette={PREVIEW_REMAP_COLORS}
        onSave={async (file) => {
          setBusy(true);
          setBanner(null);
          try {
            await adminApi.uploadSpriteAtlas(id, file);
            if (atlasLocalUrl) URL.revokeObjectURL(atlasLocalUrl);
            const local = URL.createObjectURL(file);
            setAtlasLocalUrl(local);
            setCacheBust(Date.now());
            setBanner({ severity: "success", text: "Atlas color updated" });
          } catch (err: unknown) {
            setBanner({
              severity: "error",
              text: err instanceof Error ? err.message : String(err),
            });
            throw err;
          } finally {
            setBusy(false);
          }
        }}
      />
    </Stack>
  );
}

function resizeHandlePos(dir: string): Record<string, string | number> {
  const pos: Record<string, string | number> = {};
  if (dir.includes("n")) pos.top = -5;
  if (dir.includes("s")) pos.bottom = -5;
  if (dir.includes("w")) pos.left = -5;
  if (dir.includes("e")) pos.right = -5;
  if (dir === "n" || dir === "s") {
    pos.left = "50%";
    pos.transform = "translateX(-50%)";
  }
  if (dir === "e" || dir === "w") {
    pos.top = "50%";
    pos.transform = "translateY(-50%)";
  }
  return pos;
}

function ColorRemapPreview(props: {
  atlasSrc: string;
  sourceHex: string;
  targetHex: string;
}) {
  const { atlasSrc, sourceHex, targetHex } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      const src = normalizeHexColor(sourceHex);
      const tgt = normalizeHexColor(targetHex);
      const out = canvasRef.current;
      if (!out || !src || !tgt || !img.naturalWidth) return;
      try {
        const remapped = remapCanvasDynamicColor(img, src, tgt);
        const maxW = 360;
        const scale = Math.min(1, maxW / remapped.width);
        const w = Math.max(1, Math.round(remapped.width * scale));
        const h = Math.max(1, Math.round(remapped.height * scale));
        out.width = w;
        out.height = h;
        const ctx = out.getContext("2d");
        if (!ctx) return;
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(remapped, 0, 0, w, h);
      } catch {
        /* invalid colors while typing */
      }
    };
    img.src = atlasSrc;
    return () => {
      cancelled = true;
    };
  }, [atlasSrc, sourceHex, targetHex]);

  return (
    <Box
      sx={{
        p: 1,
        bgcolor: "#111",
        borderRadius: 1,
        border: "1px solid",
        borderColor: "divider",
        overflow: "auto",
        maxHeight: 280,
        display: "flex",
        justifyContent: "center",
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ imageRendering: "pixelated", display: "block", maxWidth: "100%" }}
      />
    </Box>
  );
}

function AnimationPreview(props: {
  atlasSrc: string;
  frames: SpriteEditorFrame[];
  animation: SpriteEditorAnimation;
  dynamicColor?: string | null;
  previewColor?: string | null;
}) {
  const { atlasSrc, frames, animation, dynamicColor, previewColor } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const atlasRef = useRef<CanvasImageSource | null>(null);
  const atlasReady = useRef(false);
  const frameIndex = useRef(0);
  const [atlasEpoch, setAtlasEpoch] = useState(0);

  const ordered = useMemo(
    () =>
      animation.frames
        .map((name) => frames.find((f) => f.name === name))
        .filter((f): f is SpriteEditorFrame => !!f),
    [animation.frames, frames],
  );

  const sourceHex = dynamicColor ? normalizeHexColor(dynamicColor) : null;
  const targetHex = previewColor ? normalizeHexColor(previewColor) : null;
  const doRemap =
    !!sourceHex &&
    !!targetHex &&
    sourceHex.toLowerCase() !== targetHex.toLowerCase();

  useEffect(() => {
    let cancelled = false;
    atlasReady.current = false;
    atlasRef.current = null;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      try {
        if (doRemap && sourceHex && targetHex) {
          atlasRef.current = remapCanvasDynamicColor(
            img,
            sourceHex,
            targetHex,
          ) as CanvasImageSource;
        } else {
          atlasRef.current = img;
        }
      } catch {
        atlasRef.current = img;
      }
      atlasReady.current = true;
      setAtlasEpoch((n) => n + 1);
    };
    img.src = atlasSrc;
    return () => {
      cancelled = true;
    };
  }, [atlasSrc, doRemap, sourceHex, targetHex]);

  useEffect(() => {
    frameIndex.current = 0;
    let raf = 0;
    let last = 0;
    const scale = 2;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 100) return;
      last = t;
      const canvas = canvasRef.current;
      const img = atlasRef.current;
      if (!canvas || !img || !atlasReady.current || ordered.length === 0) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const w = Math.max(1, animation.w || ordered[0].w);
      const h = Math.max(1, animation.h || ordered[0].h);
      const cw = w * scale;
      const ch = h * scale;
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      const frame = ordered[frameIndex.current % ordered.length]!;
      frameIndex.current += 1;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, cw, ch);
      const ox = ((animation.anchor.x || 0) - frame.anchor.x) * scale;
      const oy = ((animation.anchor.y || 0) - frame.anchor.y) * scale;
      ctx.drawImage(
        img,
        frame.x,
        frame.y,
        frame.w,
        frame.h,
        ox,
        oy,
        frame.w * scale,
        frame.h * scale,
      );
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    animation.anchor.x,
    animation.anchor.y,
    animation.h,
    animation.w,
    ordered,
    atlasEpoch,
  ]);

  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        Preview
      </Typography>
      <Box
        sx={{
          mt: 0.5,
          p: 1.5,
          minHeight: 96,
          bgcolor: "#111",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 1,
          border: "1px solid",
          borderColor: "divider",
          overflow: "hidden",
        }}
      >
        <canvas ref={canvasRef} style={{ imageRendering: "pixelated", display: "block" }} />
      </Box>
    </Box>
  );
}
