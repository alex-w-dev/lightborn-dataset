import {
  Alert,
  Box,
  Button,
  Divider,
  List,
  ListItemButton,
  ListItemText,
  Paper,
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
import { datasetAdminApi as adminApi } from "./datasetAdminApi";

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
  const [sideTab, setSideTab] = useState<"frames" | "animations">("frames");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const atlasViewportRef = useRef<HTMLDivElement | null>(null);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const animationsRef = useRef(animations);
  animationsRef.current = animations;
  const atlasSrc = atlasLocalUrl ?? spriteAtlasUrl(id, cacheBust);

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

  const syncRawFromState = useCallback(
    (
      nextFrames: SpriteEditorFrame[],
      nextAnims: SpriteEditorAnimation[],
      w: number,
      h: number,
    ) => {
      const sheet = buildSheetJson({
        frames: nextFrames,
        animations: nextAnims,
        atlasFileName: "atlas.png",
        atlasWidth: w || 1,
        atlasHeight: h || 1,
      });
      setRawJson(JSON.stringify(sheet, null, 2));
    },
    [],
  );

  const applySheet = useCallback(
    (sheet: SpriteSheetData, w?: number, h?: number) => {
      const state = sheetToEditorState(sheet);
      setFrames(state.frames);
      setAnimations(state.animations);
      setActiveFrameName(state.frames[0]?.name ?? null);
      setActiveAnimName(state.animations[0]?.name ?? null);
      // Размер атласа — только из реального PNG (onAtlasLoad), не из meta.size:
      // в старых sheet meta часто врёт и CSS растягивает картинку.
      if (w && h) {
        setAtlasW(w);
        setAtlasH(h);
        syncRawFromState(state.frames, state.animations, w, h);
      } else {
        syncRawFromState(
          state.frames,
          state.animations,
          sheet.meta.size.w || 1,
          sheet.meta.size.h || 1,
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
      let sheet: unknown;
      try {
        sheet = JSON.parse(rawJson);
      } catch {
        sheet = buildSheetJson({
          frames,
          animations,
          atlasFileName: "atlas.png",
          atlasWidth: atlasW || 1,
          atlasHeight: atlasH || 1,
        });
      }
      const { data } = await adminApi.putSpriteSheet(id, sheet);
      setBanner({
        severity: "success",
        text: `Saved sheet (${data.animations.join(", ") || "no anims"})`,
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
            }}
          >
            <Box
              component="img"
              src={atlasSrc}
              alt="atlas"
              ref={(el: HTMLImageElement | null) => {
                if (el?.complete && el.naturalWidth) onAtlasLoad(el);
              }}
              onLoad={(e) => onAtlasLoad(e.currentTarget)}
              sx={{
                display: "block",
                width: atlasW ? atlasW * zoom : "auto",
                height: atlasH ? atlasH * zoom : "auto",
                maxWidth: "none",
                imageRendering: "pixelated",
              }}
            />
            {frames.map((frame) => {
              const active = frame.name === activeFrameName;
              const inAnim = activeAnimFrameSet.has(frame.name);
              return (
                <Box
                  key={frame.name}
                  onPointerDown={(e) => startDrag(frame, "move", e)}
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
            onChange={(_, v: "frames" | "animations") => setSideTab(v)}
            variant="fullWidth"
            sx={{ borderBottom: 1, borderColor: "divider", minHeight: 40 }}
          >
            <Tab
              value="frames"
              label={`Frames (${frames.length})`}
              sx={{ minHeight: 40, textTransform: "none" }}
            />
            <Tab
              value="animations"
              label={`Animations (${animations.length})`}
              sx={{ minHeight: 40, textTransform: "none" }}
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
          ) : (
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

function AnimationPreview(props: {
  atlasSrc: string;
  frames: SpriteEditorFrame[];
  animation: SpriteEditorAnimation;
}) {
  const { atlasSrc, frames, animation } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const frameIndex = useRef(0);

  const ordered = useMemo(
    () =>
      animation.frames
        .map((name) => frames.find((f) => f.name === name))
        .filter((f): f is SpriteEditorFrame => !!f),
    [animation.frames, frames],
  );

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = atlasSrc;
    imgRef.current = img;
  }, [atlasSrc]);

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
      const img = imgRef.current;
      if (!canvas || !img || !img.complete || ordered.length === 0) return;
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
  }, [animation.anchor.x, animation.anchor.y, animation.h, animation.w, ordered]);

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
