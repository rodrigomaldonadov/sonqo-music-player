export interface TrackArtist {
  name: string;
  id?: string | null;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  artists?: TrackArtist[];
  duration: string;
  thumbnail: string;
  album?: string | null;
  artistId?: string | null;
  albumId?: string | null;
}

export interface Playlist {
  id: string;
  title: string;
  count: number;
}

export interface LocalPlaylist {
  id: string;
  title: string;
  tracks: Track[];
  createdAt?: string;
  updatedAt?: string;
}

export interface StreamCacheEntry {
  url: string;
  at: number;
}

export interface StreamAlternative {
  track: Track;
  url: string;
}

export interface TransitionPlan {
  crossfadeMs: number;
  transitionAt: number;
  startAt?: number;
  duration: number;
  analyzed: boolean;
  outroStart?: number | null;
}

export interface PersistedState {
  queue: Track[];
  currentIndex: number;
  volume: number;
  cookiesPath?: string | null;
  recent?: Track[];
  streamCache?: Record<string, StreamCacheEntry>;
  playbackRate?: number | null;
  normalizationLufs?: number | null;
  outputDeviceId?: string | null;
  crossfadeMode?: "auto" | number | null;
  listeningStats?: ListeningStats | null;
  localPlaylists?: LocalPlaylist[];
}

export interface LyricLineData {
  time: number;
  text: string;
}

export interface Lyrics {
  lines: LyricLineData[];
  synced: boolean;
  source?: string | null;
}

export type View = "search" | "home" | "library" | "detail";

export interface ArtistPage {
  kind: "artist";
  name: string;
  thumbnail: string;
  subscribers?: string | null;
  popular: Track[];
  albums: Array<{ title: string; browseId: string; year?: string | null; thumbnail: string }>;
}

export interface AlbumPage {
  kind: "album";
  name: string;
  artist: string;
  artistId?: string | null;
  year?: string | null;
  thumbnail: string;
  tracks: Track[];
}

export type DetailPage = ArtistPage | AlbumPage;

export interface ListeningEntry {
  title: string;
  artist: string;
  thumbnail: string;
  plays: number;
  seconds: number;
}
export interface ListeningStats {
  items: Record<string, ListeningEntry>;
  weeks: Record<string, number>;
  years: Record<string, number>;
}
