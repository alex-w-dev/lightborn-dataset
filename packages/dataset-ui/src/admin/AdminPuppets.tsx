import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Paper,
  Radio,
  RadioGroup,
  Select,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  PUPPET_ID_RE,
  dragonbonesExportToPuppet,
  normalizeHexColor,
  parsePuppetData,
  remapCanvasDynamicColor,
  resolvePuppetView,
  samplePuppetPose,
  spineExportToPuppet,
  type PuppetAsset,
  type PuppetData,
} from "@l-fight/dataset";
import { puppetAtlasUrl } from "@l-fight/shared-ui/config/game-icons-cdn";
import { datasetAdminApi as adminApi } from "./datasetAdminApi";
import { ListPaginationBar, useListPagination } from "./listPagination";
import { bakeDerotatedAtlasFile } from "./spine-bake-atlas";
import { drawPuppetPart } from "./puppet-draw";
import {
  loadDragonBonesZipCandidate,
  scanDragonBonesZip,
  type DragonBonesZipCandidate,
} from "./dragonbones-zip";
import {
  loadSpineZipCandidate,
  scanSpineZip,
  type SpineZipCandidate,
} from "./spine-zip";

type SpineImportPreview = {
  puppet: PuppetData;
  atlasUrl: string;
  atlasFile: File;
  warnings: string[];
  skeletonName: string;
  skinName?: string;
};

type SpinePickState = {
  file: File;
  candidates: SpineZipCandidate[];
  spineProjects: string[];
  selectedPath: string;
  selectedSkin: string;
  preview: SpineImportPreview | null;
  previewAnim: string;
  previewLoading: boolean;
  previewError: string | null;
  importId: string;
  importDesc: string;
  importTags: string;
  metaError: string | null;
};

type DbImportPreview = {
  puppet: PuppetData;
  atlasUrl: string;
  atlasFile: File;
  warnings: string[];
  skeletonName: string;
  armatureName: string;
};

type DbPickState = {
  file: File;
  candidates: DragonBonesZipCandidate[];
  selectedPath: string;
  selectedArmature: string;
  preview: DbImportPreview | null;
  previewAnim: string;
  previewLoading: boolean;
  previewError: string | null;
  importId: string;
  importDesc: string;
  importTags: string;
  metaError: string | null;
};

