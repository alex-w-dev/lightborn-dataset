import { useCallback, useEffect, useMemo, useState } from "react";
import {
  MenuItem,
  Pagination,
  Stack,
  TextField,
  Typography,
} from "@mui/material";

export const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZE_OPTIONS)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 20;

export function useListPagination<T>(items: readonly T[]) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState<PageSize>(DEFAULT_PAGE_SIZE);

  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize) || 1);
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  const setPageSize = useCallback((size: PageSize) => {
    setPageSizeState(size);
    setPage(1);
  }, []);

  const pagedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return items.slice(start, start + pageSize) as T[];
  }, [items, safePage, pageSize]);

  const pageOfIndex = useCallback(
    (index: number) => Math.floor(Math.max(0, index) / pageSize) + 1,
    [pageSize],
  );

  return {
    page: safePage,
    setPage,
    pageSize,
    setPageSize,
    totalPages,
    total,
    pagedItems,
    pageOfIndex,
  };
}

type ListPaginationBarProps = {
  page: number;
  totalPages: number;
  pageSize: PageSize;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: PageSize) => void;
};

export function ListPaginationBar({
  page,
  totalPages,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: ListPaginationBarProps) {
  const [pageInput, setPageInput] = useState(String(page));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  const commitPageInput = () => {
    const parsed = Number(pageInput.trim());
    if (!Number.isFinite(parsed)) {
      setPageInput(String(page));
      return;
    }
    const next = Math.max(1, Math.min(totalPages, Math.floor(parsed)));
    onPageChange(next);
    setPageInput(String(next));
  };

  return (
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      flexWrap="wrap"
      useFlexGap
    >
      <TextField
        select
        size="small"
        label="На стр."
        value={pageSize}
        onChange={(e) => onPageSizeChange(Number(e.target.value) as PageSize)}
        sx={{ minWidth: 96 }}
      >
        {PAGE_SIZE_OPTIONS.map((n) => (
          <MenuItem key={n} value={n}>
            {n}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        size="small"
        label="Страница"
        value={pageInput}
        onChange={(e) => setPageInput(e.target.value)}
        onBlur={commitPageInput}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitPageInput();
          }
        }}
        disabled={total === 0}
        inputProps={{
          inputMode: "numeric",
          pattern: "[0-9]*",
          min: 1,
          max: totalPages,
        }}
        sx={{ width: 96 }}
      />
      <Pagination
        count={totalPages}
        page={page}
        onChange={(_e, value) => onPageChange(value)}
        size="small"
        showFirstButton
        showLastButton
        disabled={total === 0}
      />
      <Typography variant="caption" color="text.secondary">
        {total === 0 ? "0" : `${from}–${to}`} из {total}
      </Typography>
    </Stack>
  );
}
