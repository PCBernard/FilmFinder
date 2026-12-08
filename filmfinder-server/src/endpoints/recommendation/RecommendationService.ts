import type { Movie, SearchCriteria } from "../movie/MovieModel";
import { discoverMovies, findPersonId } from "../movie/MovieService";
import { computeAvailability, getSources, UNKNOWN, type Availability } from "../../utils/watchmodeClient";
import { GENRES } from "../../utils/tmdbClient";
import { applyProfile } from "../../utils/applyProfile";
import { getOrCreateProfile } from "../tasteProfile/TasteProfileService";

// Holt Kandidaten von TMDB. In Meilenstein 2 erzeugt die KI die SearchCriteria
// aus dem Nutzertext, danach folgt der Watchmode-Check für die Streamingdienste.
export async function getCandidates(c: SearchCriteria): Promise<Movie[]> {
  const params: Record<string, string> = {
    sort_by: "vote_average.desc",
    "vote_count.gte": "300",   // verhindert Exoten mit 10/10 bei 3 Stimmen
    include_adult: "false",
  };
  if (c.genreIds?.length) params.with_genres = c.genreIds.join(",");
  if (c.minRating) params["vote_average.gte"] = String(c.minRating);
  if (c.personName) {
    const id = await findPersonId(c.personName);
    if (id) params.with_cast = String(id);
  }
  return discoverMovies(params);
}

export async function recommend(userId: string, criteria: SearchCriteria, limit = 10): Promise<Movie[]> {
  const profile = await getOrCreateProfile(userId);
  const candidates = await getCandidates(criteria);
  return applyProfile(candidates, profile).slice(0, limit);
}

// Ablauf: TMDB liefert Kandidaten, danach prüft Watchmode nur für diese wenigen Filme,
// ob sie bei den Diensten des Nutzers laufen.
export type MovieWithAvailability = Movie & { availability: Availability };
const RANK = { stream: 0, rentbuy: 1, unknown: 2, none: 3 };

export async function searchWithAvailability(
  userId: string, criteria: SearchCriteria, onlyAvailable = false, limit = 8,
): Promise<MovieWithAvailability[]> {
  const profile = await getOrCreateProfile(userId);
  const excluded = criteria.excludeGenreIds ?? [];
  const candidates = applyProfile(
    (await getCandidates({ ...criteria, minRating: criteria.minRating ?? profile.minCriticScore / 10 }))
      .filter((m) => !m.genreIds.some((g) => excluded.includes(g))),
    profile,
  ).slice(0, 12);
  const checked = await Promise.all(candidates.map(async (m) => {
    try {
      return { ...m, availability: computeAvailability(await getSources(m.id), profile) };
    } catch (e) {
      console.warn("Watchmode:", (e as Error).message);
      return { ...m, availability: UNKNOWN };
    }
  }));
  checked.sort((a, b) => RANK[a.availability.status] - RANK[b.availability.status]);
  return (onlyAvailable ? checked.filter((m) => m.availability.status !== "none") : checked).slice(0, limit);
}
