/**
 * AION_CHARTS — escolha do provedor a partir da configuração (fora do módulo isolado, que não lê ficheiros).
 *
 *   AION_CHARTS_PROVIDER         disabled | lab | openai | openai-sim | opencode-go | opencode-go-sim
 *                                (padrão: lab em DEMO_MODE, disabled em produção)
 *   AION_CHARTS_ALLOW_PAID_AI    true para permitir o provedor pago (sem isto, openai fica DESLIGADO)
 *   AION_CHARTS_OPENAI_MODEL     modelo (obrigatório para openai)
 *   AION_CHARTS_PRICE_IN/OUT     USD por milhão de tokens (obrigatórios: sem preço o custo é desconhecido)
 *   AION_CHARTS_OPENAI_API_KEY_FILE  ficheiro com a chave PRÓPRIA deste módulo (não a do agente AION/HERMES)
 *   F5 (piloto):
 *   AION_CHARTS_DATA_DIR             ledger persistente, lock de instância, kill switch (obrigatório p/ openai e sim)
 *   AION_CHARTS_KILL_SWITCH_FILE     kill switch (padrão <DATA_DIR>/KILL_SWITCH): existe ⇒ suspenso de imediato
 *   AION_CHARTS_PILOT_BUDGET_USD     teto TOTAL do piloto (obrigatório p/ openai)
 *   AION_CHARTS_MAX_COST_USD_PER_DAY teto diário da instalação (obrigatório p/ openai)
 *   AION_CHARTS_MAX_OUTPUT_TOKENS, AION_CHARTS_REASONING_EFFORT, AION_CHARTS_MODEL_TIMEOUT_MS, AION_CHARTS_TURN_TIMEOUT_MS
 *   AION_CHARTS_SIM_URL              só openai-sim: simulador local; recebe uma chave FICTÍCIA, nunca a real
 *
 *   OpenCode Go (adaptador independente; o provedor OpenAI não muda):
 *   AION_CHARTS_OPENCODE_USE_AUTHORIZED  true só com autorização ESCRITA do OpenCode para uso fora de agentes de código
 *   AION_CHARTS_OPENCODE_MODEL           FIXO: deepseek-v4.1-flash (outro valor desliga o módulo; sem substituição)
 *   AION_CHARTS_OPENCODE_PROTOCOL        chat (padrão; único no modo real) | responses (só simulador)
 *   AION_CHARTS_OPENCODE_API_KEY_FILE    ficheiro com a chave PRÓPRIA do Go para este módulo (começa por oc_sk_)
 *   AION_CHARTS_REASONING_EFFORT         só «low» (o DeepSeek raciocina por padrão em «high»)
 *   AION_CHARTS_PRICE_IN/OUT             nunca abaixo do preço de PICO do catálogo (0,30 / 1,20)
 *
 * A chave é lida só no momento da chamada, nunca registada nem devolvida pela API, e só segue para o URL oficial.
 */
import { open } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { AION_CHARTS_GMJ_AION_LIMITS, type AionChartsProviderName } from '@gmj/shared';
import { FileChartAionGovernor, type ChartAionGovernorOptions } from './chart-aion-governor';
import type { ChartAionLimits } from './infrastructure/chart-aion/chart-aion-service';
import { LabChartsProvider } from './infrastructure/chart-aion/lab-provider';
import { OPENAI_RESPONSES_URL, OpenAIResponsesChartsProvider } from './infrastructure/chart-aion/openai-responses-provider';
import { OPENCODE_GO_CHAT_URL, OpenCodeGoChartsProvider, type OpenCodeGoProtocol } from './infrastructure/chart-aion/opencode-go-provider';
import { GMJ_AION_HMAC_SECRET_MIN, GMJ_AION_KEY_ID_PATTERN, GmjAionChartsProvider, type GmjAionHmacKey } from './infrastructure/chart-aion/gmj-aion-provider';
import { ChartsProviderError, type ChartsModelProvider } from './infrastructure/chart-aion/provider';

