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
  /** Conta escolhida à mão (vence o LastOwner). */
  steamAccount: string | null;
  /** Ids das tags criadas pelo usuário. */
  tags: number[];
  /** Horas de antes do launcher definidas à mão (segundos), ou null para usar as importadas. */
  playtimeManual: number | null;
  /** Horas de antes do launcher que estão valendo (segundos). */
  importedSeconds: number;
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
  /** ID na fonte: appid da Steam ou id da IGDB */
  appId: number;
  name: string;
  image: string | null;
  /** de onde vem: Steam (padrão) ou IGDB (jogos de qualquer plataforma: console, ports, emulador) */
  fonte?: 'steam' | 'igdb';
  plataformas?: string | null;
  ano?: number | null;
}

export interface SaveVersion {
  name: string;
  createdAt: number;
  size: number;
  local: boolean;
  /** Destinos na nuvem onde a versão está. */
  remotes: string[];
}

/** Tempo para zerar (IGDB), em segundos: jogando corrido / normal / 100%. */
export interface TempoZerar { igdbId: number; nome: string; url: string | null; correndo: number | null; normal: number | null; completo: number | null; jogadores: number }

/** Pasta que o jogo alterou durante a sessão e que pode ser a do save. */
export interface SaveSugestao { pasta: string; arquivos: string[]; total: number; nota: number; alterado: number }
/**
 * Aviso de save: 'nao-encontrado' = o launcher não acha save nenhum (nada vai para a nuvem);
 * 'nao-mudou' = jogou um tempo e o save conhecido não mudou (o repack pode salvar em outro lugar).
 */
export interface SaveAlerta { tipo: 'nao-encontrado' | 'nao-mudou'; quando: number; minutos: number; sugestoes: SaveSugestao[] }

export interface SaveInfo {
  /** aviso para mostrar com destaque na tela do jogo (null = tudo certo) */
  alerta: SaveAlerta | null;
  locations: string[];
  registry: string[];
  fileCount: number;
  totalBytes: number;
  manualPaths: string[];
  lastBackup: string | null;
  pendingUpload: boolean;
  versions: SaveVersion[];
  remoteErrors: string[];
  remotesConfigured: string[];
}

export interface CloudStatus {
  /** Pasta (local ou de rede) onde os saves são copiados. */
  folder: { path: string | null; suggested: string | null };
  drive: { connected: boolean; rcloneFound: boolean; ludusaviLoginFound: boolean };
  deps: DepStatus;
}

/** Ferramentas que o launcher baixa sozinho quando faltam. */
export interface DepStatus {
  rclone: { state: 'verificando' | 'pronto' | 'baixando' | 'erro'; path: string | null; version: string | null; error: string | null; progress?: number };
}

export interface StoreSource {
  id: number;
  name: string;
  url: string;
  enabled: boolean;
  lastFetch: number | null;
  lastError: string | null;
  itemCount: number;
  /** Fonte do Hydra consultada pela API dele (não é baixada inteira). */
  viaHydra: boolean;
}

export interface StoreOption {
  /** 'l:<id>' para itens do índice local, 'h:<id>' para opções vindas da API do Hydra. */
  id: string;
  title: string;
  source: string;
  uris: string[];
  uploadDate: string | null;
  fileSize: string | null;
  sizeBytes: number | null;
  password?: string | null;
}

export interface StoreGroup {
  key: string;
  name: string;
  options: StoreOption[];
  /** Jogo da Steam: as opções das fontes do Hydra são carregadas ao abrir. */
  appId?: number;
  image?: string | null;
}

export interface StoreHomeItem {
  appId: number;
  name: string;
  cover: string | null;
  header: string | null;
  hero: string | null;
  description: string | null;
  genres: string[];
}

export interface StoreHomeSection {
  id: string;
  title: string;
  items: StoreHomeItem[];
}

export interface DebridInfo { configured: boolean; ok: boolean; user?: string; premium?: boolean; expires?: string | null; error?: string }

export interface DownloadItem {
  id: number;
  title: string;
  source: string;
  status: 'na fila' | 'preparando' | 'baixando' | 'pausado' | 'extraindo' | 'verificando' | 'concluído' | 'erro';
  /** Andamento no Real-Debrid/TorBox (ex.: "Real-Debrid baixando o torrent: 40%"). */
  note: string | null;
  /** 'http', 'torrent' ou 'debrid'. */
  kind: string;
  error: string | null;
  file: string | null;
  total: number | null;
  done: number;
  speed: number;
  createdAt: number;
  extractedDir: string | null;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  notes: string;
  assetUrl: string | null;
  assetSize: number | null;
  /** Rodando como .exe portátil (troca o próprio .exe) ou instalado (roda o instalador). */
  portable: boolean;
}

