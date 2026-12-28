// Généré depuis sdk/contract.js (API 1) par sdk/scripts/generer-types.js — ne pas éditer à la main.
// Types du ctx d'un plugin Mergerie, de son manifeste et des payloads d'événements.

export type ApiVersion = '1';
export type Permission = 'events' | 'settings' | 'secrets' | 'db' | 'http' | 'sse' | 'schedule' | 'exec' | 'net' | 'repos' | 'ui.tab' | 'ui.actions' | 'ui.palette' | 'notify' | 'demo' | 'env' | 'services' | 'jobs' | 'agent' | 'pipelines' | 'storage';
export type Target = 'mr' | 'mr-badge' | 'session-target' | 'session-target-badge' | 'branch' | 'branch-badge' | 'verification' | 'repo-sheet' | 'repo-row' | 'verify-launch' | 'mr-detail' | 'jira-ticket';
export type EventName = 'app.ready' | 'app.shutdown' | 'forge.unreachable' | 'forge.reachable' | 'repo.deleted' | 'session.started' | 'session.finished' | 'mr.created' | 'mr.merged' | 'tag.created' | 'review.completed' | 'converge.finished' | 'verify.finished' | 'jenkins.job.started' | 'jenkins.job.finished' | (string & {});

/** le serveur écoute et les plugins sont activés (cœur) */
export interface AppReadyPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  port: number;
  host: string;
  demo: boolean;
}

/** le serveur s’arrête (avant la désactivation des plugins) (cœur) */
export interface AppShutdownPayload {
  /** la version de l'événement dans le contrat */
  version: number;

}

/** une forge configurée ne répond plus au réseau (VPN déconnecté, panne) — une fois par coupure ; les tâches de fond qui la lisent sont suspendues (cœur) */
export interface ForgeUnreachablePayload {
  /** la version de l'événement dans le contrat */
  version: number;
  forge: string;
  host: string;
  code: string | null;
}

/** une forge qui était injoignable répond de nouveau — juste avant la découverte de reprise (cœur) */
export interface ForgeReachablePayload {
  /** la version de l'événement dans le contrat */
  version: number;
  forge: string;
  host: string;
}

/** un dépôt suivi est retiré de Réglages → Dépôts (cœur) */
export interface RepoDeletedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  id: number;
  project: string;
}

/** une session (codage, exploration, hors dépôt, question) commence à tourner (cœur) */
export interface SessionStartedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  kind: task" | "local" | "ask";
  id: number;
  action: string;
}

/** une session a fini de tourner (succès, erreur, arrêt, question posée) (cœur) */
export interface SessionFinishedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  kind: task" | "local" | "ask";
  id: number;
  action: string;
  status: done" | "error" | "stopped" | "needs_input";
}

/** une merge request devient connue de Mergerie (découverte sur la forge) (cœur) */
export interface MrCreatedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  mr_id: number;
  iid: number;
  project: string;
  title: string;
}

/** une merge request vient d’être mergée — vue au rafraîchissement ou mergée depuis Mergerie ; une fois par MR, jamais pour un merge de plus de 24 h (cœur) */
export interface MrMergedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  mr_id: number;
  iid: number;
  project: string;
  title: string;
  target_branch: string;
  source_branch: string;
  merge_commit_sha: string | null;
}

/** un tag vient d’apparaître sur un dépôt suivi — vu au rafraîchissement, lu sur la forge seulement tant que quelqu’un écoute cet événement ; jamais à la première lecture d’un dépôt, ni pour un tag daté de plus de 24 h (cœur) */
export interface TagCreatedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  repo_id: number;
  project: string;
  tag: string;
  sha: string | null;
  title: string;
  message: string;
}

/** un rapport de review est enregistré (cœur) */
export interface ReviewCompletedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  mr_id: number;
  iid: number;
  note10: number | null;
}

/** une boucle de convergence s’arrête (cœur) */
export interface ConvergeFinishedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  mr_id: number;
  iid: number;
  status: string;
  note10: number | null;
  passes: number;
}

/** une vérification objective a rendu son verdict (ou échoué) (cœur) */
export interface VerifyFinishedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  verification_id: number;
  verdict: string;
}