export interface ChartAionSetupConfig {
  DEMO_MODE: boolean;
  AION_CHARTS_PROVIDER?: 'disabled' | 'lab' | 'gmj-aion' | 'openai' | 'openai-sim' | 'opencode-go' | 'opencode-go-sim' | undefined;
  AION_CHARTS_ALLOW_PAID_AI: boolean;
  AION_CHARTS_OPENAI_MODEL?: string | undefined;
  AION_CHARTS_PRICE_IN?: number | undefined;
  AION_CHARTS_PRICE_OUT?: number | undefined;
  AION_CHARTS_OPENAI_API_KEY_FILE?: string | undefined;
  AION_CHARTS_DATA_DIR?: string | undefined;
  AION_CHARTS_KILL_SWITCH_FILE?: string | undefined;
  AION_CHARTS_PILOT_BUDGET_USD?: number | undefined;
  AION_CHARTS_MAX_COST_USD_PER_DAY?: number | undefined;
  AION_CHARTS_MAX_OUTPUT_TOKENS?: number | undefined;
  AION_CHARTS_REASONING_EFFORT?: 'none' | 'minimal' | 'low' | 'medium' | undefined;
  AION_CHARTS_STRICT_TOOLS?: boolean | undefined;
  AION_CHARTS_MODEL_TIMEOUT_MS?: number | undefined;
  AION_CHARTS_TURN_TIMEOUT_MS?: number | undefined;
  AION_CHARTS_SIM_URL?: string | undefined;
  AION_CHARTS_OPENCODE_USE_AUTHORIZED?: boolean | undefined;
  AION_CHARTS_OPENCODE_MODEL?: string | undefined;
  AION_CHARTS_OPENCODE_PROTOCOL?: OpenCodeGoProtocol | undefined;
  AION_CHARTS_OPENCODE_API_KEY_FILE?: string | undefined;
  /** Piloto controlado: usernames autorizados (obrigatório com provedor pago). */
  AION_CHARTS_ALLOWED_USERS?: readonly string[] | undefined;
  AION_CHARTS_GMJ_AION_URL?: string | undefined;
  /** Token de identidade de serviço (Authorization) — credencial distinta da chave HMAC. */
  AION_CHARTS_GMJ_AION_KEY_FILE?: string | undefined;
  /** Chave HMAC de integridade do corpo (JSON `{"keyId","secret"}`), independente do Bearer e rotacionável. */
  AION_CHARTS_GMJ_AION_HMAC_KEY_FILE?: string | undefined;
}

export interface ChartAionSetup {
  provider: ChartsModelProvider | null;
  providerName: AionChartsProviderName;
  disabledReason: string | null;
  governor: FileChartAionGovernor | null;
  limits: Partial<ChartAionLimits>;
  /** Usernames autorizados (vazio = sem restrição; provedor pago exige lista não vazia no setup). */
  allowedUsers: string[];
  /** G07-A: `gmj-aion` só aceita contas com papel ADMIN (além da lista de usernames). */
  adminOnly: boolean;
}

/** Chave fictícia do simulador: não é segredo e nunca sai para a Internet. */
export const CHART_AION_SIM_KEY = 'sim-local-nao-e-segredo-0000000000';

/** Pastas de outros agentes/serviços cujas chaves NÃO podem ser reutilizadas (HERMES, AION principal, n8n…). */
const FOREIGN_KEY_PATH = /(hermes|gmj-ai|aion-agent|n8n|\.netvision-[^\\/]*-tools|\.gmj-ssh)/i;
/** Sessão guardada pelo cliente OpenCode: não é uma chave de API deste módulo. */
const OPENCODE_CLIENT_STORE = /(opencode[\\/]auth|[\\/]share[\\/]opencode[\\/])/i;

/**
 * Piloto OpenCode Go: modelo único, sem substituição. Catálogo oficial (13–14/12/2026):
 * `deepseek-v4.1-flash` (canónicos datados `deepseek/deepseek-v4.1-flash-1017` → `-1214`), API nativa chat/completions.
 */
export const OPENCODE_GO_PINNED_MODEL = 'deepseek-v4.1-flash';
export const OPENCODE_GO_SERVED_MODEL = /^(deepseek\/)?deepseek-v4\.1-flash(-\d{4})?$/;
/** USD por milhão de tokens nas horas de pico (2× de seg. a sex., 01–04 h e 06–10 h UTC). */
export const OPENCODE_GO_PEAK_PRICES = { in: 0.3, out: 1.2 } as const;

/** Raiz do repositório desta API (a chave não pode viver dentro do código). */
function repositoryRoot(): string {
  return resolve(__dirname, '..', '..', '..');
}

