// PC の手入れ（pc-care.ts）の、数え方と文だけの部分
export type Folder = { name: string; path: string; size: number; children: Folder[] };
export type Drive = { path: string; total: number; free: number };
export type Usage = { drive: Drive; folders: Folder[] };
export type Row = { name: string; path: string; size: number; share: number; children: Row[] };

export function formatSize(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** 表の行。share は、ドライブ全体に占める割合（0〜1）。フォルダに出ない残りと、空きを最後に足す */
export function usageRows({ drive, folders }: Usage): Row[] {
  const share = (size: number) => (drive.total > 0 ? Math.min(1, size / drive.total) : 0);
  const row = (folder: Folder): Row => ({
    name: folder.name,
    path: folder.path,
    size: folder.size,
    share: share(folder.size),
    children: folder.children.map(row),
  });
  const rest = Math.max(0, drive.total - drive.free - folders.reduce((sum, folder) => sum + folder.size, 0));
  return [
    ...folders.map(row),
    { name: "そのほか（小さいフォルダと、見られなかった分）", path: "", size: rest, share: share(rest), children: [] },
    { name: "空き", path: "", size: drive.free, share: share(drive.free), children: [] },
  ];
}

export function lastCleanText(last: { at: number; count: number; bytes: number } | null): string {
  if (!last) return "まだ自動で片づけていません。";
  const when = new Date(last.at * 1000).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
  return last.count > 0
    ? `前回（${when}）は ${last.count} 個を消して、${formatSize(last.bytes)} 空けました。`
    : `前回（${when}）は、消すものがありませんでした。`;
}
