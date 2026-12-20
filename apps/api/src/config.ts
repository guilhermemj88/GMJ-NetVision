import { z } from 'zod';

export const envSchema = z.object({
  DEMO_MODE: z
    .string()
    .default('true')
    .transform((value) => value === 'true'),
  PORT: z.coerce.number().int().positive().default(3333),
  HOST: z.string().default('0.0.0.0'),
  ZABBIX_URL: z.string().url().optional().or(z.literal('')),
  ZABBIX_TOKEN: z.string().optional(),
  ZABBIX_AUTH_MODE: z.enum(['AUTH_FIELD', 'BEARER']).default('AUTH_FIELD'),
  CREDENTIAL_ENCRYPTION_KEY: z.string().optional(),
  SNMP_POLLING_ENABLED: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  SNMP_POLL_INTERVAL_SECONDS: z.coerce.number().int().min(15).default(60),
  /** Evolução SNMP paralela (Seção 6): feature flag DESLIGADA por padrão; não altera o poller sequencial homologado. */
  SNMP_POLL_PARALLEL_ENABLED: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  SNMP_POLL_HOST_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(4),
  SNMP_POLL_HOST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(90_000),
  SNMP_POLL_HOST_MAX_BACKOFF_MS: z.coerce.number().int().min(15_000).max(3_600_000).default(900_000),
  SNMP_POLL_HOST_MAX_FAILURES: z.coerce.number().int().min(1).max(20).default(3),
  /**
   * Jitter residual determinístico por slot (fração do intervalo; 0 desliga).
   * Default 1%; o poller limita o valor efetivo a 5% e ignora valores legados maiores.
   */
  SNMP_POLL_JITTER_RATIO: z.coerce.number().min(0).max(0.5).default(0.01),
  /** IDs de host (separados por vírgula) com prioridade no pool; nunca aumenta a concorrência. */
  SNMP_POLL_PRIORITY_HOST_IDS: z
    .string()
    .default('')
    .transform((value) => value.split(',').map((item) => item.trim()).filter((item) => item.length > 0)),
  /** No modo paralelo, descoberta IF-MIB horária roda em tarefa própria e separada dos contadores. */
  SNMP_POLL_SEPARATE_DISCOVERY: z
    .string()
    .default('true')
    .transform((value) => value !== 'false'),
  SNMP_POLL_DISCOVERY_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  /** Cadência alvo da coleta de tráfego por equipamento no modo paralelo (180 s). */
  SNMP_POLL_TRAFFIC_INTERVAL_SECONDS: z.coerce.number().int().min(15).max(3600).default(180),
  /** Tarefas auxiliares (óptica/MPLS/PPP/BGP) em jobs próprios não herdam a cadência de tráfego de 180 s. */
  SNMP_POLL_AUX_INTERVAL_SECONDS: z.coerce.number().int().min(15).max(3600).default(360),
  SNMP_POLL_DISCOVERY_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
  SNMP_POLL_SEPARATE_AUXILIARY: z
    .string()
    .default('true')
    .transform((value) => value !== 'false'),
  /** Lease PostgreSQL por host: impede coleta duplicada entre processos; fail-closed se a tabela não existir. */
  SNMP_POLL_LEASE_ENABLED: z
    .string()
    .default('true')
    .transform((value) => value !== 'false'),
  SNMP_POLL_LEASE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(60),
  SNMP_POLL_LEASE_RETRY_SECONDS: z.coerce.number().int().min(1).max(60).default(5),
  /** Cadência explícita do coletor legado (hosts fora da allowlist paralela); default = cadência de tráfego. */
  SNMP_POLL_LEGACY_INTERVAL_SECONDS: z.coerce.number().int().min(15).max(3600).optional(),
  /**
   * Governador global de requisições SNMP (todos os coletores/processos).
   * Defaults derivados das medições reais da IMPLANTAR; ver docs/COLETORES_SNMP.md.
   */
  SNMP_RATE_LIMIT_ENABLED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? undefined : !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase()))),
  SNMP_MAX_REQUESTS_PER_SECOND: z.coerce.number().min(0.1).max(10_000).default(12),
  SNMP_MAX_BURST: z.coerce.number().int().min(1).max(100_000).default(24),
  SNMP_MAX_IN_FLIGHT_GLOBAL: z.coerce.number().int().min(1).max(1_000).default(8),
  SNMP_MAX_IN_FLIGHT_PER_HOST: z.coerce.number().int().min(1).max(100).default(2),
  SNMP_BUDGET_POLL_PERCENT: z.coerce.number().min(0).max(100).default(45),
  SNMP_BUDGET_AUXILIARY_PERCENT: z.coerce.number().min(0).max(100).default(20),
  SNMP_BUDGET_DISCOVERY_PERCENT: z.coerce.number().min(0).max(100).default(10),
  SNMP_BUDGET_FAST_PERCENT: z.coerce.number().min(0).max(100).default(25),
  SNMP_RATE_LIMIT_BUDGET_FILE: z.string().optional(),
  /** Em produção com arquivo compartilhado, falha do arquivo falha fechado (sem fallback local). */
  SNMP_RATE_LIMIT_BUDGET_REQUIRED: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? undefined : !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase()))),
  /** Permissão do arquivo compartilhado: 0600 (privado) ou 0660 (grupo compartilhado API/Observer). */
  SNMP_RATE_LIMIT_BUDGET_FILE_MODE: z.string().optional(),
  /** TTL das reservas em voo no arquivo compartilhado (recupera slots de processos encerrados). */
  SNMP_RATE_LIMIT_RESERVATION_TTL_MS: z.coerce.number().int().min(5_000).max(600_000).default(30_000),
  /** Piloto: lista de hostIds (vírgula) permitidos no modo paralelo; vazio = todos os hosts elegíveis. */
  SNMP_POLL_HOST_ALLOWLIST: z
    .string()
    .default('')
    .transform((value) => value.split(',').map((item) => item.trim()).filter((item) => item.length > 0)),
  /**
   * Coleta seletiva de tráfego por interface (perfis 60/120/180/300/600 s). DESLIGADA por padrão:
   * a configuração pode ser preparada na Web/BD mesmo desligada; o agendador só roda ligado.
   */
  SNMP_POLL_SELECTIVE_ENABLED: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  /** Tetos de segurança da instalação (nunca acima dos limites partilhados SNMP_COLLECTION_LIMITS). */
  SNMP_POLL_SELECTIVE_MAX_INTERFACES: z.coerce.number().int().min(1).max(256).default(128),
  SNMP_POLL_SELECTIVE_MAX_INTERFACES_PER_HOST: z.coerce.number().int().min(1).max(48).default(24),
  SNMP_POLL_SELECTIVE_MAX_REQUESTS_PER_SECOND: z.coerce.number().min(0.1).max(4).default(2),
  /** Interfaces por requisição GET na coleta seletiva (6 OIDs por interface). */
  SNMP_POLL_SELECTIVE_INTERFACES_PER_REQUEST: z.coerce.number().int().min(1).max(8).default(4),
  /** Workers dedicados à coleta seletiva (compartilham o pool global SNMP_POLL_HOST_CONCURRENCY). */
  SNMP_POLL_SELECTIVE_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(2),
  /** Intervalo de releitura do plano (configuração → agendador). */
  SNMP_POLL_SELECTIVE_PLAN_REFRESH_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
  /**
   * Históricos LONGOS (30d/90d/180d/365d) a partir dos agregados horários (History + Trends). DESLIGADO por padrão: só ligar depois da migration
   * 20261125000000 e de o agregador ter populado InterfaceMetricHourly.
   */
  SNMP_LONG_HISTORY_ENABLED: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  OPTICAL_POLL_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(300),
  /** Validade dos thresholds opticos coletados por SSH (slow path). */
  OPTICAL_THRESHOLD_REFRESH_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  /** Cooldown por device depois de falha SSH ao coletar thresholds. */
  OPTICAL_THRESHOLD_FAILURE_COOLDOWN_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  /**
   * Rótulo da instalação (IMPLANTAR, SPEEDWAY, VNT, ITOP). O isolamento é a fronteira da implantação; o módulo
   * GRÁFICOS devolve o rótulo e recusa o parâmetro `operator` que não lhe corresponda.
   */
  NETVISION_OPERATOR: z.string().trim().min(1).max(40).default('UNKNOWN'),
  DEMO_ADMIN_PASSWORD: z.string().min(1).default('admin'),
  DEFAULT_ADMIN_USERNAME: z.string().min(1).default('admin'),
  DEFAULT_ADMIN_EMAIL: z.string().email().default('admin@netvision.local'),
  DEFAULT_ADMIN_NAME: z.string().default('Administrador'),
  DEFAULT_ADMIN_PASSWORD: z.string().min(1).default('admin'),
  /**
   * Snapshot do gráfico do alarme (renderer isolado em 127.0.0.1:3351). Sem
   * estas variaveis o recurso fica DESLIGADO e o alarme segue texto-only.
   */
  SNAPSHOT_RENDERER_URL: z.string().optional(),
  SNAPSHOT_SIGNING_KEY: z.string().min(16).optional(),
  SNAPSHOT_WEB_INTERNAL_URL: z.string().optional(),
  SNAPSHOT_PUBLIC_API_URL: z.string().optional(),
  SNAPSHOT_CACHE_DIR: z.string().default('/var/lib/netvision-alarm-snapshots'),
  SNAPSHOT_TTL_SECONDS: z.coerce.number().int().min(60).max(7200).default(900),
  /** Retencao dos PNGs no cache do snapshot (horas). */
  SNAPSHOT_CACHE_KEEP_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  /**
   * AION GRÁFICOS (F4, contexto AION_CHARTS). Sem valor: `lab` em DEMO_MODE e `disabled` em produção.
   * `openai` só liga com AION_CHARTS_ALLOW_PAID_AI=true, modelo, preços e ficheiro de chave PRÓPRIO deste módulo.
   */
  AION_CHARTS_PROVIDER: z.enum(['disabled', 'lab', 'gmj-aion', 'openai', 'openai-sim', 'opencode-go', 'opencode-go-sim']).optional(),
  AION_CHARTS_ALLOW_PAID_AI: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  AION_CHARTS_OPENAI_MODEL: z.string().trim().min(1).max(80).optional(),
  AION_CHARTS_PRICE_IN: z.coerce.number().positive().max(1000).optional(),
  AION_CHARTS_PRICE_OUT: z.coerce.number().positive().max(1000).optional(),
  AION_CHARTS_OPENAI_API_KEY_FILE: z.string().trim().min(1).optional(),
  /** F5 — piloto: diretório do ledger/lock/kill switch (obrigatório para openai e openai-sim). */
  AION_CHARTS_DATA_DIR: z.string().trim().min(1).optional(),
  AION_CHARTS_KILL_SWITCH_FILE: z.string().trim().min(1).optional(),
  /** Teto TOTAL do piloto e teto diário da instalação, em USD (obrigatórios para openai). */
  AION_CHARTS_PILOT_BUDGET_USD: z.coerce.number().positive().max(100).optional(),
  AION_CHARTS_MAX_COST_USD_PER_DAY: z.coerce.number().positive().max(50).optional(),
  AION_CHARTS_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(32768).optional(),
  AION_CHARTS_REASONING_EFFORT: z.enum(['none', 'minimal', 'low', 'medium']).optional(),
  /** Structured Outputs nas ferramentas (padrão true); false só como recurso se o modelo rejeitar `strict`. */
  AION_CHARTS_STRICT_TOOLS: z
    .string()
    .default('true')
    .transform((value) => value !== 'false'),
  // G07-C: tetos alinhados ao worker operacional (chamada 285 s; mensagem 300 s).
  AION_CHARTS_MODEL_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).optional(),
  AION_CHARTS_TURN_TIMEOUT_MS: z.coerce.number().int().min(5000).max(900000).optional(),
  /** Só openai-sim/opencode-go-sim: URL do simulador local (nunca o fornecedor real; nunca recebe a chave real). */
  AION_CHARTS_SIM_URL: z.string().trim().url().optional(),
  /**
   * OpenCode Go (assinatura). Adaptador independente; exige, além de AION_CHARTS_ALLOW_PAID_AI, a confirmação explícita
   * de que o uso fora de agentes de programação foi autorizado por escrito pelo OpenCode (os termos do Go pedem
   * «typical coding agent traffic»). Chave em ficheiro PRÓPRIO (não a da OpenAI nem a de outros agentes).
   */
  AION_CHARTS_OPENCODE_USE_AUTHORIZED: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  AION_CHARTS_OPENCODE_MODEL: z.string().trim().min(1).max(80).optional(),
  AION_CHARTS_OPENCODE_PROTOCOL: z.enum(['chat', 'responses']).optional(),
  AION_CHARTS_OPENCODE_API_KEY_FILE: z.string().trim().min(1).optional(),
  /**
   * gmj-aion: adaptador do GMJ AION (HERMES) que propõe chamadas charts_* sem as executar; o NetVision valida e
   * executa localmente. URL conceitual pelo túnel: http://10.253.100.1:8642 (laboratório: loopback, DEMO_MODE).
   */
  AION_CHARTS_GMJ_AION_URL: z.string().trim().url().optional(),
  /** Token de identidade de serviço NetVision -> AION (Authorization, ficheiro próprio 0400/0600, fora do repositório; nunca a chave de um modelo). */
  AION_CHARTS_GMJ_AION_KEY_FILE: z.string().trim().min(1).optional(),
  /** Chave HMAC de integridade do corpo (JSON `{"keyId","secret"}`), independente do Bearer e rotacionável (ficheiro próprio 0400/0600). */
  AION_CHARTS_GMJ_AION_HMAC_KEY_FILE: z.string().trim().min(1).optional(),
  /**
   * Piloto controlado: nomes de utilizador (separados por vírgula) autorizados a usar o AION GRÁFICOS.
   * Obrigatório com provedor pago; vazio = ninguém autorizado. Comparação sem distinção de maiúsculas.
   */
  AION_CHARTS_ALLOWED_USERS: z
    .string()
    .default('')
    .transform((value) => value.split(',').map((item) => item.trim().toLowerCase()).filter((item) => item.length > 0))
    .refine((items) => items.length <= 20 && items.every((item) => /^[a-z0-9_.@-]{1,64}$/.test(item)), 'AION_CHARTS_ALLOWED_USERS inválido'),
});