export interface LudusaviStatus {
  running: boolean;
  progress: { index: number; total: number; game: string; step: string } | null;
  result: { imported: string[]; already: number; unmatched: string[]; uploadErrors: string[]; items: { backup: string; game: string; status: string; places: string[]; errors: string[] }[]; note?: string } | null;
  error: string | null;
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

export interface SteamAccountInfo {
  steamId64: string;
  accountName: string;
  personaName: string;
  /** Está na Steam do launcher (pode trocar sozinho)? */
  inOwnSteam: boolean;
  /** Está na Steam principal? */
  inMainSteam: boolean;
  isMainAccount: boolean;
  /** Conta usada pelo launcher (logada na Steam do launcher ou dona de jogo instalado, e não tirada). */
  inLauncher: boolean;
  games: number;
}

export interface TagInfo { id: number; name: string; color: string | null; count: number }

/** Jogo de uma conta Steam (instalado ou não). */
export interface SteamLibItem {
  appId: number;
  name: string;
  installed: boolean;
  gameId: number | null;
  playtimeSeconds: number;
  steamId: string;
  account: string;
  origin: string;
}

export interface SteamOwnedGame {
  appId: number;
  name: string;
  family: boolean;
  installed: boolean;
  gameId: number | null;
  playtimeSeconds: number;
}

export interface SteamStatus {
  mainSteamPath: string | null;
  mainAccount: string | null;
  ownDir: string;
  ownPrepared: boolean;
  ownBootstrapped: boolean;
  busy: { kind: 'jogo' | 'login'; gameId: number | null; offline: boolean } | null;
  /** O usuário já escolheu a conta principal? */
  mainChosen: boolean;
  accounts: SteamAccountInfo[];
}

// ---- Niw Input (controle) ----
export type NiwInputModo = 'ligado' | 'desligado';
/** Para quais jogos o Niw Input liga sozinho. */
export type NiwInputPadrao = 'repacks' | 'todos' | 'nenhum';

/** Overlay dentro do jogo (pela DLL do Niw Input). pos: 0 sup. esquerdo, 1 sup. direito, 2 inf. esquerdo, 3 inf. direito. */
export interface OverlayConfig { fps: boolean; pos: 0 | 1 | 2 | 3 }
/** Overlay de um jogo: padrão (segue as Configurações), ligado ou desligado só nele. */
export type OverlayModo = 'padrao' | 'ligado' | 'desligado';
/** "Abrir este jogo sempre assim" (menu Shift+F1): o que o jogo abre sozinho nas próximas sessões. fator: 0 Qualidade, 1 Desempenho. */
export interface OverlayLembrar { fps: boolean; pos: 0 | 1 | 2 | 3; escala: boolean; quadros: boolean; fator: 0 | 1 }
export interface OverlayJogo { modo: OverlayModo; lembrar: OverlayLembrar | null }
/** Situação do overlay de um jogo: ligado de verdade (já contando anti-cheat e padrões) e por que não, se for o caso. */
export interface OverlayJogoEstado { cfg: OverlayJogo; ligado: boolean; motivo?: string }
export interface NiwInputStatus {
  modo: NiwInputModo | 'padrao';
  ligado: boolean;
  disponivel: boolean;
  motivo?: string;
  /** O que aconteceu na última vez que o jogo abriu com o Niw Input. */
  ultima: null | {
    quando: number; injetado: boolean; xinput: boolean; nativo: boolean; escondido: boolean; wgi: boolean; overlay: boolean;
    /** mapa oficial do Steam Input carregado / o jogo usou o sistema de ações (respondido pelo Niw Input) */
    siapiMapa: boolean; siapiUsado: boolean;
    controles: string[]; consultas: number; conectado: number; botoes: boolean; xboxSistema: number; linhas: string[];
  };
}
/** Uma leitura do teste ao vivo: controles PlayStation lidos, controles Xbox reais e as 4 posições da XInput. */
export interface NiwInputLeitura {
  ps: number;
  xbox: number;
  posicoes: (null | { b: number; lt: number; rt: number; lx: number; ly: number; rx: number; ry: number })[];
}

/** Um resto do jogo encontrado pela desinstalação (pasta, save, dados, registro, atalho). */
export type RestoTipo = 'pasta-jogo' | 'steam' | 'save' | 'dados' | 'registro' | 'atalho';
export interface RestoItem {
  id: string;
  tipo: RestoTipo;
  caminho: string;
  rotulo: string;
  bytes: number;
  /** precisa de permissão de administrador (o Windows pede uma vez para todos) */
  admin: boolean;
  marcado: boolean;
  /** motivo para nunca apagar (saves): aparece na lista, mas não dá para marcar */
  mantido?: string;
}
export interface DesinstalarOpcoes { ids: string[]; tirarDaBiblioteca: boolean }
export interface DesinstalarResultado { ok: boolean; apagados: number; liberados: number; falhas: string[]; savesGuardados?: string; message?: string }

export interface LauncherEvent {
  type: 'library-changed' | 'game-started' | 'game-stopped' | 'toast' | 'steam-changed' | 'saves-changed' | 'downloads-changed' | 'store-changed' | 'update-available' | 'update-progress' | 'ludusavi' | 'deps' | 'niwinput-teste' | 'abrir-jogo';
  gameId?: number;
  message?: string;
  progress?: number;
  leitura?: NiwInputLeitura;
}

export interface Api {
  listGames(): Promise<Game[]>;
  getGame(id: number): Promise<Game | null>;
  updateGame(id: number, patch: Partial<Pick<Game, 'name' | 'exePath' | 'args' | 'workDir' | 'favorite' | 'completed' | 'hidden' | 'trackPlaytime' | 'playtimeManual'>>): Promise<Game | null>;
  setMainSteamAccount(steamId64: string): Promise<SteamStatus>;
  steamOwned(): Promise<SteamOwnedGame[]>;
  /** Jogos da conta principal ou das contas do launcher. */
  steamLibrary(scope: 'principal' | 'launcher'): Promise<SteamLibItem[]>;
  /** Contas com login na loja guardado e quantos jogos cada uma tem na lista. */
  accountGamesInfo(): Promise<{ linked: string[]; counts: Record<string, number> }>;
  accountGamesLogin(): Promise<{ ok: boolean; message?: string }>;
  accountGamesRefresh(steamId: string): Promise<{ ok: boolean; message?: string }>;
  accountGamesForget(steamId: string): Promise<void>;
  tagsList(): Promise<TagInfo[]>;
  tagCreate(name: string, color?: string | null): Promise<TagInfo[]>;
  tagRemove(id: number): Promise<TagInfo[]>;
  tagSet(itemKey: string, tagId: number, on: boolean, name?: string): Promise<void>;
  /** Nomes dos jogos marcados na loja (appid → nome). */
  tagsAppNames(): Promise<Record<number, string>>;
  /** Todas as marcações: chave do item ('game:<id>' ou 'app:<appid>') → ids das tags (-1 favorito, -2 zerado). */
  tagsAll(): Promise<Record<string, number[]>>;
  setAppFlag(appId: number, flag: 'favorite' | 'completed', on: boolean, name?: string): Promise<void>;
  steamInstall(appId: number): Promise<void>;
  removeGame(id: number): Promise<void>;
  /** Tempo para zerar do jogo (IGDB); disponivel=false quando a build não tem as chaves. */
  tempoParaZerar(id: number): Promise<{ disponivel: boolean; dados: TempoZerar | null; erro?: string }>;
  /** Abre no navegador (só HowLongToBeat e IGDB). */
  abrirLink(url: string): Promise<void>;
  /** Procura tudo o que o jogo deixou no PC (não apaga nada). */
  desinstalarProcurar(id: number): Promise<{ itens: RestoItem[]; message?: string }>;
  desinstalar(id: number, opcoes: DesinstalarOpcoes): Promise<DesinstalarResultado>;
  addGameManual(exePath: string): Promise<Game | null>;
  pickExe(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  launchGame(id: number, opts?: { online?: boolean }): Promise<{ ok: boolean; message?: string }>;
  setGameAccount(id: number, steamId: string | null): Promise<Game | null>;
  steamStatus(): Promise<SteamStatus>;
  prepareOwnSteam(): Promise<SteamStatus>;
  openSteamLogin(): Promise<{ ok: boolean; message?: string }>;
  removeSteamAccount(steamId: string): Promise<SteamStatus>;
  /** Tira (ou devolve) uma conta da lista de contas do launcher. */
  setLauncherAccount(steamId: string, keep: boolean): Promise<SteamStatus>;
  openFolder(id: number): Promise<void>;
  sessions(id: number): Promise<Session[]>;
  daily(id: number, days: number): Promise<DailyPlaytime[]>;
  searchMetadata(term: string): Promise<MetadataCandidate[]>;
  applyMetadata(id: number, appId: number, fonte?: 'steam' | 'igdb'): Promise<Game | null>;
  refreshMissingMetadata(): Promise<number>;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  rescan(): Promise<ImportResult>;
  importPlaynite(): Promise<ImportResult>;
  importSteamPlaytime(): Promise<ImportResult>;
  saveInfo(id: number, withRemote?: boolean): Promise<SaveInfo>;
  backupNow(id: number): Promise<{ status: string; errors: string[] }>;
  restoreSave(id: number, name: string): Promise<{ ok: boolean; message?: string }>;
  addSavePath(id: number): Promise<SaveInfo | null>;
  removeSavePath(id: number, path: string): Promise<SaveInfo>;
  /** Procura a pasta do save pelo que o jogo alterou na última sessão. */
  procurarSave(id: number): Promise<SaveInfo>;
  confirmarPastaSave(id: number, pasta: string): Promise<SaveInfo>;
  /** semSave = "este jogo não tem save" (desliga o aviso de vez) */
  ignorarAlertaSave(id: number, semSave?: boolean): Promise<SaveInfo>;
  /** ids dos jogos com aviso de save */
  alertasSave(): Promise<number[]>;
  cloudStatus(): Promise<CloudStatus>;
  /** null = desligar; '' = escolher a pasta numa janela. */
  setCloudFolder(path: string | null): Promise<CloudStatus>;
  driveUseLudusavi(): Promise<{ ok: boolean; message?: string; status: CloudStatus }>;
  driveLogin(): Promise<{ ok: boolean; message?: string; status: CloudStatus }>;
  driveLogout(): Promise<CloudStatus>;
  testRemote(id: 'pasta' | 'gdrive'): Promise<{ ok: boolean; message?: string; status: CloudStatus }>;
  /** Tenta de novo baixar as dependências que faltam. */
  depsRetry(): Promise<CloudStatus>;
  backupAll(): Promise<{ done: number; withoutSave: number; errors: number }>;
  importLudusavi(): Promise<{ ok: boolean; message?: string }>;
  /** Pastas que o launcher já pôs nas exceções do Windows Defender. */
  defenderList(): Promise<string[]>;
  niwInputStatus(gameId: number): Promise<NiwInputStatus | null>;
  niwInputSetModo(gameId: number, modo: NiwInputModo | 'padrao'): Promise<NiwInputStatus | null>;
  niwInputPadrao(): Promise<NiwInputPadrao>;
  niwInputSetPadrao(v: NiwInputPadrao): Promise<NiwInputPadrao>;
  niwInputSemOverlay(v?: boolean): Promise<boolean>;
  overlayConfig(v?: Partial<OverlayConfig>): Promise<OverlayConfig>;
  overlayJogo(gameId: number): Promise<OverlayJogoEstado | null>;
  overlayJogoSet(gameId: number, v: { modo?: OverlayModo; esquecer?: true }): Promise<OverlayJogoEstado | null>;
  niwInputTeste(acao: 'iniciar' | 'parar' | 'vibrar'): Promise<{ ok: boolean; message?: string }>;
  sendFeedback(input: { kind: 'bug' | 'sugestao'; text: string; includeTech: boolean }): Promise<void>;
  defenderAdd(path: string): Promise<{ ok: boolean; message: string }>;
  ludusaviStatus(): Promise<LudusaviStatus>;
  storeSources(): Promise<StoreSource[]>;
  storeAddSource(url: string): Promise<StoreSource[]>;
  storeRemoveSource(id: number): Promise<StoreSource[]>;
  storeToggleSource(id: number, enabled: boolean): Promise<StoreSource[]>;
  storeImportHydra(): Promise<{ imported: number; sources: StoreSource[]; message?: string }>;
  storeRefresh(): Promise<StoreSource[]>;
  storeSearch(query: string): Promise<StoreGroup[]>;
  storeOptions(appId: number): Promise<{ options: StoreOption[]; error?: string }>;
  storeHome(): Promise<StoreHomeSection[]>;
  /** Pastas onde a loja pode baixar (as pastas vigiadas da biblioteca + a atual). */
  downloadDirChoices(): Promise<{ current: string; folders: string[] }>;
  setDownloadsDirTo(path: string): Promise<string>;
  storeDownload(option: Pick<StoreOption, 'title' | 'source' | 'uris'> & { sizeBytes?: number | null }, via?: 'direto' | 'realdebrid' | 'torbox'): Promise<{ ok: boolean; message?: string; external?: boolean }>;
  debridStatus(): Promise<{ realdebrid: DebridInfo; torbox: DebridInfo }>;
  setDebridToken(service: 'realdebrid' | 'torbox', token: string | null): Promise<DebridInfo>;
  downloads(): Promise<DownloadItem[]>;
  downloadAction(id: number, action: 'pausar' | 'continuar' | 'remover' | 'apagar' | 'instalar' | 'pasta'): Promise<{ ok: boolean; message?: string }>;
  downloadsDir(): Promise<string>;
  setDownloadsDir(): Promise<string>;
  appVersion(): Promise<string>;
  checkUpdate(): Promise<{ info?: UpdateInfo; error?: string }>;
  installUpdate(): Promise<{ ok: boolean; message?: string }>;
  createShortcuts(where: { desktop: boolean; startMenu: boolean }): Promise<string[]>;
  onEvent(cb: (e: LauncherEvent) => void): () => void;
}
