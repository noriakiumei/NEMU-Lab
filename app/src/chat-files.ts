// チャットでのファイルの受け渡しの、画面の部分（バックエンドは src-tauri/src/files.rs）。
// 送る前の、足せるかどうかの決まり。発言に出すカードは file-cards.ts。

/** files.rs の Card と同じ */
export type FileCard = { name: string; path: string };

/** 1 つの大きさの上限（files.rs の RECEIVE_MAX と同じ） */
export const FILE_MAX = 100 * 1024 * 1024;
/** 1 回に渡せる数の上限 */
export const FILES_MAX = 10;

const PHOTO = /^image\/(png|jpeg|webp|gif)$/;

/** 写真として渡せる形か（ほかの画像は、ファイルとして渡す） */
export const isPhoto = (file: { type: string }): boolean => PHOTO.test(file.type);

/** 選ばれたものを、写真（1 枚だけ）とファイルに分ける。写真がもうあれば、2 枚目からはファイルとして渡す */
export function sortPicked<T extends { type: string }>(picked: readonly T[], hasPhoto: boolean): { photo: T | null; files: T[] } {
  const photo = hasPhoto ? null : (picked.find(isPhoto) ?? null);
  return { photo, files: picked.filter((file) => file !== photo) };
}

/** 足せるものだけを足す。足せなかったものがあれば、その理由も返す */
export function addFiles<T extends { name: string; size: number }>(now: readonly T[], more: readonly T[]): { files: T[]; problem: string | null } {
  const big = more.find((file) => file.size > FILE_MAX);
  const fit = more.filter((file) => file.size <= FILE_MAX);
  const files = [...now, ...fit].slice(0, FILES_MAX);
  if (big) return { files, problem: `「${big.name}」は大きすぎます（100MB まで）` };
  return { files, problem: now.length + fit.length > FILES_MAX ? `1 回に渡せるのは ${FILES_MAX} 個までです` : null };
}
