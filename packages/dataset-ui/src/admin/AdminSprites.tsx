import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  SPRITE_ID_RE,
  sheetToEditorState,
  type SpriteAsset,
  type SpriteEditorAnimation,
  type SpriteEditorFrame,
  type SpriteSheetData,
} from "@l-fight/dataset";
import { spriteAtlasUrl } from "@l-fight/shared-ui/config/game-icons-cdn";
import { datasetAdminApi as adminApi } from "./datasetAdminApi";

export default function AdminSprites() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [rows, setRows] = useState<SpriteAsset[]>([]);
  const [s3Ids, setS3Ids] = useState<string[]>([]);
  const [filter, setFilter] = useState(() => searchParams.get("q") ?? "");
  const [newId, setNewId] = useState("spr_");
  const [newDesc, setNewDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    severity: "success" | "error";
    text: string;
  } | null>(null);

  const reload = useCallback(async () => {
    const [{ data: raw }, s3] = await Promise.all([
      adminApi.getDatasetRaw<SpriteAsset[]>("sprites"),
      adminApi.listSpritesS3().catch(() => ({ data: { files: [] } })),
    ]);
    setRows(Array.isArray(raw) ? raw : []);
    setS3Ids(s3.data.files ?? []);
  }, []);

  useEffect(() => {
    void reload().catch((err: unknown) =>
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      }),
    );
  }, [reload]);

  const s3Set = useMemo(() => new Set(s3Ids), [s3Ids]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.id.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q),
    );
  }, [filter, rows]);

  const createSprite = async () => {
    const id = newId.trim();
    if (!SPRITE_ID_RE.test(id)) {
      setBanner({
        severity: "error",
        text: `Id must match ${SPRITE_ID_RE}`,
      });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      await adminApi.createSprite({ id, description: newDesc });
      setNewId("spr_");
      setNewDesc("");
      await reload();
      setBanner({ severity: "success", text: `Created ${id}` });
      navigate(`/sprites/${encodeURIComponent(id)}`);
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const saveDescription = async (row: SpriteAsset, description: string) => {
    setBusy(true);
    setBanner(null);
    try {
      const next = rows.map((r) =>
        r.id === row.id ? { ...r, description } : r,
      );
      await adminApi.putDatasetRaw("sprites", next);
      setRows(next);
      setBanner({ severity: "success", text: "Saved" });
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const removeSprite = async (id: string) => {
    if (!window.confirm(`Delete ${id}?`)) return;
    setBusy(true);
    setBanner(null);
    try {
      await adminApi.deleteSprite(id);
      await reload();
      setBanner({ severity: "success", text: `Deleted ${id}` });
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack spacing={2}>
      <Typography variant="h5">sprites</Typography>
      {banner && (
        <Alert severity={banner.severity} onClose={() => setBanner(null)}>
          {banner.text}
        </Alert>
      )}

      <Paper sx={{ p: 2 }}>
        <Stack direction={{ xs: "column", md: "row" }} spacing={1}>
          <TextField
            size="small"
            label="id"
            value={newId}
            onChange={(e) => setNewId(e.target.value)}
            helperText="spr_name"
          />
          <TextField
            size="small"
            label="description"
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            sx={{ flex: 1 }}
          />
          <Button
            variant="contained"
            disabled={busy}
            onClick={() => void createSprite()}
          >
            Create
          </Button>
        </Stack>
      </Paper>

      <TextField
        size="small"
        label="Filter"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        sx={{ maxWidth: 360 }}
      />

      {busy && rows.length === 0 ? (
        <CircularProgress size={24} />
      ) : (
        <Stack spacing={1}>
          {filtered.map((row) => (
            <SpriteRow
              key={row.id}
              row={row}
              hasAtlas={s3Set.has(row.id)}
              disabled={busy}
              onSaveDesc={(desc) => void saveDescription(row, desc)}
              onDelete={() => void removeSprite(row.id)}
            />
          ))}
          {filtered.length === 0 && (
            <Typography color="text.secondary">No sprites</Typography>
          )}
        </Stack>
      )}
    </Stack>
  );
}

function SpriteRow(props: {
  row: SpriteAsset;
  hasAtlas: boolean;
  disabled: boolean;
  onSaveDesc: (description: string) => void;
  onDelete: () => void;
}) {
  const { row, hasAtlas, disabled, onSaveDesc, onDelete } = props;
  const navigate = useNavigate();
  const [desc, setDesc] = useState(row.description);
  const [frames, setFrames] = useState<SpriteEditorFrame[]>([]);
  const [animations, setAnimations] = useState<SpriteEditorAnimation[]>([]);
  const [previewAnim, setPreviewAnim] = useState<string | null>(null);
  useEffect(() => setDesc(row.description), [row.description]);

  useEffect(() => {
    if (!hasAtlas) {
      setFrames([]);
      setAnimations([]);
      return;
    }
    let cancelled = false;
    void adminApi
      .getSpriteSheet(row.id)
      .then(({ data }) => {
        if (cancelled || !data.sheet) return;
        const state = sheetToEditorState(data.sheet as SpriteSheetData);
        setFrames(state.frames);
        setAnimations(state.animations);
        setPreviewAnim((prev) => {
          if (prev && state.animations.some((a) => a.name === prev)) return prev;
          return state.animations[0]?.name ?? null;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setFrames([]);
          setAnimations([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [row.id, hasAtlas]);

  const activeAnimation =
    animations.find((a) => a.name === previewAnim) ?? animations[0] ?? null;
  const atlasSrc = spriteAtlasUrl(row.id);
  const openEditor = () =>
    navigate(`/sprites/${encodeURIComponent(row.id)}`);

  const thumbSx = {
    width: 88,
    height: 88,
    bgcolor: "#141414",
    borderRadius: 1,
    border: "1px solid",
    borderColor: "divider",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    flexShrink: 0,
  } as const;

  return (
    <Paper sx={{ p: 1.5 }}>
      <Stack
        direction={{ xs: "column", md: "row" }}
        spacing={1.5}
        alignItems={{ md: "center" }}
      >
        <Stack direction="row" spacing={1} alignItems="center">
          <Box
            onClick={openEditor}
            title="Open editor"
            sx={thumbSx}
          >
            {hasAtlas ? (
              <Box
                component="img"
                src={atlasSrc}
                alt=""
                sx={{
                  maxWidth: "100%",
                  maxHeight: "100%",
                  objectFit: "contain",
                  imageRendering: "pixelated",
                  pointerEvents: "none",
                }}
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).style.display = "none";
                }}
              />
            ) : (
              <Typography variant="caption" color="text.secondary">
                no atlas
              </Typography>
            )}
          </Box>
          <Box onClick={openEditor} title="Open editor" sx={thumbSx}>
            {activeAnimation ? (
              <ListAnimPreview
                atlasSrc={atlasSrc}
                frames={frames}
                animation={activeAnimation}
              />
            ) : (
              <Typography variant="caption" color="text.secondary">
                —
              </Typography>
            )}
          </Box>
        </Stack>
        <Stack spacing={0.75} sx={{ flex: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <Typography fontFamily="monospace">{row.id}</Typography>
            <Chip
              size="small"
              label={hasAtlas ? "atlas" : "no atlas"}
              color={hasAtlas ? "success" : "default"}
            />
          </Stack>
          <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
            {animations.map((a) => {
              const selected = a.name === (activeAnimation?.name ?? null);
              return (
                <Chip
                  key={a.name}
                  size="small"
                  label={a.name}
                  color={selected ? "primary" : "default"}
                  variant={selected ? "filled" : "outlined"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPreviewAnim(a.name);
                  }}
                />
              );
            })}
          </Stack>
          <TextField
            size="small"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            fullWidth
          />
        </Stack>
        <Stack direction="row" spacing={1}>
          <Button
            size="small"
            disabled={disabled || desc === row.description}
            onClick={() => onSaveDesc(desc)}
          >
            Save
          </Button>
          <Button
            size="small"
            component={Link}
            to={`/sprites/${encodeURIComponent(row.id)}`}
            variant="contained"
          >
            Edit
          </Button>
          <Button size="small" color="error" disabled={disabled} onClick={onDelete}>
            Delete
          </Button>
        </Stack>
      </Stack>
    </Paper>
  );
}

function ListAnimPreview(props: {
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
    const scale = 1;
    const maxSide = 80;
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
      const fit = Math.min(1, maxSide / Math.max(w, h));
      const drawScale = scale * fit;
      const cw = Math.max(1, Math.round(w * drawScale));
      const ch = Math.max(1, Math.round(h * drawScale));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      const frame = ordered[frameIndex.current % ordered.length]!;
      frameIndex.current += 1;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, cw, ch);
      const ox = ((animation.anchor.x || 0) - frame.anchor.x) * drawScale;
      const oy = ((animation.anchor.y || 0) - frame.anchor.y) * drawScale;
      ctx.drawImage(
        img,
        frame.x,
        frame.y,
        frame.w,
        frame.h,
        ox,
        oy,
        frame.w * drawScale,
        frame.h * drawScale,
      );
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [animation.anchor.x, animation.anchor.y, animation.h, animation.w, ordered]);

  return (
    <canvas ref={canvasRef} style={{ imageRendering: "pixelated", display: "block" }} />
  );
}
