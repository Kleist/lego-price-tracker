import type {
  Interest,
  LegoSet,
  PreferencesFile,
  SetPreference,
} from "../src/types.ts";

export interface StagedRating {
  interest: Interest;
  maxPriceDkk?: number;
  note?: string;
}

export function mergePreferences(
  base: PreferencesFile,
  staged: Record<string, StagedRating>,
): PreferencesFile {
  const combined: Record<string, SetPreference> = { ...base.sets };

  for (const [setNum, rating] of Object.entries(staged)) {
    const prev = combined[setNum];
    const next: SetPreference = {
      interest: rating.interest,
    };
    const maxPrice = rating.maxPriceDkk ?? prev?.maxPriceDkk;
    const note = rating.note ?? prev?.note;
    if (maxPrice !== undefined) next.maxPriceDkk = maxPrice;
    if (note !== undefined && note.trim().length > 0) next.note = note.trim();
    combined[setNum] = next;
  }

  const sortedSets: Record<string, SetPreference> = {};
  for (const key of Object.keys(combined).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  )) {
    const val = combined[key];
    if (val) sortedSets[key] = val;
  }

  return {
    _comment:
      base._comment ??
      "Rate LEGO sets by set number (without -1 suffix). interest: 'yes' | 'maybe' | 'no'. Optional maxPriceDkk and note.",
    sets: sortedSets,
  };
}

export function formatCompactRatings(
  staged: Record<string, StagedRating>,
): string {
  return Object.entries(staged)
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([setNum, r]) => {
      const extra: string[] = [];
      if (r.maxPriceDkk !== undefined) extra.push(`max ${r.maxPriceDkk} kr`);
      if (r.note) extra.push(r.note);
      return extra.length > 0
        ? `${setNum}: ${r.interest} (${extra.join(", ")})`
        : `${setNum}: ${r.interest}`;
    })
    .join("\n");
}

export function getUnratedQueue(
  allSets: LegoSet[],
  baseSets: Record<string, SetPreference>,
  staged: Record<string, StagedRating>,
  skipped: Set<string>,
): LegoSet[] {
  return allSets.filter(
    (s) =>
      !s.retired &&
      !Object.prototype.hasOwnProperty.call(baseSets, s.setNum) &&
      !Object.prototype.hasOwnProperty.call(staged, s.setNum) &&
      !skipped.has(s.setNum),
  );
}

export type RatingOption = "unrated" | "yes" | "maybe" | "no";

export function filterSets(params: {
  sets: LegoSet[];
  getInterest: (setNum: string) => Interest | null;
  selectedRatings: ReadonlySet<RatingOption>;
  retiringOnly: boolean;
  minPieces: number;
  searchQuery: string;
}): LegoSet[] {
  const {
    sets,
    getInterest,
    selectedRatings,
    retiringOnly,
    minPieces,
    searchQuery,
  } = params;
  const q = searchQuery.trim().toLowerCase();

  return sets.filter((set) => {
    if (set.pieces < minPieces) return false;
    if (retiringOnly && !set.retiringSoon) return false;

    if (selectedRatings.size > 0) {
      const rating: RatingOption = getInterest(set.setNum) ?? "unrated";
      if (!selectedRatings.has(rating)) return false;
    }

    if (q) {
      const hay = `${set.setNum} ${set.name} ${set.theme}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export type SortMode =
  | "pieces-desc"
  | "drop-7d"
  | "drop-30d"
  | "vs-list-asc"
  | "vs-list-desc"
  | "vs-median-asc"
  | "vs-median-desc";

function compareNullableNumber(
  a: number | null | undefined,
  b: number | null | undefined,
  direction: "asc" | "desc",
): number {
  const aValid = typeof a === "number" && Number.isFinite(a);
  const bValid = typeof b === "number" && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return direction === "asc" ? a - b : b - a;
}

export function sortSets(sets: LegoSet[], mode: SortMode): LegoSet[] {
  if (mode === "pieces-desc") return sets;
  const copy = [...sets];
  copy.sort((a, b) => {
    let cmp = 0;
    if (mode === "drop-7d") {
      cmp = compareNullableNumber(a.pctChange7d, b.pctChange7d, "asc");
    } else if (mode === "drop-30d") {
      cmp = compareNullableNumber(a.pctChange30d, b.pctChange30d, "asc");
    } else if (mode === "vs-list-asc") {
      cmp = compareNullableNumber(a.pctVsListPrice, b.pctVsListPrice, "asc");
    } else if (mode === "vs-list-desc") {
      cmp = compareNullableNumber(a.pctVsListPrice, b.pctVsListPrice, "desc");
    } else if (mode === "vs-median-asc") {
      cmp = compareNullableNumber(a.pctVsMedian1y, b.pctVsMedian1y, "asc");
    } else if (mode === "vs-median-desc") {
      cmp = compareNullableNumber(a.pctVsMedian1y, b.pctVsMedian1y, "desc");
    }
    if (cmp !== 0) return cmp;
    return b.pieces - a.pieces;
  });
  return copy;
}
