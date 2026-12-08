import { ChatOllama } from "@langchain/ollama";
import { ChatPromptTemplate } from "@langchain/core/prompts";
import { z } from "zod";
import { GENRES } from "../../utils/tmdbClient";
import type { SearchCriteria } from "../movie/MovieModel";
import { getMoviesByIds } from "../movie/MovieService";
import { getOrCreateProfile } from "../tasteProfile/TasteProfileService";
import { searchWithAvailability, type MovieWithAvailability } from "./RecommendationService";

// Das Modell wird erst beim ersten Aufruf erzeugt (liest DEEPSEEK_API_KEY aus der .env)
let _llm: ChatOllama | undefined;
const getLlm = () =>
  (_llm ??= new ChatOllama({
    model: process.env.LLM_MODEL ?? "qwen2.5:7b", 
    temperature: 0.3,
    baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
  }));
const GENRE_NAMES = Object.keys(GENRES) as [string, ...string[]];

// ---------- Schritt 1: Nutzertext -> Suchkriterien ----------
const CriteriaSchema = z.object({
  genres: z.array(z.enum(GENRE_NAMES)).describe("Gewünschte Genres, auch aus der Stimmung abgeleitet"),
  excludeGenres: z.array(z.enum(GENRE_NAMES)).describe("Genres, die der Nutzer jetzt nicht sehen will"),
  personName: z.string().nullable().describe("Gewünschter Schauspieler oder Regisseur, sonst null"),
  minRating: z.number().nullable().describe("Mindestbewertung 0-10, nur wenn Qualität betont wird (z. B. preisgekrönt = 7.5), sonst null"),
});

const criteriaPrompt = ChatPromptTemplate.fromMessages([
  ["system",
    `Du extrahierst Suchkriterien für eine Filmdatenbank aus der Nachricht eines Nutzers.
Erfinde keine Filmtitel. Erlaubte Genres: ${GENRE_NAMES.join(", ")}.
Leite aus der Stimmung passende Genres ab (z. B. düster -> krimi, thriller; Freunde zu Besuch -> komödie).
Lieblingsfilme des Nutzers: {favorites}. Dealbreaker des Nutzers: {dealbreakers}.
Nicht Genannte Felder: leere Liste bzw. null.`],
  ["human", "{message}"],
]);

// ---------- Schritt 2: echte Kandidaten -> verständliche Empfehlung ----------
const ExplainSchema = z.object({
  summary: z.string().describe("Ein bis zwei einleitende Sätze auf Deutsch"),
  items: z.array(z.object({
    id: z.number().describe("TMDB-ID aus der Kandidatenliste"),
    fits: z.boolean().describe("false, wenn der Film gegen Wünsche oder Dealbreaker des Nutzers verstößt"),
    reason: z.string().describe("1-2 Sätze auf Deutsch, warum der Film passt"),
  })),
});

const explainPrompt = ChatPromptTemplate.fromMessages([
  ["system",
    `Du bist ein Film-Kurator. Du bekommst Kandidaten aus einer echten Datenbank.
Empfiehl ausschließlich diese Filme und erfinde keine weiteren. Nutze nur Informationen aus der Liste.
Setze fits=false, wenn ein Film gegen Wünsche oder Dealbreaker des Nutzers verstößt (z. B. falsches Genre oder Herkunftsland).
Begründe sonst kurz, warum er passt (Stimmung, Rating, Lieblingsfilme, Schauspieler).`],
  ["human",
    `Nachricht des Nutzers: {message}
Lieblingsfilme: {favorites}
Lieblingspersonen: {people}
Dealbreaker: {dealbreakers}

Kandidaten:
{movies}`],
]);

const line = (m: MovieWithAvailability) =>
  `${m.id} | ${m.title} (${m.releaseYear ?? "?"}) | Rating ${m.rating.toFixed(1)} | ${m.overview.slice(0, 220)} | ` +
  `Verfügbar: ${m.availability.onMyServices.join(", ") || "nur Leihen/Kaufen"}`;

export async function chat(userId: string, message: string) {
  const profile = await getOrCreateProfile(userId);
  const favorites = (await getMoviesByIds(profile.favoriteMovies.slice(0, 5))).map((m) => m.title);
  const ctx = {
    favorites: favorites.join(", ") || "keine",
    people: profile.favoritePeople.join(", ") || "keine",
    dealbreakers: profile.dealbreakers.join("; ") || "keine",
  };

  // 1) KI extrahiert Kriterien (als strukturiertes Objekt, nicht als Freitext)
  const c = await criteriaPrompt.pipe(getLlm().withStructuredOutput(CriteriaSchema, { name: "SearchCriteria" }))
    .invoke({ message, ...ctx });
  console.log("[LLM] Kriterien:", JSON.stringify(c));

  // 2) Server holt echte Filme (TMDB) und prüft die Streamingdienste (Watchmode)
  const toIds = (names: string[]) => names.map((n) => GENRES[n]);
  const criteria: SearchCriteria = {
    genreIds: toIds(c.genres),
    excludeGenreIds: toIds(c.excludeGenres),
    personName: c.personName ?? undefined,
    minRating: c.minRating ?? undefined,
  };
  const candidates = await searchWithAvailability(userId, criteria, true, 8);
  if (!candidates.length) {
    return { reply: "Dazu habe ich bei deinen Diensten nichts Passendes gefunden. Versuch es mit anderen Wünschen.", movies: [] };
  }

  // 3) KI verpackt die Kandidaten und begründet sie
  const r = await explainPrompt.pipe(getLlm().withStructuredOutput(ExplainSchema, { name: "Recommendations" }))
    .invoke({ message, ...ctx, movies: candidates.map(line).join("\n") });
  const byId = new Map(r.items.map((i) => [i.id, i]));
  const movies = candidates
    .filter((m) => byId.get(m.id)?.fits !== false)
    .map((m) => ({ ...m, reason: byId.get(m.id)?.reason }))
    .slice(0, 5);
  return { reply: r.summary, movies };
}