/** un build démarre : lancé depuis Mergerie, ou — si « Annoncer tous les jobs » est coché dans le plugin — lancé par n’importe qui (plugin jenkins) */
export interface JenkinsJobStartedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  source: mergerie" | "jenkins";
  path: string;
  since: number;
  parameters: Record<string, string>;
  url: string;
  startedBy: string;
}

/** un build s’est terminé : lancé depuis Mergerie, ou — si « Annoncer tous les jobs » est coché dans le plugin — lancé par n’importe qui (plugin jenkins) */
export interface JenkinsJobFinishedPayload {
  /** la version de l'événement dans le contrat */
  version: number;
  source: mergerie" | "jenkins";
  path: string;
  number: number;
  result: string;
  ok: boolean;
  url: string;
  duration: number;
  startedBy: string;
  parameters: Record<string, string>;
}

export interface EventPayloads {
  'app.ready': AppReadyPayload;
  'app.shutdown': AppShutdownPayload;
  'forge.unreachable': ForgeUnreachablePayload;
  'forge.reachable': ForgeReachablePayload;
  'repo.deleted': RepoDeletedPayload;
  'session.started': SessionStartedPayload;
  'session.finished': SessionFinishedPayload;
  'mr.created': MrCreatedPayload;
  'mr.merged': MrMergedPayload;
  'tag.created': TagCreatedPayload;
  'review.completed': ReviewCompletedPayload;
  'converge.finished': ConvergeFinishedPayload;
  'verify.finished': VerifyFinishedPayload;
  'jenkins.job.started': JenkinsJobStartedPayload;
  'jenkins.job.finished': JenkinsJobFinishedPayload;
}

export interface EmitResult { name: string; delivered: number; errors: { owner: string; error: string }[]; payload: Record<string, unknown> & { version: number }; }
export interface Repo { id: number; project: string; url: string; forge: 'gitlab' | 'github'; enabled: boolean; fetch_mrs: boolean; }
export interface PluginRequest { method: string; path: string; url: string; query: Record<string, string>; params: Record<string, string>; body: any; headers: Record<string, string | string[] | undefined>; lang: 'fr' | 'en'; }
export interface PluginReply { status(n: number): PluginReply; header(name: string, value: string): PluginReply; json(body: unknown, status?: number): PluginReply; text(body: string, status?: number): PluginReply; }
export type RouteHandler = (req: PluginRequest, reply: PluginReply) => unknown | Promise<unknown>;
export interface Router { get(path: string, handler: RouteHandler): void; post(path: string, handler: RouteHandler): void; put(path: string, handler: RouteHandler): void; delete(path: string, handler: RouteHandler): void; patch(path: string, handler: RouteHandler): void; }
export interface Statement { get(...params: unknown[]): any; all(...params: unknown[]): any[]; run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint }; pluck(): Statement; raw(): Statement; }
export interface Migration { version: number; up: string | ((db: PluginDb) => void); }
export interface PluginDb { prefix: string; prepare(sql: string): Statement; exec(sql: string): void; transaction<T>(fn: () => T): T; migrate(migrations: Migration[]): number; classify(table: string, family: 'L' | 'C'): void; tables(): string[]; appliedVersions(): number[]; markApplied(version: number): void; }
export interface TabSpec { id: string; label: string; title?: string; icon?: string; position?: 'end' | `before:${string}` | `after:${string}`; foldedByDefault?: boolean; shortcut?: string | null; searchField?: string | null; list?: string | null; onboarding?: { label: string; i18n?: string } | null; badgeLegend?: { text?: string; i18n?: string } | null; i18n?: { label?: string; title?: string } | null; }
export interface SettingsTabSpec { id: string; label: string; title?: string; followsTab?: string | null; schemaForm?: boolean; i18n?: { label?: string; title?: string } | null; }
export interface JobHandle { id: number; log(line: string): void; message(text: string): void; progress(done: number, total: number): void; exec(bin: string, args: string[], options: { cwd?: string, allowlist: string[], denyFlags?: string[], env?: Record<string, string> }): Promise<{ code: number; tail: string }>; isCancelled(): boolean; }
export interface PipelineNodeField { key: string; type: 'text' | 'long_text' | 'number' | 'checkbox' | 'choice' | 'form'; required?: boolean; default?: unknown; choices?: string[]; dynamicChoices?: boolean; dependsOn?: string[]; }
export interface PipelineNodeSpec { id: string; fields?: PipelineNodeField[]; outputs?: { key: string; type?: 'text' | 'number' }[]; writesOutside?: boolean; }
export interface PipelineScope { repo_id: number; project: string | null; base: string | null; head: string | null; head_sha: string | null; mr_iid?: number | null; mr_url?: string | null; }
export interface PipelineNodeCall { token: string; type: string; params: Record<string, unknown>; scope: PipelineScope[]; run: { id: number; pipeline: string; automatic: boolean }; }
export interface PipelineNodeSubField { name: string; type?: 'text' | 'long_text' | 'number' | 'checkbox' | 'choice'; required?: boolean; default?: string | number | boolean; choices?: string[]; description?: string; }
export interface PipelineNodeDescription { forms?: Record<string, PipelineNodeSubField[]>; choices?: Record<string, string[]>; error?: string; }
export type PipelineNodeResult = { issue: 'done' | 'failed'; outputs?: Record<string, string | number>; reason?: string } | { wait: true };
export interface PaletteEntry { label: string; ref?: string; detail?: string; text?: string; nav?: Record<string, unknown>; group?: string; }
export interface SettingsSchemaProperty { type: 'string' | 'number' | 'integer' | 'boolean'; title?: string; description?: string; default?: unknown; enum?: unknown[]; minimum?: number; maximum?: number; minLength?: number; maxLength?: number; pattern?: string; format?: 'uri'; 'x-secret'?: boolean; 'x-bound-to'?: string; 'x-hidden'?: boolean; 'x-required'?: boolean; 'x-i18n'?: string; }
export interface SettingsSchema { type: 'object'; properties: Record<string, SettingsSchemaProperty>; }

