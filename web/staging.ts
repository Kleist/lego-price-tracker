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

export type RatingFilter = "all" | "unrated" | "yes" | "maybe" | "no";

export function filterSets(params: {
  sets: LegoSet[];
  getInterest: (setNum: string) => Interest | null;
  ratingFilter: RatingFilter;
  retiringOnly: boolean;
  minPieces: number;
  searchQuery: string;
}): LegoSet[] {
  const {
    sets,
    getInterest,
    ratingFilter,
    retiringOnly,
    minPieces,
    searchQuery,
  } = params;
  const q = searchQuery.trim().toLowerCase();

  return sets.filter((set) => {
    if (set.pieces < minPieces) return false;
    if (retiringOnly && !set.retiringSoon) return false;

    const interest = getInterest(set.setNum);
    if (ratingFilter === "unrated" && interest !== null) return false;
    if (ratingFilter === "yes" && interest !== "yes") return false;
    if (ratingFilter === "maybe" && interest !== "maybe") return false;
    if (ratingFilter === "no" && interest !== "no") return false;

    if (q) {
      const hay = `${set.setNum} ${set.name} ${set.theme}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
