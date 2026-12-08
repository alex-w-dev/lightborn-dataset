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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  PUPPET_ID_RE,
  normalizeHexColor,
  parsePuppetData,
  remapCanvasDynamicColor,
  samplePuppetPose,
  type PuppetAsset,
  type PuppetData,
} from "@l-fight/dataset";
import { puppetAtlasUrl } from "@l-fight/shared-ui/config/game-icons-cdn";
import { datasetAdminApi as adminApi } from "./datasetAdminApi";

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

export default function AdminPuppets() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [rows, setRows] = useState<PuppetAsset[]>([]);
  const [s3Ids, setS3Ids] = useState<string[]>([]);
  const [filter, setFilter] = useState(() => searchParams.get("q") ?? "");
  const [newId, setNewId] = useState("pup_");
  const [newDesc, setNewDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    severity: "success" | "error";
    text: string;
  } | null>(null);

  const reload = useCallback(async () => {
    const [{ data: raw }, s3] = await Promise.all([
      adminApi.getDatasetRaw<PuppetAsset[]>("puppets"),
      adminApi.listPuppetsS3().catch(() => ({ data: { files: [] } })),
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

  const createPuppet = async () => {
    const id = newId.trim();
    if (!PUPPET_ID_RE.test(id)) {
      setBanner({
        severity: "error",
        text: `Id must match ${PUPPET_ID_RE}`,
      });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      await adminApi.createPuppet({ id, description: newDesc });
      setNewId("pup_");
      setNewDesc("");
      await reload();
      setBanner({ severity: "success", text: `Created ${id}` });
      navigate(`/puppets/${encodeURIComponent(id)}`);
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const saveDescription = async (row: PuppetAsset, description: string) => {
    setBusy(true);
    setBanner(null);
    try {
      const next = rows.map((r) =>
        r.id === row.id ? { ...r, description } : r,
      );
      await adminApi.putDatasetRaw("puppets", next);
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

  const removePuppet = async (id: string) => {
    if (!window.confirm(`Delete ${id}?`)) return;
    setBusy(true);
    setBanner(null);
    try {
      await adminApi.deletePuppet(id);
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
      <Typography variant="h5">puppets</Typography>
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
            helperText="pup_name"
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
            onClick={() => void createPuppet()}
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
            <PuppetRow
              key={row.id}
              row={row}
              hasAtlas={s3Set.has(row.id)}
              disabled={busy}
              onSaveDesc={(desc) => void saveDescription(row, desc)}
              onDelete={() => void removePuppet(row.id)}
            />
          ))}
          {filtered.length === 0 && (
            <Typography color="text.secondary">No puppets</Typography>
          )}
        </Stack>
      )}
    </Stack>
  );
}

function PuppetRow(props: {
  row: PuppetAsset;
  hasAtlas: boolean;
  disabled: boolean;
  onSaveDesc: (description: string) => void;
  onDelete: () => void;
}) {
  const { row, hasAtlas, disabled, onSaveDesc, onDelete } = props;
  const navigate = useNavigate();
  const [desc, setDesc] = useState(row.description);
  const [puppet, setPuppet] = useState<PuppetData | null>(null);
  const [teamColorIndex, setTeamColorIndex] = useState(0);
  useEffect(() => setDesc(row.description), [row.description]);

  const dynamicColor = puppet?.dynamicColor
    ? normalizeHexColor(puppet.dynamicColor)
    : null;
  const teamPreviewColors = useMemo(() => {
    if (!dynamicColor) return [...TEAM_PREVIEW_COLORS];
    const rest = TEAM_PREVIEW_COLORS.filter(
      (c) => c.toLowerCase() !== dynamicColor.toLowerCase(),
    );
    return [dynamicColor, ...rest];
  }, [dynamicColor]);
  const previewTeamColor =
    teamPreviewColors[teamColorIndex] ?? teamPreviewColors[0]!;

  useEffect(() => {
    if (!hasAtlas) {
      setPuppet(null);
      return;
    }
    let cancelled = false;
    void adminApi
      .getPuppetJson(row.id)
      .then(({ data }) => {
        if (cancelled || !data.puppet) return;
        try {
          setPuppet(parsePuppetData(data.puppet));
          setTeamColorIndex(0);
        } catch {
          if (!cancelled) setPuppet(null);
        }
      })
      .catch(() => {
        if (!cancelled) setPuppet(null);
      });
    return () => {
      cancelled = true;
    };
  }, [row.id, hasAtlas]);

  const atlasSrc = puppetAtlasUrl(row.id);
  const openEditor = () =>
    navigate(`/puppets/${encodeURIComponent(row.id)}`);
  const animNames = Object.keys(puppet?.animations ?? {});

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
          <Box onClick={openEditor} title="Open editor" sx={thumbSx}>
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
          <Box onClick={openEditor} title="Pose preview" sx={thumbSx}>
            {puppet ? (
              <ListPuppetPreview
                atlasSrc={atlasSrc}
                puppet={puppet}
                dynamicColor={dynamicColor}
                previewColor={
                  dynamicColor &&
                  previewTeamColor.toLowerCase() !== dynamicColor.toLowerCase()
                    ? previewTeamColor
                    : null
                }
              />
            ) : (
              <Typography variant="caption" color="text.secondary">
                —
              </Typography>
            )}
          </Box>
        </Stack>

        <Stack spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography
              component={Link}
              to={`/puppets/${encodeURIComponent(row.id)}`}
              variant="subtitle1"
              sx={{ textDecoration: "none", color: "primary.main" }}
            >
              {row.id}
            </Typography>
            {!hasAtlas && <Chip size="small" label="no S3" />}
            {dynamicColor && (
              <Chip
                size="small"
                label={dynamicColor}
                sx={{ bgcolor: dynamicColor, color: "#fff" }}
              />
            )}
          </Stack>
          <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
            {animNames.map((n) => (
              <Chip key={n} size="small" label={n} variant="outlined" />
            ))}
          </Stack>
          {dynamicColor && (
            <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
              {teamPreviewColors.map((hex, i) => (
                <Box
                  key={hex}
                  onClick={() => setTeamColorIndex(i)}
                  sx={{
                    width: 18,
                    height: 18,
                    bgcolor: hex,
                    borderRadius: 0.5,
                    border:
                      i === teamColorIndex
                        ? "2px solid #fff"
                        : "1px solid rgba(255,255,255,0.3)",
                    cursor: "pointer",
                  }}
                />
              ))}
            </Stack>
          )}
          <TextField
            size="small"
            label="description"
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
            color="error"
            disabled={disabled}
            onClick={onDelete}
          >
            Delete
          </Button>
        </Stack>
      </Stack>
    </Paper>
  );
}

function ListPuppetPreview(props: {
  atlasSrc: string;
  puppet: PuppetData;
  dynamicColor: string | null;
  previewColor: string | null;
}) {
  const { atlasSrc, puppet, dynamicColor, previewColor } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      let source: CanvasImageSource = img;
      if (dynamicColor && previewColor) {
        try {
          source = remapCanvasDynamicColor(img, dynamicColor, previewColor);
        } catch {
          source = img;
        }
      }
      const animName =
        puppet.animations.Idle
          ? "Idle"
          : Object.keys(puppet.animations)[0] ?? "";
      const poses = samplePuppetPose(puppet, animName, 0);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const size = 88;
      canvas.width = size;
      canvas.height = size;
      ctx.clearRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = false;

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of poses) {
        const cos = Math.cos(p.rotation);
        const sin = Math.sin(p.rotation);
        const corners = [
          { x: -p.pivot.x, y: -p.pivot.y },
          { x: p.frame.w - p.pivot.x, y: -p.pivot.y },
          { x: -p.pivot.x, y: p.frame.h - p.pivot.y },
          { x: p.frame.w - p.pivot.x, y: p.frame.h - p.pivot.y },
        ];
        for (const c of corners) {
          const wx = p.x + cos * c.x - sin * c.y;
          const wy = p.y + sin * c.x + cos * c.y;
          minX = Math.min(minX, wx);
          minY = Math.min(minY, wy);
          maxX = Math.max(maxX, wx);
          maxY = Math.max(maxY, wy);
        }
      }
      if (!Number.isFinite(minX)) return;
      const bw = Math.max(1, maxX - minX);
      const bh = Math.max(1, maxY - minY);
      const scale = Math.min(size / bw, size / bh) * 0.9;
      const ox = (size - bw * scale) / 2 - minX * scale;
      const oy = (size - bh * scale) / 2 - minY * scale;

      for (const p of poses) {
        ctx.save();
        ctx.translate(ox + p.x * scale, oy + p.y * scale);
        ctx.rotate(p.rotation);
        ctx.scale(scale, scale);
        ctx.drawImage(
          source,
          p.frame.x,
          p.frame.y,
          p.frame.w,
          p.frame.h,
          -p.pivot.x,
          -p.pivot.y,
          p.frame.w,
          p.frame.h,
        );
        ctx.restore();
      }
    };
    img.src = atlasSrc;
  }, [atlasSrc, puppet, dynamicColor, previewColor]);

  return (
    <canvas
      ref={canvasRef}
      width={88}
      height={88}
      style={{ width: 88, height: 88, imageRendering: "pixelated" }}
    />
  );
}