function suggestPuppetId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `pup_${slug || "import"}`;
}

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
  const [newTags, setNewTags] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    severity: "success" | "error";
    text: string;
  } | null>(null);
  const spineZipInputRef = useRef<HTMLInputElement>(null);
  const [spinePick, setSpinePick] = useState<SpinePickState | null>(null);
  const spinePreviewGen = useRef(0);
  const dbZipInputRef = useRef<HTMLInputElement>(null);
  const [dbPick, setDbPick] = useState<DbPickState | null>(null);
  const dbPreviewGen = useRef(0);

  const pickSpineSkinName = (
    skeletonJson: unknown,
    preferred?: string,
  ): string | undefined => {
    if (!skeletonJson || typeof skeletonJson !== "object") return undefined;
    const skins = (skeletonJson as { skins?: unknown }).skins;
    if (!Array.isArray(skins)) return undefined;
    if (preferred && preferred !== "default") {
      const hit = skins.find(
        (s) =>
          s &&
          typeof s === "object" &&
          (s as { name?: string }).name === preferred,
      );
      if (hit) return preferred;
    }
    const named = skins.find(
      (s) =>
        s &&
        typeof s === "object" &&
        (s as { name?: string }).name &&
        (s as { name: string }).name !== "default" &&
        (s as { attachments?: unknown }).attachments,
    ) as { name: string } | undefined;
    return named?.name;
  };

  const revokeSpinePreview = (preview: SpineImportPreview | null) => {
    if (preview?.atlasUrl) URL.revokeObjectURL(preview.atlasUrl);
  };

  const closeSpinePick = () => {
    spinePreviewGen.current += 1;
    setSpinePick((prev) => {
      if (prev) revokeSpinePreview(prev.preview);
      return null;
    });
  };

  const buildSpinePreview = async (
    file: File,
    candidate: SpineZipCandidate,
    selectedSkin: string,
    gen: number,
  ) => {
    const { skeletonJson, atlasText, pngBlob, skeletonName } =
      await loadSpineZipCandidate(file, candidate);
    const skinName = pickSpineSkinName(skeletonJson, selectedSkin);
    const { puppet, warnings, derotatePlan } = spineExportToPuppet({
      skeletonJson,
      atlasText,
      skinName,
    });
    const atlasFile = await bakeDerotatedAtlasFile(pngBlob, derotatePlan);
    if (gen !== spinePreviewGen.current) return;
    const atlasUrl = URL.createObjectURL(atlasFile);
    const animNames = Object.keys(puppet.animations);
    const previewAnim = puppet.animations.Idle
      ? "Idle"
      : (animNames[0] ?? "");
    setSpinePick((prev) => {
      if (!prev || gen !== spinePreviewGen.current) {
        URL.revokeObjectURL(atlasUrl);
        return prev;
      }
      revokeSpinePreview(prev.preview);
      return {
        ...prev,
        previewLoading: false,
        previewError: null,
        previewAnim,
        preview: {
          puppet,
          atlasUrl,
          atlasFile,
          warnings,
          skeletonName,
          skinName,
        },
      };
    });
  };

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
    return rows.filter((r) => {
      if (r.id.toLowerCase().includes(q)) return true;
      if (r.description.toLowerCase().includes(q)) return true;
      return (r.tags ?? []).some((t) => t.toLowerCase().includes(q));
    });
  }, [filter, rows]);

  const {
    page,
    setPage,
    pageSize,
    setPageSize,
    totalPages,
    total,
    pagedItems,
  } = useListPagination(filtered);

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
      await adminApi.createPuppet({
        id,
        description: newDesc,
        tags: parseTagsInput(newTags),
      });
      setNewId("pup_");
      setNewDesc("");
      setNewTags("");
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

  const openSpineZipPicker = async (file: File) => {
    setBusy(true);
    setBanner(null);
    try {
      const { candidates, spineProjects } = await scanSpineZip(file);
      if (!candidates.length) {
        const hint = spineProjects.length
          ? ` Found only .spine projects (${spineProjects.join(
              ", ",
            )}). Need export JSON+atlas+png (folder export/).`
          : " Need skeleton.json + .atlas + .png inside the zip.";
        throw new Error(`No importable Spine export in zip.${hint}`);
      }
      const first = candidates[0]!;
      const skins = first.skinNames.filter((n) => n !== "default");
      const selectedSkin = skins[0] ?? "default";
      const gen = ++spinePreviewGen.current;
      setSpinePick({
        file,
        candidates,
        spineProjects,
        selectedPath: first.skeletonPath,
        selectedSkin,
        preview: null,
        previewAnim: "",
        previewLoading: true,
        previewError: null,
        importId: suggestPuppetId(first.label),
        importDesc: "",
        importTags: "",
        metaError: null,
      });
      void buildSpinePreview(file, first, selectedSkin, gen).catch(
        (err: unknown) => {
          if (gen !== spinePreviewGen.current) return;
          setSpinePick((prev) =>
            prev
              ? {
                  ...prev,
                  previewLoading: false,
                  previewError:
                    err instanceof Error ? err.message : String(err),
                  preview: null,
                }
              : prev,
          );
        },
      );
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const selectSpineCandidate = (path: string) => {
    if (!spinePick) return;
    const c = spinePick.candidates.find((x) => x.skeletonPath === path);
    if (!c) return;
    const skins = c.skinNames.filter((n) => n !== "default");
    const selectedSkin = skins[0] ?? "default";
    const gen = ++spinePreviewGen.current;
    revokeSpinePreview(spinePick.preview);
    setSpinePick({
      ...spinePick,
      selectedPath: path,
      selectedSkin,
      preview: null,
      previewAnim: "",
      previewLoading: true,
      previewError: null,
    });
    void buildSpinePreview(spinePick.file, c, selectedSkin, gen).catch(
      (err: unknown) => {
        if (gen !== spinePreviewGen.current) return;
        setSpinePick((prev) =>
          prev
            ? {
                ...prev,
                previewLoading: false,
                previewError:
                  err instanceof Error ? err.message : String(err),
                preview: null,
              }
            : prev,
        );
      },
    );
  };

  const selectSpineSkin = (selectedSkin: string) => {
    if (!spinePick) return;
    const c = spinePick.candidates.find(
      (x) => x.skeletonPath === spinePick.selectedPath,
    );
    if (!c) return;
    const gen = ++spinePreviewGen.current;
    revokeSpinePreview(spinePick.preview);
    setSpinePick({
      ...spinePick,
      selectedSkin,
      preview: null,
      previewAnim: "",
      previewLoading: true,
      previewError: null,
    });
    void buildSpinePreview(spinePick.file, c, selectedSkin, gen).catch(
      (err: unknown) => {
        if (gen !== spinePreviewGen.current) return;
        setSpinePick((prev) =>
          prev
            ? {
                ...prev,
                previewLoading: false,
                previewError:
                  err instanceof Error ? err.message : String(err),
                preview: null,
              }
            : prev,
        );
      },
    );
  };

  const confirmSpineImport = async () => {
    if (!spinePick?.preview) return;
    const id = spinePick.importId.trim();
    if (!PUPPET_ID_RE.test(id)) {
      setSpinePick({
        ...spinePick,
        metaError: `Id must match ${PUPPET_ID_RE}`,
      });
      return;
    }
    if (rows.some((r) => r.id === id) || s3Ids.includes(id)) {
      setSpinePick({
        ...spinePick,
        metaError: `Id already exists: ${id}`,
      });
      return;
    }
    const { puppet, atlasFile, warnings, skeletonName, skinName } =
      spinePick.preview;
    setBusy(true);
    setBanner(null);
    setSpinePick({ ...spinePick, metaError: null });
    try {
      const desc =
        spinePick.importDesc.trim() ||
        `Spine import (${skeletonName}${skinName ? `, skin ${skinName}` : ""})`;
      await adminApi.createPuppet({
        id,
        description: desc,
        tags: parseTagsInput(spinePick.importTags),
      });
      await adminApi.uploadPuppetAtlas(id, atlasFile);
      await adminApi.putPuppetJson(id, puppet);
      closeSpinePick();
      await reload();
      const warnText =
        warnings.length > 0
          ? ` Warnings: ${warnings.slice(0, 4).join("; ")}${
              warnings.length > 4 ? ` (+${warnings.length - 4})` : ""
            }`
          : "";
      setBanner({
        severity: "success",
        text: `Imported ${id}: ${Object.keys(puppet.parts).length} parts, ${
          Object.keys(puppet.animations).length
        } anims.${warnText}`,
      });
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

  const selectedCandidate = spinePick?.candidates.find(
    (c) => c.skeletonPath === spinePick.selectedPath,
  );

  const revokeDbPreview = (preview: DbImportPreview | null) => {
    if (preview?.atlasUrl) URL.revokeObjectURL(preview.atlasUrl);
  };

  const closeDbPick = () => {
    dbPreviewGen.current += 1;
    setDbPick((prev) => {
      if (prev) revokeDbPreview(prev.preview);
      return null;
    });
  };

  const buildDbPreview = async (
    file: File,
    candidate: DragonBonesZipCandidate,
    selectedArmature: string,
    gen: number,
  ) => {
    const { skeletonJson, textureJson, pngBlob, skeletonName } =
      await loadDragonBonesZipCandidate(file, candidate);
    const { puppet, warnings, derotatePlan, armatureName } =
      dragonbonesExportToPuppet({
        skeletonJson,
        textureJson,
        armatureName: selectedArmature || undefined,
      });
    const atlasFile = await bakeDerotatedAtlasFile(pngBlob, derotatePlan);
    if (gen !== dbPreviewGen.current) return;
    const atlasUrl = URL.createObjectURL(atlasFile);
    const animNames = Object.keys(puppet.animations);
    const previewAnim = puppet.animations.Idle
      ? "Idle"
      : puppet.animations.idle
        ? "idle"
        : (animNames[0] ?? "");
    setDbPick((prev) => {
      if (!prev || gen !== dbPreviewGen.current) {
        URL.revokeObjectURL(atlasUrl);
        return prev;
      }
      revokeDbPreview(prev.preview);
      return {
        ...prev,
        previewLoading: false,
        previewError: null,
        previewAnim,
        preview: {
          puppet,
          atlasUrl,
          atlasFile,
          warnings,
          skeletonName,
          armatureName,
        },
      };
    });
  };

  const openDbZipPicker = async (file: File) => {
    setBusy(true);
    setBanner(null);
    try {
      const { candidates } = await scanDragonBonesZip(file);
      if (!candidates.length) {
        throw new Error(
          "No importable DragonBones export in zip. Need *_ske.json + *_tex.json + png.",
        );
      }
      const first = candidates[0]!;
      const selectedArmature = first.armatureNames[0] ?? "";
      const gen = ++dbPreviewGen.current;
      setDbPick({
        file,
        candidates,
        selectedPath: first.skeletonPath,
        selectedArmature,
        preview: null,
        previewAnim: "",
        previewLoading: true,
        previewError: null,
        importId: suggestPuppetId(selectedArmature || first.label),
        importDesc: "",
        importTags: "",
        metaError: null,
      });
      void buildDbPreview(file, first, selectedArmature, gen).catch(
        (err: unknown) => {
          if (gen !== dbPreviewGen.current) return;
          setDbPick((prev) =>
            prev
              ? {
                  ...prev,
                  previewLoading: false,
                  previewError:
                    err instanceof Error ? err.message : String(err),
                  preview: null,
                }
              : prev,
          );
        },
      );
    } catch (err: unknown) {
      setBanner({
        severity: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const selectDbCandidate = (path: string) => {
    if (!dbPick) return;
    const c = dbPick.candidates.find((x) => x.skeletonPath === path);
    if (!c) return;
    const selectedArmature = c.armatureNames[0] ?? "";
    const gen = ++dbPreviewGen.current;
    revokeDbPreview(dbPick.preview);
    setDbPick({
      ...dbPick,
      selectedPath: path,
      selectedArmature,
      preview: null,
      previewAnim: "",
      previewLoading: true,
      previewError: null,
    });
    void buildDbPreview(dbPick.file, c, selectedArmature, gen).catch(
      (err: unknown) => {
        if (gen !== dbPreviewGen.current) return;
        setDbPick((prev) =>
          prev
            ? {
                ...prev,
                previewLoading: false,
                previewError:
                  err instanceof Error ? err.message : String(err),
                preview: null,
              }
            : prev,
        );
      },
    );
  };

  const selectDbArmature = (selectedArmature: string) => {
    if (!dbPick) return;
    const c = dbPick.candidates.find(
      (x) => x.skeletonPath === dbPick.selectedPath,
    );
    if (!c) return;
    const gen = ++dbPreviewGen.current;
    revokeDbPreview(dbPick.preview);
    setDbPick({
      ...dbPick,
      selectedArmature,
      preview: null,
      previewAnim: "",
      previewLoading: true,
      previewError: null,
    });
    void buildDbPreview(dbPick.file, c, selectedArmature, gen).catch(
      (err: unknown) => {
        if (gen !== dbPreviewGen.current) return;
        setDbPick((prev) =>
          prev
            ? {
                ...prev,
                previewLoading: false,
                previewError:
                  err instanceof Error ? err.message : String(err),
                preview: null,
              }
            : prev,
        );
      },
    );
  };

  const confirmDbImport = async () => {
    if (!dbPick?.preview) return;
    const id = dbPick.importId.trim();
    if (!PUPPET_ID_RE.test(id)) {
      setDbPick({
        ...dbPick,
        metaError: `Id must match ${PUPPET_ID_RE}`,
      });
      return;
    }
    if (rows.some((r) => r.id === id) || s3Ids.includes(id)) {
      setDbPick({
        ...dbPick,
        metaError: `Id already exists: ${id}`,
      });
      return;
    }
    const { puppet, atlasFile, warnings, skeletonName, armatureName } =
      dbPick.preview;
    setBusy(true);
    setBanner(null);
    setDbPick({ ...dbPick, metaError: null });
    try {
      const desc =
        dbPick.importDesc.trim() ||
        `DragonBones import (${skeletonName}, armature ${armatureName})`;
      await adminApi.createPuppet({
        id,
        description: desc,
        tags: parseTagsInput(dbPick.importTags),
      });
      await adminApi.uploadPuppetAtlas(id, atlasFile);
      await adminApi.putPuppetJson(id, puppet);
      closeDbPick();
      await reload();
      const warnText =
        warnings.length > 0
          ? ` Warnings: ${warnings.slice(0, 4).join("; ")}${
              warnings.length > 4 ? ` (+${warnings.length - 4})` : ""
            }`
          : "";
      setBanner({
        severity: "success",
        text: `Imported ${id}: ${Object.keys(puppet.parts).length} parts, ${
          Object.keys(puppet.animations).length
        } anims.${warnText}`,
      });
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

  const selectedDbCandidate = dbPick?.candidates.find(
    (c) => c.skeletonPath === dbPick.selectedPath,
  );

  const saveMeta = async (
    row: PuppetAsset,
    description: string,
    tags: string[],
  ) => {
    setBusy(true);
    setBanner(null);
    try {
      const next = rows.map((r) =>
        r.id === row.id ? { ...r, description, tags } : r,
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
        <Stack spacing={1.5}>
          <Stack direction={{ xs: "column", md: "row" }} spacing={1}>
            <TextField
              size="small"
              label="id"
              value={newId}
              onChange={(e) => setNewId(e.target.value)}
              helperText="pup_name · только для Create"
            />
            <TextField
              size="small"
              label="description"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              sx={{ flex: 1 }}
            />
            <TextField
              size="small"
              label="tags"
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
              placeholder="character, robot, plant"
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
          <Stack direction="row" spacing={1} flexWrap="wrap">
            <Button
              variant="outlined"
              disabled={busy}
              onClick={() => spineZipInputRef.current?.click()}
            >
              Import from Spine
            </Button>
            <input
              ref={spineZipInputRef}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void openSpineZipPicker(file);
              }}
            />
            <Button
              variant="outlined"
              disabled={busy}
              onClick={() => dbZipInputRef.current?.click()}
            >
              Import from DragonBones
            </Button>
            <input
              ref={dbZipInputRef}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void openDbZipPicker(file);
              }}
            />
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ alignSelf: "center" }}
            >
              Zip → превью → id/description/tags в модалке
            </Typography>
          </Stack>
        </Stack>
      </Paper>

      <Dialog
        open={Boolean(spinePick)}
        onClose={() => (!busy ? closeSpinePick() : undefined)}
        fullWidth
        maxWidth="md"
      >
        <DialogTitle>Choose Spine export</DialogTitle>
        <DialogContent dividers>
          {spinePick && (
            <Stack
              direction={{ xs: "column", md: "row" }}
              spacing={2}
              alignItems="stretch"
            >
              <Stack spacing={2} sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" color="text.secondary">
                  Сначала превью локально (без S3). Id, description и tags —
                  перед Import.
                </Typography>
                <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
                  <TextField
                    size="small"
                    label="id"
                    value={spinePick.importId}
                    onChange={(e) =>
                      setSpinePick({
                        ...spinePick,
                        importId: e.target.value,
                        metaError: null,
                      })
                    }
                    error={Boolean(spinePick.metaError)}
                    helperText={spinePick.metaError ?? "pup_name"}
                    sx={{ minWidth: 160 }}
                  />
                  <TextField
                    size="small"
                    label="description"
                    value={spinePick.importDesc}
                    onChange={(e) =>
                      setSpinePick({
                        ...spinePick,
                        importDesc: e.target.value,
                      })
                    }
                    sx={{ flex: 1 }}
                  />
                  <TextField
                    size="small"
                    label="tags"
                    value={spinePick.importTags}
                    onChange={(e) =>
                      setSpinePick({
                        ...spinePick,
                        importTags: e.target.value,
                      })
                    }
                    placeholder="character, robot"
                    sx={{ flex: 1 }}
                  />
                </Stack>
                {spinePick.spineProjects.length > 0 && (
                  <Alert severity="info">
                    In zip also: {spinePick.spineProjects.join(", ")}
                  </Alert>
                )}
                <FormControl>
                  <Typography variant="subtitle2" gutterBottom>
                    Export
                  </Typography>
                  <RadioGroup
                    value={spinePick.selectedPath}
                    onChange={(e) => selectSpineCandidate(e.target.value)}
                  >
                    {spinePick.candidates.map((c) => (
                      <FormControlLabel
                        key={c.skeletonPath}
                        value={c.skeletonPath}
                        control={<Radio />}
                        label={
                          <Box sx={{ py: 0.5 }}>
                            <Typography variant="body2" fontWeight={600}>
                              {c.label}
                              {/-ess$/i.test(c.label)
                                ? " (essential)"
                                : /-pro$/i.test(c.label)
                                  ? " (pro / meshes)"
                                  : ""}
                            </Typography>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                            >
                              {c.skeletonPath} · {c.boneCount} bones ·{" "}
                              {c.animNames.length
                                ? c.animNames.join(", ")
                                : "no anims"}
                            </Typography>
                          </Box>
                        }
                      />
                    ))}
                  </RadioGroup>
                </FormControl>
                {selectedCandidate &&
                  selectedCandidate.skinNames.filter((n) => n !== "default")
                    .length > 0 && (
                    <FormControl>
                      <Typography variant="subtitle2" gutterBottom>
                        Skin
                      </Typography>
                      <RadioGroup
                        value={spinePick.selectedSkin}
                        onChange={(e) => selectSpineSkin(e.target.value)}
                      >
                        {selectedCandidate.skinNames.map((name) => (
                          <FormControlLabel
                            key={name}
                            value={name}
                            control={<Radio size="small" />}
                            label={name}
                          />
                        ))}
                      </RadioGroup>
                    </FormControl>
                  )}
              </Stack>

              <Stack
                spacing={1.5}
                sx={{
                  width: { xs: "100%", md: 280 },
                  flexShrink: 0,
                }}
              >
                <Typography variant="subtitle2">Preview</Typography>
                <Box
                  sx={{
                    width: "100%",
                    aspectRatio: "1",
                    bgcolor: "action.hover",
                    borderRadius: 1,
                    border: "1px solid",
                    borderColor: "divider",
                    display: "grid",
                    placeItems: "center",
                    overflow: "hidden",
                  }}
                >
                  {spinePick.previewLoading ? (
                    <CircularProgress size={28} />
                  ) : spinePick.previewError ? (
                    <Typography
                      variant="caption"
                      color="error"
                      sx={{ p: 1, textAlign: "center" }}
                    >
                      {spinePick.previewError}
                    </Typography>
                  ) : spinePick.preview ? (
                    <SpineImportPlayPreview
                      atlasSrc={spinePick.preview.atlasUrl}
                      puppet={spinePick.preview.puppet}
                      animName={
                        spinePick.preview.puppet.animations[
                          spinePick.previewAnim
                        ]
                          ? spinePick.previewAnim
                          : Object.keys(
                              spinePick.preview.puppet.animations,
                            )[0] ?? ""
                      }
                    />
                  ) : (
                    <Typography variant="caption" color="text.secondary">
                      No preview
                    </Typography>
                  )}
                </Box>
                {spinePick.preview && (
                  <>
                    <FormControl size="small" fullWidth>
                      <InputLabel id="spine-preview-anim">Animation</InputLabel>
                      <Select
                        labelId="spine-preview-anim"
                        label="Animation"
                        value={
                          spinePick.preview.puppet.animations[
                            spinePick.previewAnim
                          ]
                            ? spinePick.previewAnim
                            : Object.keys(
                                spinePick.preview.puppet.animations,
                              )[0] ?? ""
                        }
                        onChange={(e) =>
                          setSpinePick({
                            ...spinePick,
                            previewAnim: String(e.target.value),
                          })
                        }
                      >
                        {Object.keys(spinePick.preview.puppet.animations).map(
                          (name) => (
                            <MenuItem key={name} value={name}>
                              {name}
                            </MenuItem>
                          ),
                        )}
                      </Select>
                    </FormControl>
                    <Typography variant="caption" color="text.secondary">
                      {Object.keys(spinePick.preview.puppet.parts).length} parts
                      ·{" "}
                      {
                        Object.keys(spinePick.preview.puppet.animations).length
                      }{" "}
                      anims
                      {spinePick.preview.skinName
                        ? ` · skin ${spinePick.preview.skinName}`
                        : ""}
                    </Typography>
                    {spinePick.preview.warnings.length > 0 && (
                      <Alert severity="warning" sx={{ py: 0 }}>
                        {spinePick.preview.warnings.slice(0, 3).join("; ")}
                        {spinePick.preview.warnings.length > 3
                          ? ` (+${spinePick.preview.warnings.length - 3})`
                          : ""}
                      </Alert>
                    )}
                  </>
                )}
              </Stack>
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={closeSpinePick}>
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={
              busy ||
              !spinePick?.preview ||
              spinePick.previewLoading ||
              Boolean(spinePick.previewError)
            }
            onClick={() => void confirmSpineImport()}
          >
            {busy ? "Importing…" : "Import"}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={Boolean(dbPick)}
        onClose={() => (!busy ? closeDbPick() : undefined)}
        fullWidth
        maxWidth="md"
      >
        <DialogTitle>Choose DragonBones export</DialogTitle>
        <DialogContent dividers>
          {dbPick && (
            <Stack
              direction={{ xs: "column", md: "row" }}
              spacing={2}
              alignItems="stretch"
            >
              <Stack spacing={2} sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" color="text.secondary">
                  Превью локально (bake без костей). Id, description и tags —
                  перед Import.
                </Typography>
                <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
                  <TextField
                    size="small"
                    label="id"
                    value={dbPick.importId}
                    onChange={(e) =>
                      setDbPick({
                        ...dbPick,
                        importId: e.target.value,
                        metaError: null,
                      })
                    }
                    error={Boolean(dbPick.metaError)}
                    helperText={dbPick.metaError ?? "pup_name"}
                    sx={{ minWidth: 160 }}
                  />
                  <TextField
                    size="small"
                    label="description"
                    value={dbPick.importDesc}
                    onChange={(e) =>
                      setDbPick({
                        ...dbPick,
                        importDesc: e.target.value,
                      })
                    }
                    sx={{ flex: 1 }}
                  />
                  <TextField
                    size="small"
                    label="tags"
                    value={dbPick.importTags}
                    onChange={(e) =>
                      setDbPick({
                        ...dbPick,
                        importTags: e.target.value,
                      })
                    }
                    placeholder="character, robot"
                    sx={{ flex: 1 }}
                  />
                </Stack>
                <FormControl>
                  <Typography variant="subtitle2" gutterBottom>
                    Export
                  </Typography>
                  <RadioGroup
                    value={dbPick.selectedPath}
                    onChange={(e) => selectDbCandidate(e.target.value)}
                  >
                    {dbPick.candidates.map((c) => (
                      <FormControlLabel
                        key={c.skeletonPath}
                        value={c.skeletonPath}
                        control={<Radio />}
                        label={
                          <Box sx={{ py: 0.5 }}>
                            <Typography variant="body2" fontWeight={600}>
                              {c.label}
                            </Typography>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                            >
                              {c.skeletonPath} · {c.boneCount} bones ·{" "}
                              {c.animNames.length
                                ? c.animNames.join(", ")
                                : "no anims"}
                            </Typography>
                          </Box>
                        }
                      />
                    ))}
                  </RadioGroup>
                </FormControl>
                {selectedDbCandidate &&
                  selectedDbCandidate.armatureNames.length > 1 && (
                    <FormControl>
                      <Typography variant="subtitle2" gutterBottom>
                        Armature
                      </Typography>
                      <RadioGroup
                        value={dbPick.selectedArmature}
                        onChange={(e) => selectDbArmature(e.target.value)}
                      >
                        {selectedDbCandidate.armatureNames.map((name) => (
                          <FormControlLabel
                            key={name}
                            value={name}
                            control={<Radio size="small" />}
                            label={name}
                          />
                        ))}
                      </RadioGroup>
                    </FormControl>
                  )}
              </Stack>

              <Stack
                spacing={1.5}
                sx={{
                  width: { xs: "100%", md: 280 },
                  flexShrink: 0,
                }}
              >
                <Typography variant="subtitle2">Preview</Typography>
                <Box
                  sx={{
                    width: "100%",
                    aspectRatio: "1",
                    bgcolor: "action.hover",
                    borderRadius: 1,
                    border: "1px solid",
                    borderColor: "divider",
                    display: "grid",
                    placeItems: "center",
                    overflow: "hidden",
                  }}
                >
                  {dbPick.previewLoading ? (
                    <CircularProgress size={28} />
                  ) : dbPick.previewError ? (
                    <Typography
                      variant="caption"
                      color="error"
                      sx={{ p: 1, textAlign: "center" }}
                    >
                      {dbPick.previewError}
                    </Typography>
                  ) : dbPick.preview ? (
                    <SpineImportPlayPreview
                      atlasSrc={dbPick.preview.atlasUrl}
                      puppet={dbPick.preview.puppet}
                      animName={
                        dbPick.preview.puppet.animations[dbPick.previewAnim]
                          ? dbPick.previewAnim
                          : Object.keys(dbPick.preview.puppet.animations)[0] ??
                            ""
                      }
                    />
                  ) : (
                    <Typography variant="caption" color="text.secondary">
                      No preview
                    </Typography>
                  )}
                </Box>
                {dbPick.preview && (
                  <>
                    <FormControl size="small" fullWidth>
                      <InputLabel id="db-preview-anim">Animation</InputLabel>
                      <Select
                        labelId="db-preview-anim"
                        label="Animation"
                        value={
                          dbPick.preview.puppet.animations[dbPick.previewAnim]
                            ? dbPick.previewAnim
                            : Object.keys(
                                dbPick.preview.puppet.animations,
                              )[0] ?? ""
                        }
                        onChange={(e) =>
                          setDbPick({
                            ...dbPick,
                            previewAnim: String(e.target.value),
                          })
                        }
                      >
                        {Object.keys(dbPick.preview.puppet.animations).map(
                          (name) => (
                            <MenuItem key={name} value={name}>
                              {name}
                            </MenuItem>
                          ),
                        )}
                      </Select>
                    </FormControl>
                    <Typography variant="caption" color="text.secondary">
                      {Object.keys(dbPick.preview.puppet.parts).length} parts ·{" "}
                      {Object.keys(dbPick.preview.puppet.animations).length}{" "}
                      anims · armature {dbPick.preview.armatureName}
                    </Typography>
                    {dbPick.preview.warnings.length > 0 && (
                      <Alert severity="warning" sx={{ py: 0 }}>
                        {dbPick.preview.warnings.slice(0, 3).join("; ")}
                        {dbPick.preview.warnings.length > 3
                          ? ` (+${dbPick.preview.warnings.length - 3})`
                          : ""}
                      </Alert>
                    )}
                  </>
                )}
              </Stack>
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={closeDbPick}>
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={
              busy ||
              !dbPick?.preview ||
              dbPick.previewLoading ||
              Boolean(dbPick.previewError)
            }
            onClick={() => void confirmDbImport()}
          >
            {busy ? "Importing…" : "Import"}
          </Button>
        </DialogActions>
      </Dialog>

      <TextField
        size="small"
        label="Filter"
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value);
          setPage(1);
        }}
        placeholder="id, description, tag…"
        sx={{ maxWidth: 360 }}
      />

      <ListPaginationBar
        page={page}
        totalPages={totalPages}
        pageSize={pageSize}
        total={total}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />

      {busy && rows.length === 0 ? (
        <CircularProgress size={24} />
      ) : (
        <Stack spacing={1}>
          {pagedItems.map((row) => (
            <PuppetRow
              key={row.id}
              row={row}
              hasAtlas={s3Set.has(row.id)}
              disabled={busy}
              onSaveMeta={(desc, tags) => void saveMeta(row, desc, tags)}
              onDelete={() => void removePuppet(row.id)}
            />
          ))}
          {pagedItems.length === 0 && (
            <Typography color="text.secondary">No puppets</Typography>
          )}
        </Stack>
      )}
    </Stack>
  );
}

function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;\n]/)) {
    const tag = part.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function PuppetRow(props: {
  row: PuppetAsset;
  hasAtlas: boolean;
  disabled: boolean;
  onSaveMeta: (description: string, tags: string[]) => void;
  onDelete: () => void;
}) {
  const { row, hasAtlas, disabled, onSaveMeta, onDelete } = props;
  const navigate = useNavigate();
  const [desc, setDesc] = useState(row.description);
  const [tagsText, setTagsText] = useState((row.tags ?? []).join(", "));
  const [puppet, setPuppet] = useState<PuppetData | null>(null);
  const [teamColorIndex, setTeamColorIndex] = useState(0);
  useEffect(() => setDesc(row.description), [row.description]);
  useEffect(() => setTagsText((row.tags ?? []).join(", ")), [row.tags]);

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
            {(row.tags ?? []).map((t) => (
              <Chip key={t} size="small" label={t} color="primary" variant="outlined" />
            ))}
            {animNames.map((n) => (
              <Chip key={`anim-${n}`} size="small" label={n} variant="outlined" />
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
            multiline
            minRows={2}
          />
          <TextField
            size="small"
            label="tags"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            fullWidth
            helperText="comma-separated"
          />
        </Stack>

        <Stack direction="row" spacing={1}>
          <Button
            size="small"
            disabled={
              disabled ||
              (desc === row.description &&
                tagsText === (row.tags ?? []).join(", "))
            }
            onClick={() => onSaveMeta(desc, parseTagsInput(tagsText))}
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

function SpineImportPlayPreview(props: {
  atlasSrc: string;
  puppet: PuppetData;
  animName: string;
}) {
  const { atlasSrc, puppet, animName } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(true);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const t0Ref = useRef(performance.now());

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
    };
    img.onerror = () => {
      imgRef.current = null;
    };
    img.src = atlasSrc;
    return () => {
      imgRef.current = null;
    };
  }, [atlasSrc]);

  useEffect(() => {
    t0Ref.current = performance.now();
  }, [animName, atlasSrc, puppet]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    const size = 256;
    canvas.width = size;
    canvas.height = size;

    const tick = () => {
      const img = imgRef.current;
      const ctx = canvas.getContext("2d");
      if (img && ctx) {
        const anim = puppet.animations[animName];
        const duration = Math.max(0.001, anim?.duration ?? 1);
        const elapsed = playing
          ? ((performance.now() - t0Ref.current) / 1000) % duration
          : 0;
        const poses = samplePuppetPose(puppet, animName, elapsed);
        ctx.clearRect(0, 0, size, size);
        ctx.imageSmoothingEnabled = false;
        const viewRect = resolvePuppetView(puppet, animName);
        if (viewRect) {
          const bw = Math.max(1, viewRect.w);
          const bh = Math.max(1, viewRect.h);
          const scale = Math.min(size / bw, size / bh) * 0.9;
          const ox = (size - bw * scale) / 2 - viewRect.x * scale;
          const oy = (size - bh * scale) / 2 - viewRect.y * scale;
          for (const p of poses) {
            if (p.opacity <= 0.001) continue;
            ctx.save();
            ctx.globalAlpha = Math.max(0, Math.min(1, p.opacity));
            ctx.translate(ox + p.x * scale, oy + p.y * scale);
            ctx.rotate(p.rotation);
            ctx.scale(scale * p.scaleX, scale * p.scaleY);
            drawPuppetPart(ctx, img, p, puppet.parts[p.name]?.tint);
            ctx.restore();
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [atlasSrc, puppet, animName, playing]);

  return (
    <Box sx={{ width: "100%", height: "100%", position: "relative" }}>
      <canvas
        ref={canvasRef}
        width={256}
        height={256}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "contain",
          imageRendering: "pixelated",
          display: "block",
        }}
      />
      <FormControlLabel
        control={
          <Checkbox
            size="small"
            checked={playing}
            onChange={(e) => {
              setPlaying(e.target.checked);
              t0Ref.current = performance.now();
            }}
          />
        }
        label="play"
        sx={{
          position: "absolute",
          left: 4,
          bottom: 0,
          m: 0,
          bgcolor: "rgba(0,0,0,0.35)",
          borderRadius: 0.5,
          px: 0.5,
          "& .MuiFormControlLabel-label": { fontSize: 12 },
        }}
      />
    </Box>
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

      const viewRect = resolvePuppetView(puppet, animName);
      if (!viewRect) return;
      const bw = Math.max(1, viewRect.w);
      const bh = Math.max(1, viewRect.h);
      const scale = Math.min(size / bw, size / bh) * 0.9;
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
