import { invoke } from "@tauri-apps/api/core";
import type { Lyrics, PersistedState, Playlist, StreamAlternative, Track, TransitionPlan } from "./types";

export const api = {
  search: (query: string) => invoke<Track[]>("search", { query }),
  resolveStream: (id: string) => invoke<string>("resolve_stream", { id }),
  findAlternatives: (videoId: string, title: string, artist: string, duration: string, album: string | null) =>
    invoke<StreamAlternative[]>("find_alternatives", { videoId, title, artist, duration, album }),
  updateYtdlp: (force = false) => invoke<{ updated: boolean; version: string; error?: string }>("update_ytdlp", { force }),
  backupExport: (path: string, json: string) => invoke("backup_export", { path, json }),
  backupImport: (path: string) => invoke<string>("backup_import", { path }),
  artistPage: (browseId: string) => invoke<unknown>("artist_page", { browseId }),
  resolveArtist: (name: string) => invoke<{ id: string; name: string }>("resolve_artist", { name }),
  resolveAlbum: (videoId: string, title: string, artist: string) => invoke<{ id: string; name: string }>("resolve_album", { videoId, title, artist }),
  albumPage: (browseId: string) => invoke<unknown>("album_page", { browseId }),
  getState: () => invoke<PersistedState>("get_state"),
  saveState: (state: PersistedState) => invoke("save_state", { state }),
  setCookies: (path: string | null) => invoke("set_cookies", { path }),
  clearCookies: () => invoke("clear_cookies"),
  exportDiagnostics: (path: string) => invoke("export_diagnostics", { path }),
  startAudioProxy: (videoId: string, gains: number[]) => invoke<string>("start_audio_proxy", { videoId, gains }),
  stopAudioProxy: () => invoke("stop_audio_proxy"),
  playlists: () => invoke<Playlist[]>("playlists"),
  playlistTracks: (id: string) => invoke<Track[]>("playlist_tracks", { id }),
  history: () => invoke<Track[]>("history"),
  liked: () => invoke<Track[]>("liked"),
  lyrics: (id: string) => invoke<Lyrics>("lyrics", { id }),
  trackLoudness: (id: string) => invoke<{ loudnessLkfs: number | null }>("track_loudness", { id }),
  analyzeTransition: (id: string) => invoke<TransitionPlan>("analyze_transition", { id }),
  rateTrack: (id: string, rating: "like" | "dislike" | "remove") =>
    invoke<string>("account_action", { action: rating, videoId: id }).then((raw) => {
      const result = JSON.parse(raw) as { error?: string };
      if (result.error) throw new Error(result.error);
      return result;
    }),
  suggestions: (id: string) => invoke<Track[]>("suggestions", { id }),
  accountPlaylists: () =>
    invoke<string>("account_action", { action: "playlists" }).then((raw) => {
      const result = JSON.parse(raw) as { error?: string } | Playlist[];
      if (!Array.isArray(result)) throw new Error(result.error ?? "No se pudieron cargar las playlists");
      return result;
    }),
  openLogin: () => invoke("open_login"),
  closeLogin: () => invoke("close_login"),
  finishLogin: () => invoke<boolean>("finish_login"),
};
