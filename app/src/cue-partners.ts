import type { CuePartner } from "./cue-session";

const STORAGE_KEY = "nemu.cuePartners";

export function readPartners(): CuePartner[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(data)) return [];

    const partners: CuePartner[] = [];
    for (const row of data) {
      if (typeof row?.name !== "string") continue;
      const features = typeof row.features === "string" ? row.features : row.interest;
      if (typeof features === "string") partners.push({ name: row.name, features });
    }
    return partners;
  } catch {
    return [];
  }
}

function samePartner(a: CuePartner, b: CuePartner): boolean {
  return a.name === b.name && (a.name !== "" || a.features === b.features);
}

export function savePartner(partners: CuePartner[], partner: CuePartner, previous: CuePartner | null | undefined) {
  const remaining = partners.filter(candidate =>
    !samePartner(candidate, partner) && !(previous && samePartner(candidate, previous))
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify([...remaining, partner]));
}