export interface PluginManifest {
  name: string; version: string; apiVersion: ApiVersion; displayName: string; description: string; main: string;
  author?: string; homepage?: string; license?: string; builtin?: boolean; enabledByDefault?: boolean;
  permissions?: Permission[]; requires?: string[]; events?: { listens?: string[]; emits?: string[] };
  settingsSchema?: SettingsSchema;
  ui?: { styles?: string[]; i18n?: string[]; scripts?: string[]; html?: { tabs?: string[]; modals?: string[]; settings?: string[]; sprite?: string[] } };
}

/** Le ctx remis à activate(). Chaque membre n'existe que si sa permission est déclarée. */
export interface PluginContext {
  readonly name: string; readonly version: string; readonly apiVersion: ApiVersion;
  /** écrit dans le journal du serveur, préfixé du nom du plugin */
  log: (message: string, ...args) => void;
  i18n: {
    /** ajoute des libellés au dictionnaire du serveur ET du navigateur */
    register: (locale: "fr" | "en", dict: Record<string, string>) => void;
    /** traduit dans la langue courante de l’écran */
    t: (key: string, params?: Record<string, unknown>) => string;
  };
  events: {
    /** s’abonne ; rend la fonction de désabonnement — permission `events` */
    on: (name: string, handler: (payload) => void | Promise<void>) => () => void;
    /** se désabonne — permission `events` */
    off: (name: string, handler) => void;
    /** émet un événement déclaré dans plugin.json (events.emits) — permission `events` */
    emit: (name: string, payload: object) => Promise<EmitResult>;
  };
  settings: {
    /** un réglage, ou tous (défauts du schéma appliqués) — permission `settings` */
    get: (key?: string) => unknown;
    /** écrit, après validation par settingsSchema — permission `settings` */
    set: (patch: Record<string, unknown>) => Record<string, unknown>;
    /** appelé après chaque écriture (écran ou plugin) — permission `settings` */
    onChange: (handler: (settings) => void) => () => void;
  };
  secrets: {
    /** la valeur en clair (jamais rendue au navigateur) — permission `secrets` */
    get: (key: string) => string;
    /** "***" = inchangé, "" = effacé — permission `secrets` */
    set: (key: string, value: string) => void;
    /** y a-t-il une valeur ? — permission `secrets` */
    has: (key: string) => boolean;
  };
  db: {
    /** une requête sur les tables plugin_<name>_* uniquement — permission `db` */
    prepare: (sql: string) => Statement;
    /** DDL/DML sur les tables du plugin uniquement — permission `db` */
    exec: (sql: string) => void;
    /** une transaction — permission `db` */
    transaction: (fn: () => T) => T;
    /** rejoue en avant les migrations non encore appliquées ; rend le nombre jouées — permission `db` */
    migrate: (migrations: { version: number, up: string | ((db) => void) }[]) => number;
    /** déclare le classement P/L/C d’une table (V1 : L et C seulement) — permission `db` */
    classify: (table: string, family: "P" | "L" | "C") => void;
  };
  http: {
    /** get/post/put/delete/patch(path, handler(req, reply)) montés sous /api/plugins/<name>/ — permission `http` */
    router: Router;
    /** un flux SSE sous /api/plugins/<name>/ (non éprouvé en V1) — permission `sse` */
    sse: (path: string, producer: (req, send, close) => () => void) => void;
  };
  /** une tâche périodique ; arrêtée à la désactivation, jamais en recouvrement, inactive en démo sauf inDemo — permission `schedule` */
  schedule: (intervalMs: number, fn: () => void | Promise<void>, options?: { immediate?: boolean, inDemo?: boolean }) => number;
  /** arrête une tâche — permission `schedule` */
  unschedule: (id: number) => void;
  /** lance SANS shell, sous-commande en liste blanche ; `env` s’ajoute à un environnement minimal, sans PATH, HOME, LD_*, DYLD_*, NODE_OPTIONS, GIT_*, SHELL, BASH_ENV… — permission `exec` */
  exec: (bin: string, args: string[], options: { cwd?: string, timeoutMs?: number, allowlist: string[], denyFlags?: string[], env?: Record<string, string> }) => Promise<{ stdout, stderr, code }>;
  /** un processus qui dure, SANS shell, mêmes gardes que `exec` : ses lignes arrivent au fil de l’eau, `close()` l’arrête (un `docker logs -f`) ; aucun délai, c’est à celui qui lance de fermer — permission `exec` */
  execStream: (bin: string, args: string[], options: { cwd?: string, allowlist: string[], denyFlags?: string[], env?: Record<string, string> }, onLine: (stream: "stdout" | "stderr", line: string) => void, onClose?: (result: { code: number } | { error: string }) => void) => { close(): void };
  net: {
    /** HTTP(S) sortant, agent TLS du plugin (<NAME>_CA_CERT / <NAME>_INSECURE_TLS), délai 30 s — permission `net` */
    request: (url: string, options?: { method?, headers?, body? }) => Promise<{ status, statusText, headers, body }>;
  };
  repos: {
    /** les dépôts suivis sur ce poste — permission `repos` */
    list: () => Repo[];
    /** un dépôt — permission `repos` */
    byId: (id: number) => Repo | null;
    /** les répertoires locaux déclarés dans Réglages → Dépôts (là où l’on cherche des projets, des fichiers compose…) — permission `repos` */
    localRoots: () => { id: number, path: string, label: string }[];
    /** appelé quand un dépôt est retiré (remplace une FK ON DELETE CASCADE) — permission `repos` */
    onRemoved: (handler: (repo: { id: number, project: string }) => void) => () => void;
  };
  jobs: {
    /** inscrit un genre de job ; `runner` reçoit un `job` (`log(line)`, `message(text)`, `progress(done, total)`, `exec(bin, args, options)` → `{ code, tail }`, dont la sortie va au journal et que « Stop » arrête, `isCancelled()`) ; une exception met le job en erreur — permission `jobs` */
    register: (kind: string, runner: (job: JobHandle, payload: unknown) => void | Promise<void>) => void;
    /** met un job du plugin dans la file du cœur (voie séquentielle ; `repoIds` et `dirs` DÉCLARENT les dépôts et dossiers qu’il va toucher — il est alors sérialisé avec les reviews, sessions et vérifications du même clone ; sans déclaration il ne touche aucun clone et tourne avec tout) ; le journal, le « Stop » et l’écran des jobs sont ceux du cœur — permission `jobs` */
    start: (kind: string, payload?: unknown, options?: { label?: string, repoIds?: number[], dirs?: string[] }) => { id: number, status: string };
  };
  ui: {
    /** un onglet dans la barre (icône, position, replié d’office, recherche, raccourci, onboarding) — permission `ui.tab` */
    registerTab: (tab: TabSpec) => void;
    /** un sous-onglet de Réglages : formulaire généré du schéma + rendu libre — permission `ui.tab` */
    registerSettingsTab: (tab: SettingsTabSpec) => void;
    /** les pastilles de l’onglet (côté serveur : poussé au navigateur au prochain état) — permission `ui.tab` */
    setBadge: (tabId: string, value: { count?: number, failed?: number, warn?: number } | number | null) => void;
    /** une action sur un objet du cœur ; le rendu et le clic sont écrits côté navigateur (mergerie.ui.onAction) — permission `ui.actions` */
    registerAction: (action: { id: string, target: Target, label: string }) => void;
    /** une décoration (badge, texte) sur un objet du cœur, rendue côté navigateur — permission `ui.actions` */
    registerDecorator: (decorator: { id: string, target: Target }) => void;
    /** une section du brief « Aujourd’hui », rendue côté navigateur — permission `ui.actions` */
    registerBriefSection: (section: { id: string, label: string }) => void;
    /** un genre de lien de todo (ouvert côté navigateur) — permission `ui.actions` */
    registerLinkKind: (kind: { kind: string, label: string }) => void;
    /** des entrées de la palette Ctrl+K, calculées sans réseau — permission `ui.palette` */
    registerPaletteProvider: (provider: (query: string, limit: number) => PaletteEntry[]) => void;
  };
  notify: {
    /** un genre de notification, avec sa case dans Réglages → Notifications (`own: true` : le plugin la pose dans ses propres réglages) — permission `notify` */
    registerKind: (kind: { type: string, label: string, default: boolean, own?: boolean }) => void;
    /** un fait, que le navigateur affiche selon les préférences — permission `notify` */
    push: (type: string, data: object) => void;
  };
  demo: {
    /** MERGERIE_DEMO=1 ? — permission `demo` */
    isDemo: () => boolean;
    /** ce que le plugin sème dans une base de démo — permission `demo` */
    seed: (fn: (ctx) => void) => void;
  };
  /** le dossier privé du plugin (<dataDir>/plugin-data/<name>/), créé à l’activation ; ni son code, ni celui d’un autre plugin — supprimé avec ses données à la désinstallation si on le demande — permission `storage` */
  dataDir: string;
  env: {
    /** une variable <NAME>_* de l’environnement du serveur — permission `env` */
    get: (name: string) => string | undefined;
  };
  agent: {
    /** une question à l’agent IA réglé (claude, copilot…), en lecture seule, dans un dossier vide ; `data` est balisé comme donnée NON FIABLE (des logs, un texte collé) ; `simulated` : pas d’agent sur ce poste, la réponse est factice ; compte dans le budget et la télémétrie ; peut durer des minutes — à lancer hors d’une requête HTTP — permission `agent` */
    ask: (prompt: string, options?: { data?: { label: string, text: string }[] }) => Promise<{ text: string, simulated: boolean }>;
    /** un vrai agent est-il réglé et trouvé sur ce poste ? — permission `agent` */
    available: () => boolean;
  };
  pipelines: {
    /** déclare un nœud `<plugin>.<id>` (famille Opération) ; `start` reçoit les champs remplis et le périmètre, rend `{ issue: "done" | "failed", outputs?, reason? }` ou `{ wait: true }` — puis `finish`. Un champ `form` (formulaire dont le plugin donne les sous-champs) ou `choice` + `dynamicChoices` dépend d’autres champs (`dependsOn`) : l’éditeur appelle alors `describe(params)`, qui rend `{ forms: { <key>: [{ name, type, required?, default?, choices?, description? }] }, choices: { <key>: [valeur] }, error? }` ; la valeur d’un `form` est un objet `{ nom: valeur }`, variables remplies. Libellés : `<plugin>.node.<id>.name`, `.phrase`, `.when`, `.when_not`, `.needs`, `.field.<key>`, `.choice.<key>.<valeur>`, `.output.<key>`. Retiré à la désactivation — permission `pipelines` */
    registerNode: (node: PipelineNodeSpec, start: (call: PipelineNodeCall) => PipelineNodeResult | Promise<PipelineNodeResult>, describe?: (params: Record<string, unknown>) => PipelineNodeDescription | Promise<PipelineNodeDescription>) => void;
    /** termine un nœud qui avait répondu `{ wait: true }` ; `false` si le jeton est inconnu, d’un autre plugin, ou si son lancement est arrêté ou déjà terminé — permission `pipelines` */
    finish: (token: string, result: { issue: "done" | "failed", outputs?: Record<string, string | number>, reason?: string }) => boolean;
  };
  services: {
    /** expose un service nommé <plugin>.<nom> — permission `services` */
    register: (name: string, fn: (payload) => unknown) => void;
    /** appelle un service du cœur ou d’un autre plugin — permission `services` */
    call: (name: string, payload?) => Promise<unknown>;
    /** le service existe-t-il ? — permission `services` */
    has: (name: string) => boolean;
  };
}