const parsed = envSchema.parse(process.env);
const isTest = process.env.NODE_ENV === 'test';

// Tests must not inherit production integration settings from the host running
// the suite. Keeping them in demo mode prevents accidental PostgreSQL, SNMP or
// Zabbix access and makes the API tests deterministic on deployment servers.
export const config = {
  ...parsed,
  DEMO_MODE: isTest ? true : parsed.DEMO_MODE,
  SNMP_POLLING_ENABLED: isTest ? false : parsed.SNMP_POLLING_ENABLED,
  SNMP_LONG_HISTORY_ENABLED: isTest ? false : parsed.SNMP_LONG_HISTORY_ENABLED,
  ZABBIX_URL: isTest ? undefined : parsed.ZABBIX_URL,
  ZABBIX_TOKEN: isTest ? undefined : parsed.ZABBIX_TOKEN,
  SNAPSHOT_RENDERER_URL: isTest ? undefined : parsed.SNAPSHOT_RENDERER_URL,
  SNAPSHOT_SIGNING_KEY: isTest ? undefined : parsed.SNAPSHOT_SIGNING_KEY,
  SNAPSHOT_WEB_INTERNAL_URL: isTest ? undefined : parsed.SNAPSHOT_WEB_INTERNAL_URL,
  SNAPSHOT_PUBLIC_API_URL: isTest ? undefined : parsed.SNAPSHOT_PUBLIC_API_URL,
  // Testes nunca usam o provedor pago: o AION GRÁFICOS fica no laboratório (sem rede).
  AION_CHARTS_PROVIDER: isTest ? ('lab' as const) : parsed.AION_CHARTS_PROVIDER,
  AION_CHARTS_ALLOW_PAID_AI: isTest ? false : parsed.AION_CHARTS_ALLOW_PAID_AI,
  AION_CHARTS_OPENCODE_USE_AUTHORIZED: isTest ? false : parsed.AION_CHARTS_OPENCODE_USE_AUTHORIZED,
};
