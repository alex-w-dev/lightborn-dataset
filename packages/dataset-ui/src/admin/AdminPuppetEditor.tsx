import {
  Alert,
  Box,
  Button,
  Checkbox,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  PUPPET_ANIMATION_SUGGESTIONS,
  buildPuppetJson,
  normalizeHexColor,
  parsePuppetData,
  remapCanvasDynamicColor,
  resolvePuppetView,
  samplePuppetPose,
  type PuppetAnimationData,
  type PuppetData,
  type PuppetKeyframe,
  type PuppetPartData,
  type PuppetViewRect,
} from "@l-fight/dataset";
import { puppetAtlasUrl } from "@l-fight/shared-ui/config/game-icons-cdn";
import { detectPngRectangles } from "../sprites/detect-png-rectangles";
import ChangeAtlasColorDialog from "./ChangeAtlasColorDialog";
import { datasetAdminApi as adminApi } from "./datasetAdminApi";
import { drawPuppetPart } from "./puppet-draw";

const TEAM_PREVIEW_COLORS = [
  "#e53935",
  "#fb8c00",
  "#fdd835",
  "#43a047",
  "#00acc1",
  "#1e88e5",
  "#8e24aa",
  "#ec407a",
  "#ffffff",
  "#6d4c41",
] as const;

type SideTab = "parts" | "animations" | "color";