export interface PluginModule { activate(ctx: PluginContext): void | Promise<void>; deactivate?(): void | Promise<void>; }

/** Un ctx en mémoire pour tester un plugin sans lancer Mergerie. */
export interface TestContext { ctx: PluginContext; db: any; bus: any; i18n: any; registre: any; horloge: any; log: string[]; notifications: { type: string; data: any; at: string }[]; sortie: any; http: { routes(): string[]; call(method: string, path: string, options?: { query?: Record<string, string>; body?: any; headers?: Record<string, string>; lang?: string }): Promise<{ status: number; body: any; headers?: Record<string, string> }>; express(): any }; pipelines: { nodes(): { type: string; fields: unknown[]; outputs: unknown[]; writesOutside: boolean }[]; start(id: string, options?: { params?: Record<string, unknown>; scope?: Partial<PipelineScope>[]; automatic?: boolean }): Promise<{ token: string; wait?: true; issue?: "done" | "failed"; outputs?: Record<string, string | number>; reason?: string | null }>; finished(token: string): { issue: "done" | "failed"; outputs: Record<string, string | number>; reason: string | null } | null; describe(id: string, params?: Record<string, unknown>): Promise<{ forms: Record<string, PipelineNodeSubField[]>; choices: Record<string, string[]>; error: string | null }> }; tick(): Promise<number>; ui(): any; seed(): Promise<number>; emit(name: string, payload?: object): Promise<EmitResult>; close(): void; instance?: PluginModule; deactivate?: () => Promise<void>; }
export function createTestContext(options?: { manifest?: PluginManifest; dir?: string; permissions?: Permission[]; repos?: Partial<Repo>[]; env?: Record<string, string>; demo?: boolean; lang?: string; log?: (m: string) => void }): TestContext;
export function activatePlugin(dir: string, options?: Parameters<typeof createTestContext>[0]): Promise<TestContext>;
export function primitivesDe(ctx: PluginContext): string[];
export function validateManifest(manifest: unknown): string[];
export function readManifest(dir: string): { ok: boolean; dir: string; manifeste: PluginManifest | null; erreurs: string[] };
export const API_VERSION: '1';
export const contract: { API_VERSION: string; API_VERSIONS_SUPPORTEES: string[]; PERMISSIONS: Record<Permission, string>; CIBLES_UI: Target[]; CTX: Record<string, { permission: Permission | null; signature: string; description: string }>; EVENTS: Record<string, { version: number; source: string; when: string; payload: Record<string, string> }> };
