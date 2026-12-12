// Tipos trocados entre o processo principal e a interface.

export type GameSource = 'pasta' | 'steam' | 'manual' | 'playnite';

export interface Game {
  id: number;
  name: string;
  source: GameSource;
  exePath: string | null;
  args: string | null;
  workDir: string | null;
  installDir: string | null;
  steamAppId: number | null;
  /** SteamID64 da conta dona do jogo (campo LastOwner do appmanifest). */
  steamOwner: string | null;
  favorite: boolean;
  completed: boolean;
  completedAt: number | null;
  hidden: boolean;
  trackPlaytime: boolean;
  cover: string | null;
  hero: string | null;
  description: string | null;
  genres: string | null;
  developer: string | null;
  releaseDate: string | null;
  metadataAppId: number | null;
  addedAt: number;
  missing: boolean;
  /** Segundos somados: horas importadas + sessões registradas. */
  playtimeSeconds: number;
  /** Segundos jogados nas últimas 2 semanas (só sessões registradas). */
  recentSeconds: number;
  lastPlayed: number | null;
  running: boolean;
}

export interface Session {
  id: number;
  gameId: number;
  start: number;
  end: number;
  source: 'launcher' | 'vigia';
}

export interface DailyPlaytime {
  day: string; // AAAA-MM-DD
  seconds: number;
}

export interface MetadataCandidate {
  appId: number;
  name: string;
  image: string | null;
}

export interface Settings {
  watchedFolders: string[];
  steamPath: string | null;
  steamGridDbKey: string | null;
  startWithWindows: boolean;
  startMinimized: boolean;
  closeToTray: boolean;
  playnitePath: string | null;
}

export interface ImportResult {
  added: number;
  updated: number;
  skipped: number;
  messages: string[];
}

export interface LauncherEvent {
  type: 'library-changed' | 'game-started' | 'game-stopped' | 'toast';
  gameId?: number;
  message?: string;
}

export interface Api {
  listGames(): Promise<Game[]>;
  getGame(id: number): Promise<Game | null>;
  updateGame(id: number, patch: Partial<Pick<Game, 'name' | 'exePath' | 'args' | 'workDir' | 'favorite' | 'completed' | 'hidden' | 'trackPlaytime'>>): Promise<Game | null>;
  removeGame(id: number): Promise<void>;
  addGameManual(exePath: string): Promise<Game | null>;
  pickExe(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  launchGame(id: number): Promise<{ ok: boolean; message?: string }>;
  openFolder(id: number): Promise<void>;
  sessions(id: number): Promise<Session[]>;
  daily(id: number, days: number): Promise<DailyPlaytime[]>;
  searchMetadata(term: string): Promise<MetadataCandidate[]>;
  applyMetadata(id: number, appId: number): Promise<Game | null>;
  refreshMissingMetadata(): Promise<number>;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  rescan(): Promise<ImportResult>;
  importPlaynite(): Promise<ImportResult>;
  importSteamPlaytime(): Promise<ImportResult>;
  onEvent(cb: (e: LauncherEvent) => void): () => void;
}