export default function AdminPuppetEditor() {
  const { id: idParam } = useParams();
  const id = String(idParam ?? "").trim();

  const [atlasSrc, setAtlasSrc] = useState("");
  const [atlasW, setAtlasW] = useState(0);
  const [atlasH, setAtlasH] = useState(0);
  const [view, setView] = useState<PuppetViewRect | null>(null);
  const [parts, setParts] = useState<Record<string, PuppetPartData>>({});
  const [animations, setAnimations] = useState<
    Record<string, PuppetAnimationData>
  >({});
  const [dynamicColor, setDynamicColor] = useState<string | null>(null);
  const [selectedPart, setSelectedPart] = useState<string | null>(null);
  const [selectedAnim, setSelectedAnim] = useState<string>("Idle");
  const [selectedKeyIndex, setSelectedKeyIndex] = useState(0);
  const [sideTab, setSideTab] = useState<SideTab>("parts");
  const [previewTeam, setPreviewTeam] = useState("#1e88e5");
  const [colorPreviewAnim, setColorPreviewAnim] = useState("Idle");
  const [eyedropper, setEyedropper] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    severity: "success" | "error";
    text: string;
  } | null>(null);
  const [cacheBust, setCacheBust] = useState(Date.now());
  const [zoom, setZoom] = useState(1);
  const [changeColorOpen, setChangeColorOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const atlasViewportRef = useRef<HTMLDivElement>(null);

  const atlasCanvasRef = useRef<HTMLCanvasElement>(null);
  const dynamicColorRef = useRef(dynamicColor);
  dynamicColorRef.current = dynamicColor;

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

  const partNames = useMemo(
    () => Object.keys(parts).sort((a, b) => a.localeCompare(b, "en")),
    [parts],
  );
  const animNames = useMemo(
    () => Object.keys(animations).sort((a, b) => a.localeCompare(b, "en")),
    [animations],
  );

  const puppetData = useMemo((): PuppetData | null => {
    if (atlasW <= 0 || atlasH <= 0) return null;
    try {
      return buildPuppetJson({
        parts,
        animations,
        atlasFileName: "atlas.png",
        atlasWidth: atlasW,
        atlasHeight: atlasH,
        dynamicColor: dynamicColorRef.current,
        view,
      });
    } catch {
      return {
        meta: {
          image: "atlas.png",
          size: { w: atlasW, h: atlasH },
          scale: "1",
          ...(view ? { view } : {}),
        },
        parts,
        animations,
        dynamicColor: dynamicColor ?? undefined,
      };
    }
  }, [parts, animations, atlasW, atlasH, dynamicColor, view]);

  const load = useCallback(async () => {
    if (!id) return;
    setBusy(true);
    setBanner(null);
    try {
      const { data } = await adminApi.getPuppetJson(id);
      const src = puppetAtlasUrl(id, cacheBust);
      setAtlasSrc(src);
      if (data.puppet) {
        const parsed = parsePuppetData(data.puppet);
        setParts(parsed.parts);
        setAnimations(parsed.animations);
        setView(parsed.meta.view ?? null);
        setDynamicColor(parsed.dynamicColor ?? null);
        dynamicColorRef.current = parsed.dynamicColor ?? null;
        const firstPart = Object.keys(parsed.parts)[0] ?? null;
        setSelectedPart(firstPart);
        const firstAnim =
          parsed.animations.Idle
            ? "Idle"
            : (Object.keys(parsed.animations)[0] ?? "Idle");
        setSelectedAnim(firstAnim);
        setColorPreviewAnim(firstAnim);
        if (parsed.meta.size.w) setAtlasW(parsed.meta.size.w);
        if (parsed.meta.size.h) setAtlasH(parsed.meta.size.h);
      } else {
        setParts({});
        setAnimations({});
        setView(null);
        setDynamicColor(null);
      }
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        if (img.naturalWidth) {
          setAtlasW(img.naturalWidth);
          setAtlasH(img.naturalHeight);
        }
      };
      img.src = src;
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [id, cacheBust]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (
      colorPreviewAnim &&
      animations[colorPreviewAnim]
    ) {
      return;
    }
    const fallback =
      animations.Idle
        ? "Idle"
        : (Object.keys(animations)[0] ?? "Idle");
    setColorPreviewAnim(fallback);
  }, [animations, colorPreviewAnim]);

  const replaceAtlasPixels = async (file: File) => {
    setBusy(true);
    setBanner(null);
    try {
      await adminApi.uploadPuppetAtlas(id, file);
      const bust = Date.now();
      setCacheBust(bust);
      setAtlasSrc(puppetAtlasUrl(id, bust));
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
  };

  const uploadAtlas = async (file: File) => {
    setBusy(true);
    setBanner(null);
    try {
      await adminApi.uploadPuppetAtlas(id, file);
      const bust = Date.now();
      setCacheBust(bust);
      const url = URL.createObjectURL(file);
      const rects = await detectPngRectangles(url);
      URL.revokeObjectURL(url);
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("bad image"));
        img.src = objectUrl;
      });
      URL.revokeObjectURL(objectUrl);
      setAtlasW(img.naturalWidth);
      setAtlasH(img.naturalHeight);
      setAtlasSrc(puppetAtlasUrl(id, bust));

      const next: Record<string, PuppetPartData> = {};
      rects.forEach((r, i) => {
        const name = `part_${i}`;
        next[name] = {
          frame: { x: r.x, y: r.y, w: r.w, h: r.h },
          pivot: { x: Math.round(r.w / 2), y: Math.round(r.h / 2) },
          parent: i === 0 ? null : "part_0",
          z: i,
        };
      });
      setParts(next);
      setSelectedPart(Object.keys(next)[0] ?? null);
      if (!animations.Idle) {
        setAnimations((prev) => ({
          ...prev,
          Idle: { duration: 1, loop: true, keys: [{ t: 0, parts: {} }] },
        }));
      }
      setBanner({
        severity: "success",
        text: `Atlas uploaded, detected ${rects.length} parts`,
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

  const save = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const data = buildPuppetJson({
        parts,
        animations,
        atlasFileName: "atlas.png",
        atlasWidth: Math.max(1, atlasW),
        atlasHeight: Math.max(1, atlasH),
        dynamicColor: dynamicColorRef.current,
        view,
      });
      const { data: res } = await adminApi.putPuppetJson(id, data);
      setBanner({
        severity: "success",
        text: `Saved (${res.animations.join(", ") || "no anims"})${
          data.dynamicColor ? `, color ${data.dynamicColor}` : ""
        }`,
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

  const commitDynamicColor = (color: string | null) => {
    setDynamicColor(color);
    dynamicColorRef.current = color;
  };

  const addAnimation = () => {
    const name =
      PUPPET_ANIMATION_SUGGESTIONS.find((s) => !animations[s]) ??
      `Anim_${animNames.length + 1}`;
    setAnimations((prev) => ({
      ...prev,
      [name]: { duration: 1, loop: true, keys: [{ t: 0, parts: {} }] },
    }));
    setSelectedAnim(name);
    setSelectedKeyIndex(0);
    setSideTab("animations");
  };

  const removeAnimation = () => {
    if (!selectedAnim || !animations[selectedAnim]) return;
    setAnimations((prev) => {
      const next = { ...prev };
      delete next[selectedAnim];
      return next;
    });
    const rest = animNames.filter((n) => n !== selectedAnim);
    setSelectedAnim(rest[0] ?? "Idle");
    setSelectedKeyIndex(0);
  };

  // Atlas + overlays (original pixels; remap только в side-preview)
  useEffect(() => {
    const canvas = atlasCanvasRef.current;
    if (!canvas || !atlasSrc) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      if (sideTab === "parts") {
        for (const [name, part] of Object.entries(parts)) {
          const sel = name === selectedPart;
          ctx.strokeStyle = sel ? "#ffeb3b" : "rgba(51,140,248,0.8)";
          ctx.lineWidth = sel ? 2 : 1;
          ctx.strokeRect(
            part.frame.x,
            part.frame.y,
            part.frame.w,
            part.frame.h,
          );
          ctx.fillStyle = sel ? "#ffeb3b" : "#338cf8";
          ctx.beginPath();
          ctx.arc(
            part.frame.x + part.pivot.x,
            part.frame.y + part.pivot.y,
            2,
            0,
            Math.PI * 2,
          );
          ctx.fill();
          if (sel) {
            ctx.fillStyle = "rgba(0,0,0,0.55)";
            ctx.fillRect(part.frame.x, Math.max(0, part.frame.y - 14), 80, 12);
            ctx.fillStyle = "#fff";
            ctx.font = "10px monospace";
            ctx.fillText(name, part.frame.x + 2, Math.max(10, part.frame.y - 4));
          }
        }
      }
    };
    img.src = atlasSrc;
  }, [atlasSrc, parts, selectedPart, sideTab]);

  const onAtlasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = atlasCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = Math.floor((e.clientX - rect.left) * scaleX);
    const y = Math.floor((e.clientY - rect.top) * scaleY);

    if (eyedropper && sideTab === "color") {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const pixel = ctx.getImageData(x, y, 1, 1).data;
      const hex = `#${[pixel[0], pixel[1], pixel[2]]
        .map((n) => n!.toString(16).padStart(2, "0"))
        .join("")}`;
      commitDynamicColor(hex);
      setEyedropper(false);
      return;
    }

    if (sideTab !== "parts") return;
    let hit: string | null = null;
    for (const [name, part] of Object.entries(parts)) {
      if (
        x >= part.frame.x &&
        x < part.frame.x + part.frame.w &&
        y >= part.frame.y &&
        y < part.frame.y + part.frame.h
      ) {
        hit = name;
      }
    }
    if (hit) setSelectedPart(hit);
  };

  const selectedPartData = selectedPart ? parts[selectedPart] : null;
  const selectedAnimData = animations[selectedAnim];
  const selectedKey: PuppetKeyframe | undefined =
    selectedAnimData?.keys[selectedKeyIndex];

  const updateSelectedPart = (patch: Partial<PuppetPartData>) => {
    if (!selectedPart || !selectedPartData) return;
    setParts((prev) => ({
      ...prev,
      [selectedPart]: { ...selectedPartData, ...patch },
    }));
  };

  const renameSelectedPart = (nextName: string) => {
    if (!selectedPart || !nextName || nextName === selectedPart) return;
    if (parts[nextName]) {
      setBanner({ severity: "error", text: `Part exists: ${nextName}` });
      return;
    }
    setParts((prev) => {
      const next: Record<string, PuppetPartData> = {};
      for (const [name, part] of Object.entries(prev)) {
        const renamed =
          part.parent === selectedPart
            ? { ...part, parent: nextName }
            : part;
        if (name === selectedPart) next[nextName] = renamed;
        else next[name] = renamed;
      }
      return next;
    });
    setAnimations((prev) => {
      const next: Record<string, PuppetAnimationData> = {};
      for (const [an, anim] of Object.entries(prev)) {
        next[an] = {
          ...anim,
          keys: anim.keys.map((k) => {
            const partsMap = { ...k.parts };
            if (partsMap[selectedPart]) {
              partsMap[nextName] = partsMap[selectedPart]!;
              delete partsMap[selectedPart];
            }
            return { ...k, parts: partsMap };
          }),
        };
      }
      return next;
    });
    setSelectedPart(nextName);
  };

  const renameSelectedAnim = (nextName: string) => {
    const name = nextName.trim();
    if (!selectedAnim || !name || name === selectedAnim) return;
    if (animations[name]) {
      setBanner({
        severity: "error",
        text: `Animation already exists: ${name}`,
      });
      return;
    }
    setAnimations((prev) => {
      const next: Record<string, PuppetAnimationData> = {};
      for (const [an, anim] of Object.entries(prev)) {
        next[an === selectedAnim ? name : an] = anim;
      }
      return next;
    });
    setSelectedAnim(name);
    if (colorPreviewAnim === selectedAnim) setColorPreviewAnim(name);
  };

  if (!id) {
    return <Alert severity="error">Missing puppet id</Alert>;
  }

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
          <Button component={Link} to="/puppets" size="small">
            ← puppets
          </Button>
          <Typography variant="h6" fontFamily="monospace">
            {id}
          </Typography>
          {atlasW > 0 && (
            <Typography variant="caption" color="text.secondary">
              {atlasW}×{atlasH} · {partNames.length} parts · {animNames.length}{" "}
              anim
            </Typography>
          )}
        </Stack>
        <Button
          variant="contained"
          disabled={busy}
          onClick={() => void save()}
        >
          Save puppet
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
        <Divider orientation="vertical" flexItem />
        <Button size="small" disabled={busy} onClick={addAnimation}>
          + Anim
        </Button>
        <Button
          size="small"
          disabled={busy || !selectedAnimData}
          onClick={removeAnimation}
        >
          − Anim
        </Button>
        <Divider orientation="vertical" flexItem />
        <Button
          size="small"
          disabled={zoom <= 0.25}
          onClick={() =>
            setZoom((z) => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))
          }
        >
          −
        </Button>
        <Typography variant="body2" sx={{ minWidth: 52, textAlign: "center" }}>
          {Math.round(zoom * 100)}%
        </Typography>
        <Button
          size="small"
          onClick={() =>
            setZoom((z) => Math.min(8, Math.round((z + 0.25) * 100) / 100))
          }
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
            outline: eyedropper ? "2px solid #ff9800" : "none",
          }}
        >
          {atlasSrc ? (
            <Box
              sx={{
                width: atlasW ? atlasW * zoom : "auto",
                height: atlasH ? atlasH * zoom : "auto",
                maxWidth: "none",
                flexShrink: 0,
              }}
            >
              <canvas
                ref={atlasCanvasRef}
                onClick={onAtlasClick}
                style={{
                  display: "block",
                  width: atlasW ? atlasW * zoom : undefined,
                  height: atlasH ? atlasH * zoom : undefined,
                  maxWidth: "none",
                  cursor: eyedropper
                    ? "crosshair"
                    : sideTab === "parts"
                      ? "pointer"
                      : "default",
                  imageRendering: "pixelated",
                }}
              />
            </Box>
          ) : (
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ p: 2 }}
            >
              Upload atlas PNG
            </Typography>
          )}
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
            onChange={(_, v: SideTab) => {
              setSideTab(v);
              if (v !== "color") setEyedropper(false);
            }}
            variant="fullWidth"
            sx={{ borderBottom: 1, borderColor: "divider", minHeight: 40 }}
          >
            <Tab
              value="parts"
              label={`Parts (${partNames.length})`}
              sx={{ minHeight: 40, textTransform: "none", px: 0.5 }}
            />
            <Tab
              value="animations"
              label={`Anims (${animNames.length})`}
              sx={{ minHeight: 40, textTransform: "none", px: 0.5 }}
            />
            <Tab
              value="color"
              label={dynamicColor ? "Color ●" : "Color"}
              sx={{ minHeight: 40, textTransform: "none", px: 0.5 }}
            />
          </Tabs>

          {sideTab === "parts" ? (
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
                {partNames.map((n) => (
                  <ListItemButton
                    key={n}
                    selected={n === selectedPart}
                    onClick={() => setSelectedPart(n)}
                    sx={{ py: 0.35, px: 1 }}
                  >
                    <ListItemText
                      primary={n}
                      secondary={`${parts[n]!.frame.w}×${parts[n]!.frame.h}`}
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
                {selectedPartData && selectedPart ? (
                  <Stack spacing={1}>
                    <Typography variant="subtitle2" fontFamily="monospace">
                      {selectedPart}
                    </Typography>
                    <TextField
                      size="small"
                      label="name"
                      defaultValue={selectedPart}
                      key={selectedPart}
                      onBlur={(e) =>
                        renameSelectedPart(e.target.value.trim())
                      }
                      fullWidth
                    />
                    <TextField
                      select
                      size="small"
                      label="parent"
                      value={selectedPartData.parent ?? ""}
                      onChange={(e) =>
                        updateSelectedPart({
                          parent: e.target.value ? e.target.value : null,
                        })
                      }
                      fullWidth
                    >
                      <MenuItem value="">(root)</MenuItem>
                      {partNames
                        .filter((n) => n !== selectedPart)
                        .map((n) => (
                          <MenuItem key={n} value={n}>
                            {n}
                          </MenuItem>
                        ))}
                    </TextField>
                    <Stack direction="row" spacing={0.75}>
                      <TextField
                        size="small"
                        type="number"
                        label="pivot X"
                        value={selectedPartData.pivot.x}
                        onChange={(e) =>
                          updateSelectedPart({
                            pivot: {
                              ...selectedPartData.pivot,
                              x: Number(e.target.value) || 0,
                            },
                          })
                        }
                        sx={{ flex: 1 }}
                      />
                      <TextField
                        size="small"
                        type="number"
                        label="pivot Y"
                        value={selectedPartData.pivot.y}
                        onChange={(e) =>
                          updateSelectedPart({
                            pivot: {
                              ...selectedPartData.pivot,
                              y: Number(e.target.value) || 0,
                            },
                          })
                        }
                        sx={{ flex: 1 }}
                      />
                    </Stack>
                    <TextField
                      size="small"
                      type="number"
                      label="z"
                      value={selectedPartData.z}
                      onChange={(e) =>
                        updateSelectedPart({
                          z: Number(e.target.value) || 0,
                        })
                      }
                      fullWidth
                    />
                    <Typography variant="caption" color="text.secondary">
                      frame {selectedPartData.frame.w}×
                      {selectedPartData.frame.h} @ {selectedPartData.frame.x},
                      {selectedPartData.frame.y}
                    </Typography>
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    Select a part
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
                {animNames.map((n) => (
                  <ListItemButton
                    key={n}
                    selected={n === selectedAnim}
                    onClick={() => {
                      setSelectedAnim(n);
                      setSelectedKeyIndex(0);
                    }}
                    sx={{ py: 0.35, px: 1 }}
                  >
                    <ListItemText
                      primary={n}
                      secondary={`${animations[n]!.keys.length} keys`}
                      primaryTypographyProps={{ fontSize: 12, noWrap: true }}
                      secondaryTypographyProps={{ fontSize: 10 }}
                    />
                  </ListItemButton>
                ))}
              </List>
              <Box sx={{ flex: 1, p: 1.5, overflow: "auto", minWidth: 0 }}>
                {selectedAnimData ? (
                  <Stack spacing={1}>
                    <PuppetPlayPreview
                      atlasSrc={atlasSrc}
                      puppet={puppetData}
                      animName={selectedAnim}
                      playing={playing}
                      dynamicColor={null}
                      previewColor={null}
                      size={200}
                    />
                    <FormControlLabel
                      control={
                        <Checkbox
                          size="small"
                          checked={playing}
                          onChange={(e) => setPlaying(e.target.checked)}
                        />
                      }
                      label="play"
                    />
                    <TextField
                      size="small"
                      label="name"
                      value={selectedAnim}
                      onChange={(e) => renameSelectedAnim(e.target.value)}
                      fullWidth
                    />
                    <Stack
                      direction="row"
                      spacing={0.5}
                      flexWrap="wrap"
                      useFlexGap
                    >
                      {PUPPET_ANIMATION_SUGGESTIONS.map((hint) => {
                        const taken =
                          !!animations[hint] && hint !== selectedAnim;
                        return (
                          <Button
                            key={hint}
                            size="small"
                            variant={
                              selectedAnim === hint ? "contained" : "outlined"
                            }
                            disabled={taken}
                            onClick={() => renameSelectedAnim(hint)}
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
                    <Stack direction="row" spacing={0.75}>
                      <TextField
                        size="small"
                        type="number"
                        label="duration"
                        value={selectedAnimData.duration}
                        onChange={(e) => {
                          const duration = Math.max(
                            0.05,
                            Number(e.target.value) || 1,
                          );
                          setAnimations((prev) => ({
                            ...prev,
                            [selectedAnim]: {
                              ...selectedAnimData,
                              duration,
                            },
                          }));
                        }}
                        sx={{ flex: 1 }}
                      />
                      <FormControlLabel
                        control={
                          <Checkbox
                            size="small"
                            checked={selectedAnimData.loop}
                            onChange={(e) =>
                              setAnimations((prev) => ({
                                ...prev,
                                [selectedAnim]: {
                                  ...selectedAnimData,
                                  loop: e.target.checked,
                                },
                              }))
                            }
                          />
                        }
                        label="loop"
                      />
                    </Stack>
                    <Typography variant="caption" color="text.secondary">
                      Keyframe · part «{selectedPart ?? "—"}»
                    </Typography>
                    <Stack direction="row" spacing={0.5} alignItems="center">
                      <TextField
                        select
                        size="small"
                        label="key"
                        value={String(selectedKeyIndex)}
                        onChange={(e) =>
                          setSelectedKeyIndex(Number(e.target.value) || 0)
                        }
                        sx={{ flex: 1 }}
                      >
                        {selectedAnimData.keys.map((k, i) => (
                          <MenuItem key={i} value={String(i)}>
                            #{i} t={k.t}
                          </MenuItem>
                        ))}
                      </TextField>
                      <Button
                        size="small"
                        onClick={() => {
                          const t =
                            selectedAnimData.keys.length === 0
                              ? 0
                              : selectedAnimData.duration;
                          setAnimations((prev) => {
                            const keys = [
                              ...selectedAnimData.keys,
                              { t, parts: {} },
                            ].sort((a, b) => a.t - b.t);
                            return {
                              ...prev,
                              [selectedAnim]: { ...selectedAnimData, keys },
                            };
                          });
                          setSelectedKeyIndex(selectedAnimData.keys.length);
                        }}
                      >
                        + key
                      </Button>
                    </Stack>
                    {selectedKey && selectedPart && (
                      <Stack spacing={0.75}>
                        <TextField
                          size="small"
                          type="number"
                          label="t (sec)"
                          value={selectedKey.t}
                          onChange={(e) => {
                            const t = Math.max(0, Number(e.target.value) || 0);
                            setAnimations((prev) => {
                              const keys = selectedAnimData.keys.map((k, i) =>
                                i === selectedKeyIndex ? { ...k, t } : k,
                              );
                              keys.sort((a, b) => a.t - b.t);
                              return {
                                ...prev,
                                [selectedAnim]: {
                                  ...selectedAnimData,
                                  keys,
                                },
                              };
                            });
                          }}
                          fullWidth
                        />
                        {(
                          [
                            "x",
                            "y",
                            "rotation",
                            "scaleX",
                            "scaleY",
                            "opacity",
                          ] as const
                        ).map((field) => {
                          const defaults = {
                            x: 0,
                            y: 0,
                            rotation: 0,
                            scaleX: 1,
                            scaleY: 1,
                            opacity: 1,
                          } as const;
                          return (
                            <TextField
                              key={field}
                              size="small"
                              type="number"
                              label={field}
                              value={
                                selectedKey.parts[selectedPart]?.[field] ??
                                defaults[field]
                              }
                              inputProps={{
                                step:
                                  field === "rotation"
                                    ? 0.05
                                    : field === "scaleX" ||
                                        field === "scaleY" ||
                                        field === "opacity"
                                      ? 0.05
                                      : undefined,
                              }}
                              onChange={(e) => {
                                let v = Number(e.target.value);
                                if (!Number.isFinite(v)) v = defaults[field];
                                if (field === "opacity") {
                                  v = Math.max(0, Math.min(1, v));
                                }
                                setAnimations((prev) => {
                                  const keys = selectedAnimData.keys.map(
                                    (k, i) => {
                                      if (i !== selectedKeyIndex) return k;
                                      const tr = {
                                        ...(k.parts[selectedPart] ?? {}),
                                        [field]: v,
                                      };
                                      return {
                                        ...k,
                                        parts: {
                                          ...k.parts,
                                          [selectedPart]: tr,
                                        },
                                      };
                                    },
                                  );
                                  return {
                                    ...prev,
                                    [selectedAnim]: {
                                      ...selectedAnimData,
                                      keys,
                                    },
                                  };
                                });
                              }}
                              fullWidth
                            />
                          );
                        })}
                      </Stack>
                    )}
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
                          commitDynamicColor(dynamicColor ?? "#4a90d9");
                        } else {
                          commitDynamicColor(null);
                          setEyedropper(false);
                        }
                      }}
                    />
                  }
                  label="Dynamic color"
                />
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
                          else
                            setDynamicColor(v.startsWith("#") ? v : `#${v}`);
                        }}
                        onBlur={() => {
                          const hex = normalizeHexColor(dynamicColor);
                          if (hex) commitDynamicColor(hex);
                          else commitDynamicColor("#4a90d9");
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
                    <Stack
                      direction="row"
                      spacing={0.75}
                      flexWrap="wrap"
                      useFlexGap
                    >
                      {TEAM_PREVIEW_COLORS.map((hex) => {
                        const active =
                          previewTeam.toLowerCase() === hex.toLowerCase();
                        return (
                          <Box
                            key={hex}
                            component="button"
                            type="button"
                            title={hex}
                            onClick={() => setPreviewTeam(hex)}
                            sx={{
                              width: 28,
                              height: 28,
                              p: 0,
                              borderRadius: 0.5,
                              bgcolor: hex,
                              cursor: "pointer",
                              border: active ? "2px solid" : "1px solid",
                              borderColor: active ? "primary.main" : "divider",
                              outline: active ? "2px solid" : "1px solid transparent",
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
                    {animNames.length > 0 ? (
                      <>
                        <FormControl size="small" fullWidth>
                          <InputLabel id="puppet-color-anim-label">
                            animation
                          </InputLabel>
                          <Select
                            labelId="puppet-color-anim-label"
                            label="animation"
                            value={
                              animations[colorPreviewAnim]
                                ? colorPreviewAnim
                                : (animNames[0] ?? "")
                            }
                            onChange={(e) =>
                              setColorPreviewAnim(String(e.target.value))
                            }
                          >
                            {animNames.map((n) => (
                              <MenuItem key={n} value={n}>
                                {n}
                              </MenuItem>
                            ))}
                          </Select>
                        </FormControl>
                        <PuppetPlayPreview
                          atlasSrc={atlasSrc}
                          puppet={puppetData}
                          animName={
                            animations[colorPreviewAnim]
                              ? colorPreviewAnim
                              : (animNames[0] ?? "")
                          }
                          playing={playing}
                          dynamicColor={
                            normalizeHexColor(dynamicColor) ?? dynamicColor
                          }
                          previewColor={
                            normalizeHexColor(previewTeam) ?? previewTeam
                          }
                          size={200}
                        />
                        <FormControlLabel
                          control={
                            <Checkbox
                              size="small"
                              checked={playing}
                              onChange={(e) => setPlaying(e.target.checked)}
                            />
                          }
                          label="play"
                        />
                      </>
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        Нет анимаций — добавь на вкладке Anims
                      </Typography>
                    )}
                  </>
                )}
              </Stack>
            </Box>
          )}
        </Paper>
      </Stack>

      <ChangeAtlasColorDialog
        open={changeColorOpen}
        onClose={() => setChangeColorOpen(false)}
        atlasSrc={atlasSrc}
        palette={TEAM_PREVIEW_COLORS}
        onSave={replaceAtlasPixels}
      />
    </Stack>
  );
}

function PuppetPlayPreview(props: {
  atlasSrc: string;
  puppet: PuppetData | null;
  animName: string;
  playing: boolean;
  dynamicColor: string | null;
  previewColor: string | null;
  size?: number;
}) {
  const {
    atlasSrc,
    puppet,
    animName,
    playing,
    dynamicColor,
    previewColor,
    size = 200,
  } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef(0);
  const rafRef = useRef(0);
  const atlasRef = useRef<CanvasImageSource | null>(null);
  const [atlasEpoch, setAtlasEpoch] = useState(0);

  useEffect(() => {
    if (!atlasSrc) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      if (
        dynamicColor &&
        previewColor &&
        normalizeHexColor(dynamicColor) &&
        normalizeHexColor(previewColor) &&
        dynamicColor.toLowerCase() !== previewColor.toLowerCase()
      ) {
        try {
          atlasRef.current = remapCanvasDynamicColor(
            img,
            dynamicColor,
            previewColor,
          );
          setAtlasEpoch((n) => n + 1);
          return;
        } catch {
          /* fallthrough */
        }
      }
      atlasRef.current = img;
      setAtlasEpoch((n) => n + 1);
    };
    img.src = atlasSrc;
    return () => {
      cancelled = true;
    };
  }, [atlasSrc, dynamicColor, previewColor]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !puppet) return;
    canvas.width = size;
    canvas.height = size;

    const draw = () => {
      const ctx = canvas.getContext("2d");
      const source = atlasRef.current;
      if (!ctx || !source) {
        rafRef.current = requestAnimationFrame(draw);
        return;
      }
      const poses = samplePuppetPose(puppet, animName, timeRef.current);
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = "#111";
      ctx.fillRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = false;

      const viewRect = resolvePuppetView(puppet, animName);
      if (!viewRect) {
        if (playing) timeRef.current += 1 / 60;
        rafRef.current = requestAnimationFrame(draw);
        return;
      }
      const bw = Math.max(1, viewRect.w);
      const bh = Math.max(1, viewRect.h);
      const scale = Math.min(size / bw, size / bh) * 0.85;
      const ox = (size - bw * scale) / 2 - viewRect.x * scale;
      const oy = (size - bh * scale) / 2 - viewRect.y * scale;

      for (const p of poses) {
        if (p.opacity <= 0.001) continue;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, p.opacity));
        ctx.translate(ox + p.x * scale, oy + p.y * scale);
        ctx.rotate(p.rotation);
        ctx.scale(scale * p.scaleX, scale * p.scaleY);
        drawPuppetPart(ctx, source, p, puppet.parts[p.name]?.tint);
        ctx.restore();
      }

      if (playing) {
        timeRef.current += 1 / 60;
      }
      rafRef.current = requestAnimationFrame(draw);
    };
    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [puppet, animName, playing, size, atlasEpoch]);

  return (
    <Box
      sx={{
        p: 1,
        bgcolor: "#111",
        borderRadius: 1,
        border: "1px solid",
        borderColor: "divider",
        display: "flex",
        justifyContent: "center",
      }}
    >
      <canvas
        ref={canvasRef}
        width={size}
        height={size}
        style={{
          width: size,
          height: size,
          imageRendering: "pixelated",
          display: "block",
        }}
      />
    </Box>
  );
}