export function chartAionKeyPathProblem(file: string, root = repositoryRoot()): string | null {
  const full = resolve(file);
  if (FOREIGN_KEY_PATH.test(full)) return 'o ficheiro da chave pertence a outro agente/serviço';
  if (OPENCODE_CLIENT_STORE.test(full)) return 'sessão do cliente OpenCode não é chave deste módulo';
  if (/^\.env(\.|$)|\.env$/i.test(full.split(/[\\/]/).pop() ?? '')) return 'o ficheiro da chave não pode ser um .env';
  const base = resolve(root);
  if (full === base || full.startsWith(base + sep)) return 'o ficheiro da chave não pode estar dentro do repositório';
  return null;
}

async function readChartAionSecretFile(file: string, label: string, options: { platform?: NodeJS.Platform; root?: string }): Promise<string> {
  const problem = chartAionKeyPathProblem(file, options.root);
  if (problem) throw new ChartsProviderError(`${label} recusada: ${problem}`, 'DISABLED');
  let secret: string;
  try {
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 4096) throw new ChartsProviderError(`${label} em formato inválido`, 'DISABLED');
      // Linux: só o dono lê (0600/0400). Permissões abertas ⇒ recusada.
      if ((options.platform ?? process.platform) !== 'win32' && (info.mode & 0o077) !== 0) {
        throw new ChartsProviderError(`${label} recusada: permissões abertas (use chmod 600)`, 'DISABLED');
      }
      secret = (await handle.readFile('utf8')).trim();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof ChartsProviderError) throw error;
    throw new ChartsProviderError(`${label} indisponível`, 'DISABLED');
  }
  return secret;
}

export async function readChartAionApiKey(file: string, options: { platform?: NodeJS.Platform; root?: string } = {}): Promise<string> {
  const key = await readChartAionSecretFile(file, 'chave do AION GRÁFICOS', options);
  if (key.length < 20 || /\s/.test(key)) throw new ChartsProviderError('chave do AION GRÁFICOS em formato inválido', 'DISABLED');
  return key;
}

/** Lê a chave HMAC de integridade: JSON `{"keyId":"...","secret":"..."}` num ficheiro próprio (0400/0600). */
export async function readChartAionHmacKey(file: string, options: { platform?: NodeJS.Platform; root?: string } = {}): Promise<GmjAionHmacKey> {
  const raw = await readChartAionSecretFile(file, 'chave HMAC do AION GRÁFICOS', options);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ChartsProviderError('chave HMAC do AION GRÁFICOS em formato inválido', 'DISABLED');
  }
  const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as { keyId?: unknown; secret?: unknown }) : null;
  const keyId = typeof record?.keyId === 'string' ? record.keyId.trim() : '';
  const secret = typeof record?.secret === 'string' ? record.secret.trim() : '';
  if (!GMJ_AION_KEY_ID_PATTERN.test(keyId) || secret.length < GMJ_AION_HMAC_SECRET_MIN || /\s/.test(secret)) {
    throw new ChartsProviderError('chave HMAC do AION GRÁFICOS em formato inválido', 'DISABLED');
  }
  return { keyId, secret };
}

function limitsOf(config: ChartAionSetupConfig): Partial<ChartAionLimits> {
  const limits: Partial<ChartAionLimits> = {};
  if (config.AION_CHARTS_MAX_OUTPUT_TOKENS !== undefined) limits.maxOutputTokensPerCall = config.AION_CHARTS_MAX_OUTPUT_TOKENS;
  if (config.AION_CHARTS_MODEL_TIMEOUT_MS !== undefined) limits.modelCallTimeoutMs = config.AION_CHARTS_MODEL_TIMEOUT_MS;
  if (config.AION_CHARTS_TURN_TIMEOUT_MS !== undefined) limits.turnTimeoutMs = config.AION_CHARTS_TURN_TIMEOUT_MS;
  return limits;
}

