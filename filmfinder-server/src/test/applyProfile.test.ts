import { describe, it, expect } from "vitest";
import { applyProfile } from "../utils/applyProfile";
import type { Movie } from "../endpoints/movie/MovieModel";

const movie = (id: number, genreIds: number[]): Movie => ({
  id, title: `Film ${id}`, overview: "", releaseYear: 2000,
  rating: 8, posterUrl: null, genreIds,
});

const profile = { dislikedMovies: [2], watchedMovies: [3], dislikedGenres: [35] };

describe("applyProfile", () => {
  it("entfernt abgelehnte, gesehene und ausgeschlossene Genres", () => {
    const result = applyProfile(
      [movie(1, [18]), movie(2, [18]), movie(3, [18]), movie(4, [35])],
      profile,
    );
    expect(result.map((m) => m.id)).toEqual([1]);
  });

  it("lässt alles durch, wenn das Profil leer ist", () => {
    const result = applyProfile([movie(1, [18]), movie(2, [35])], {
      dislikedMovies: [], watchedMovies: [], dislikedGenres: [],
    });
    expect(result).toHaveLength(2);
  });
});