export function createChartAionSetup(
  config: ChartAionSetupConfig,
  deps: {
    fetch?: typeof fetch;
    readKey?: (file: string) => Promise<string>;
    readHmacKey?: (file: string) => Promise<GmjAionHmacKey>;
    governor?: (options: ChartAionGovernorOptions) => FileChartAionGovernor;
  } = {},
): ChartAionSetup {
  const name = config.AION_CHARTS_PROVIDER ?? (config.DEMO_MODE ? 'lab' : 'disabled');
  const limits = limitsOf(config);
  const allowedUsers = [...new Set((config.AION_CHARTS_ALLOWED_USERS ?? []).map((item) => item.trim().toLowerCase()).filter((item) => item.length > 0))];
  const base = { governor: null, limits, allowedUsers, adminOnly: name === 'gmj-aion' };
  if (name === 'disabled') return { ...base, provider: null, providerName: 'disabled', disabledReason: 'AION GRÁFICOS desligado nesta instalação.' };
  if (name === 'lab') return { ...base, provider: new LabChartsProvider(), providerName: 'lab', disabledReason: null };
  const off = (reason: string): ChartAionSetup => ({ ...base, provider: null, providerName: name, disabledReason: reason });
  const makeGovernor = deps.governor ?? ((options: ChartAionGovernorOptions) => new FileChartAionGovernor(options));
  const governorFor = (dataDir: string, pilotBudgetUsd: number | null, dayBudgetUsd: number | null) =>
    makeGovernor({ dataDir, killSwitchFile: config.AION_CHARTS_KILL_SWITCH_FILE, pilotBudgetUsd, dayBudgetUsd, requireInstanceLock: true });

  if (name === 'openai-sim') {
    // Simulador local do piloto: mesmo código do provedor real, mas URL local e chave fictícia. NUNCA lê o ficheiro da chave.
    if (!config.AION_CHARTS_SIM_URL) return off('URL do simulador não definido (AION_CHARTS_SIM_URL).');
    if (new URL(config.AION_CHARTS_SIM_URL).hostname.toLowerCase().endsWith('openai.com')) return off('O simulador não pode apontar para a OpenAI.');
    if (!config.AION_CHARTS_DATA_DIR) return off('Diretório do piloto não definido (AION_CHARTS_DATA_DIR).');
    return {
      ...base,
      provider: new OpenAIResponsesChartsProvider({
        label: 'openai-sim',
        model: config.AION_CHARTS_OPENAI_MODEL ?? 'simulador',
        priceInPerMillion: config.AION_CHARTS_PRICE_IN ?? 0.25,
        priceOutPerMillion: config.AION_CHARTS_PRICE_OUT ?? 2,
        apiKey: async () => CHART_AION_SIM_KEY,
        url: config.AION_CHARTS_SIM_URL,
        reasoningEffort: config.AION_CHARTS_REASONING_EFFORT,
        strictTools: config.AION_CHARTS_STRICT_TOOLS,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      }),
      providerName: 'openai-sim',
      disabledReason: null,
      governor: governorFor(config.AION_CHARTS_DATA_DIR, config.AION_CHARTS_PILOT_BUDGET_USD ?? null, config.AION_CHARTS_MAX_COST_USD_PER_DAY ?? null),
    };
  }

  if (name === 'gmj-aion') return gmjAionSetup(config, deps, { base, off, governorFor });
  if (name === 'opencode-go' || name === 'opencode-go-sim') return openCodeGoSetup(name, config, deps, { base, off, governorFor });

  if (!config.AION_CHARTS_ALLOW_PAID_AI) return off('Provedor pago não autorizado (AION_CHARTS_ALLOW_PAID_AI).');
  if (!config.AION_CHARTS_OPENAI_MODEL) return off('Modelo não definido (AION_CHARTS_OPENAI_MODEL).');
  if (config.AION_CHARTS_PRICE_IN === undefined || config.AION_CHARTS_PRICE_OUT === undefined) return off('Preços não definidos: custo desconhecido (AION_CHARTS_PRICE_IN/OUT).');
  if (!config.AION_CHARTS_OPENAI_API_KEY_FILE) return off('Ficheiro da chave não definido (AION_CHARTS_OPENAI_API_KEY_FILE).');
  const keyProblem = chartAionKeyPathProblem(config.AION_CHARTS_OPENAI_API_KEY_FILE);
  if (keyProblem) return off(`Ficheiro da chave recusado: ${keyProblem}.`);
  if (!config.AION_CHARTS_DATA_DIR) return off('Diretório do piloto não definido (AION_CHARTS_DATA_DIR): sem ledger não há teto persistente.');
  if (config.AION_CHARTS_PILOT_BUDGET_USD === undefined || config.AION_CHARTS_MAX_COST_USD_PER_DAY === undefined) {
    return off('Tetos de custo não definidos (AION_CHARTS_PILOT_BUDGET_USD e AION_CHARTS_MAX_COST_USD_PER_DAY).');
  }
  if (!base.allowedUsers.length) {
    return off('Piloto controlado: defina AION_CHARTS_ALLOWED_USERS com os nomes de utilizador autorizados.');
  }
  const file = config.AION_CHARTS_OPENAI_API_KEY_FILE;
  const readKey = deps.readKey ?? ((path: string) => readChartAionApiKey(path));
  return {
    ...base,
    provider: new OpenAIResponsesChartsProvider({
      model: config.AION_CHARTS_OPENAI_MODEL,
      priceInPerMillion: config.AION_CHARTS_PRICE_IN,
      priceOutPerMillion: config.AION_CHARTS_PRICE_OUT,
      apiKey: () => readKey(file),
      // URL fixo: a chave real só segue para o endpoint oficial (sem override por configuração).
      url: OPENAI_RESPONSES_URL,
      reasoningEffort: config.AION_CHARTS_REASONING_EFFORT,
      strictTools: config.AION_CHARTS_STRICT_TOOLS,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    }),
    providerName: 'openai',
    disabledReason: null,
    governor: governorFor(config.AION_CHARTS_DATA_DIR, config.AION_CHARTS_PILOT_BUDGET_USD, config.AION_CHARTS_MAX_COST_USD_PER_DAY),
  };
}

/**
 * gmj-aion: o GMJ AION (HERMES) propõe chamadas charts_* e o NetVision valida-as e executa-as localmente.
 * Sem chave de modelo no NetVision: só credencial de aplicação (Bearer+HMAC) para o adaptador, URL pelo túnel
 * (10.253.100.1; laboratório só em loopback com DEMO_MODE), lista de utilizadores autorizados e diretório do piloto
 * (ledger, lock e kill switch). Nunca há fallback para outro provedor.
 */
function gmjAionSetup(
  config: ChartAionSetupConfig,
  deps: { fetch?: typeof fetch; readKey?: (file: string) => Promise<string>; readHmacKey?: (file: string) => Promise<GmjAionHmacKey> },
  helpers: {
    base: { governor: null; limits: Partial<ChartAionLimits>; allowedUsers: string[]; adminOnly: boolean };
    off: (reason: string) => ChartAionSetup;
    governorFor: (dataDir: string, pilotBudgetUsd: number | null, dayBudgetUsd: number | null) => FileChartAionGovernor;
  },
): ChartAionSetup {
  const { base, off, governorFor } = helpers;
  const rawUrl = config.AION_CHARTS_GMJ_AION_URL;
  if (!rawUrl) return off('Endereço do adaptador AION não definido (AION_CHARTS_GMJ_AION_URL).');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return off('AION_CHARTS_GMJ_AION_URL inválido.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return off('AION_CHARTS_GMJ_AION_URL tem de ser http(s).');
  const host = parsed.hostname.toLowerCase();
  const tunnel = host === '10.253.100.1';
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  if (!config.DEMO_MODE && !tunnel) return off('gmj-aion só é permitido pelo túnel WireGuard (10.253.100.1): URL recusada.');
  if (!tunnel && !loopback) return off('gmj-aion de laboratório só pode apontar para loopback (simulador).');
  if (!base.allowedUsers.length) return off('Piloto controlado: defina AION_CHARTS_ALLOWED_USERS com os nomes de utilizador autorizados.');
  if (!config.AION_CHARTS_GMJ_AION_KEY_FILE) return off('Credencial de aplicação não definida (AION_CHARTS_GMJ_AION_KEY_FILE).');
  const keyProblem = chartAionKeyPathProblem(config.AION_CHARTS_GMJ_AION_KEY_FILE);
  if (keyProblem) return off(`Credencial do AION recusada: ${keyProblem}.`);
  if (!config.AION_CHARTS_GMJ_AION_HMAC_KEY_FILE) return off('Chave HMAC do adaptador AION não definida (AION_CHARTS_GMJ_AION_HMAC_KEY_FILE).');
  const hmacProblem = chartAionKeyPathProblem(config.AION_CHARTS_GMJ_AION_HMAC_KEY_FILE);
  if (hmacProblem) return off(`Chave HMAC do AION recusada: ${hmacProblem}.`);
  if (resolve(config.AION_CHARTS_GMJ_AION_HMAC_KEY_FILE) === resolve(config.AION_CHARTS_GMJ_AION_KEY_FILE)) {
    return off('A credencial HMAC tem de ser independente do Bearer (ficheiros distintos).');
  }
  if (!config.AION_CHARTS_DATA_DIR) return off('Diretório do piloto não definido (AION_CHARTS_DATA_DIR): sem ledger não há quota persistente.');
  const file = config.AION_CHARTS_GMJ_AION_KEY_FILE;
  const hmacFile = config.AION_CHARTS_GMJ_AION_HMAC_KEY_FILE;
  const readKey = deps.readKey ?? ((path: string) => readChartAionApiKey(path));
  const readHmac = deps.readHmacKey ?? ((path: string) => readChartAionHmacKey(path));
  return {
    ...base,
    // G07-C: alinhado ao worker HERMES operacional (128k entrada / 32768 saída / 16 voltas / 20 pedidos/dia).
    // Overrides explícitos de AION_CHARTS_MAX_OUTPUT_TOKENS/_TIMEOUT_MS continuam a aplicar-se.
    limits: { ...AION_CHARTS_GMJ_AION_LIMITS, ...base.limits },
    provider: new GmjAionChartsProvider({
      url: parsed.toString().replace(/\/+$/, ''),
      bearer: () => readKey(file),
      hmacKey: () => readHmac(hmacFile),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    }),
    providerName: 'gmj-aion',
    disabledReason: null,
    governor: governorFor(config.AION_CHARTS_DATA_DIR, config.AION_CHARTS_PILOT_BUDGET_USD ?? null, config.AION_CHARTS_MAX_COST_USD_PER_DAY ?? null),
  };
}

/** OpenCode Go: mesmas barreiras do provedor OpenAI + autorização escrita do OpenCode + chave própria do Go. */
function openCodeGoSetup(
  name: 'opencode-go' | 'opencode-go-sim',
  config: ChartAionSetupConfig,
  deps: { fetch?: typeof fetch; readKey?: (file: string) => Promise<string> },
  helpers: {
    base: { governor: null; limits: Partial<ChartAionLimits>; allowedUsers: string[]; adminOnly: boolean };
    off: (reason: string) => ChartAionSetup;
    governorFor: (dataDir: string, pilotBudgetUsd: number | null, dayBudgetUsd: number | null) => FileChartAionGovernor;
  },
): ChartAionSetup {
  const { base, off, governorFor } = helpers;
  const protocol = config.AION_CHARTS_OPENCODE_PROTOCOL ?? 'chat';
  // Modelo único: um valor diferente desliga o módulo em vez de ser trocado em silêncio.
  if (config.AION_CHARTS_OPENCODE_MODEL && config.AION_CHARTS_OPENCODE_MODEL !== OPENCODE_GO_PINNED_MODEL) {
    return off(`Modelo recusado: no OpenCode Go só é permitido ${OPENCODE_GO_PINNED_MODEL} (sem substituição).`);
  }
  if (config.AION_CHARTS_REASONING_EFFORT && config.AION_CHARTS_REASONING_EFFORT !== 'low') return off('OpenCode Go: AION_CHARTS_REASONING_EFFORT só pode ser «low».');
  const common = {
    protocol,
    model: OPENCODE_GO_PINNED_MODEL,
    servedModelPattern: OPENCODE_GO_SERVED_MODEL,
    reasoningEffort: 'low' as const,
    strictTools: config.AION_CHARTS_STRICT_TOOLS,
    echoReasoning: true,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  };
  if (name === 'opencode-go-sim') {
    // Simulador local: URL local e chave FICTÍCIA. NUNCA lê o ficheiro da chave nem aponta para o OpenCode.
    if (!config.AION_CHARTS_SIM_URL) return off('URL do simulador não definido (AION_CHARTS_SIM_URL).');
    const host = new URL(config.AION_CHARTS_SIM_URL).hostname.toLowerCase();
    if (host === 'opencode.ai' || host.endsWith('.opencode.ai')) return off('O simulador não pode apontar para o OpenCode.');
    if (!config.AION_CHARTS_DATA_DIR) return off('Diretório do piloto não definido (AION_CHARTS_DATA_DIR).');
    return {
      ...base,
      provider: new OpenCodeGoChartsProvider({
        ...common,
        label: 'opencode-go-sim',
        priceInPerMillion: config.AION_CHARTS_PRICE_IN ?? OPENCODE_GO_PEAK_PRICES.in,
        priceOutPerMillion: config.AION_CHARTS_PRICE_OUT ?? OPENCODE_GO_PEAK_PRICES.out,
        apiKey: async () => CHART_AION_SIM_KEY,
        url: config.AION_CHARTS_SIM_URL,
      }),
      providerName: 'opencode-go-sim',
      disabledReason: null,
      governor: governorFor(config.AION_CHARTS_DATA_DIR, config.AION_CHARTS_PILOT_BUDGET_USD ?? null, config.AION_CHARTS_MAX_COST_USD_PER_DAY ?? null),
    };
  }
  if (!config.AION_CHARTS_ALLOW_PAID_AI) return off('Provedor pago não autorizado (AION_CHARTS_ALLOW_PAID_AI).');
  if (!helpers.base.allowedUsers.length) {
    return off('Piloto controlado: defina AION_CHARTS_ALLOWED_USERS com os nomes de utilizador autorizados.');
  }
  if (!config.AION_CHARTS_OPENCODE_USE_AUTHORIZED) {
    return off('OpenCode Go bloqueado: os termos do Go limitam o uso a agentes de programação; falta autorização escrita do OpenCode (AION_CHARTS_OPENCODE_USE_AUTHORIZED).');
  }
  if (protocol !== 'chat') return off('OpenCode Go real: só o protocolo chat (API nativa do DeepSeek Flash).');
  if (config.AION_CHARTS_PRICE_IN === undefined || config.AION_CHARTS_PRICE_OUT === undefined) return off('Preços não definidos: custo desconhecido (AION_CHARTS_PRICE_IN/OUT).');
  if (config.AION_CHARTS_PRICE_IN < OPENCODE_GO_PEAK_PRICES.in || config.AION_CHARTS_PRICE_OUT < OPENCODE_GO_PEAK_PRICES.out) {
    return off(`Preços abaixo do pico do catálogo (${OPENCODE_GO_PEAK_PRICES.in}/${OPENCODE_GO_PEAK_PRICES.out}): o teto ficaria subestimado.`);
  }
  if (!config.AION_CHARTS_OPENCODE_API_KEY_FILE) return off('Ficheiro da chave não definido (AION_CHARTS_OPENCODE_API_KEY_FILE).');
  if (config.AION_CHARTS_OPENAI_API_KEY_FILE && resolve(config.AION_CHARTS_OPENAI_API_KEY_FILE) === resolve(config.AION_CHARTS_OPENCODE_API_KEY_FILE)) {
    return off('A chave do OpenCode Go não pode ser o mesmo ficheiro da chave OpenAI.');
  }
  const keyProblem = chartAionKeyPathProblem(config.AION_CHARTS_OPENCODE_API_KEY_FILE);
  if (keyProblem) return off(`Ficheiro da chave recusado: ${keyProblem}.`);
  if (!config.AION_CHARTS_DATA_DIR) return off('Diretório do piloto não definido (AION_CHARTS_DATA_DIR): sem ledger não há teto persistente.');
  if (config.AION_CHARTS_PILOT_BUDGET_USD === undefined || config.AION_CHARTS_MAX_COST_USD_PER_DAY === undefined) {
    return off('Tetos de custo não definidos (AION_CHARTS_PILOT_BUDGET_USD e AION_CHARTS_MAX_COST_USD_PER_DAY).');
  }
  const file = config.AION_CHARTS_OPENCODE_API_KEY_FILE;
  const readKey = deps.readKey ?? ((path: string) => readChartAionApiKey(path));
  return {
    ...base,
    provider: new OpenCodeGoChartsProvider({
      ...common,
      priceInPerMillion: config.AION_CHARTS_PRICE_IN,
      priceOutPerMillion: config.AION_CHARTS_PRICE_OUT,
      // Uma chave ilegível ou de outro fornecedor suspende o módulo; nunca segue para a rede.
      apiKey: async () => {
        const key = await readKey(file).catch(() => null);
        if (!key?.startsWith('oc_sk_')) throw new ChartsProviderError('Fornecedor recusou ou não é seguro continuar (chave do OpenCode inválida)', 'BLOCKED');
        return key;
      },
      // URL fixo: a chave só segue para o endpoint oficial documentado (sem override por configuração).
      url: OPENCODE_GO_CHAT_URL,
    }),
    providerName: 'opencode-go',
    disabledReason: null,
    governor: governorFor(config.AION_CHARTS_DATA_DIR, config.AION_CHARTS_PILOT_BUDGET_USD, config.AION_CHARTS_MAX_COST_USD_PER_DAY),
  };
}
