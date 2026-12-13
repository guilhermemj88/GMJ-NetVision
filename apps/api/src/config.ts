import { z } from 'zod';

/** Aceita vazio/não definido como `undefined` para não cair no `coerce.number()` (0). */
const optionalSeconds = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? undefined : value),
  z.coerce.number().int().min(60).max(86_400).optional(),
);

const envSchema = z.object({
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
   * Rótulo da instalação (IMPLANTAR, SPEEDWAY, VNT, ITOP). O NetVision não tem
   * entidade multi-operadora no banco: o isolamento é a fronteira da implantação.
   * Este valor é devolvido nas leituras PPPoE e confere o parâmetro `operator`.
   */
  NETVISION_OPERATOR: z.string().trim().min(1).max(40).default('UNKNOWN'),
  /**
   * Inventário de sessões PPPoE individuais. Fica desligado até existir coletor
   * validado (HUAWEI-BRAS-PPPoX-MIB / JUNIPER-SUBSCRIBER-MIB / RADIUS). Com a
   * flag desligada a API nem consulta a tabela de sessões.
   */
  PPPOE_SESSION_INVENTORY_ENABLED: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Autoriza OPERATOR (além de ADMIN) a confirmar a função PPPoE. VIEWER é
   * sempre recusado (403) e o MCP/AION não tem rota de escrita. Default false:
   * a política RBAC local precisa autorizar explicitamente.
   */
  PPPOE_ROLE_OPERATOR_CAN_CONFIRM: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Histórico agregado de contagens PPPoE (série temporal por BNG). Desligado
   * por padrão: depende da migration `20261211120000_pppoe_session_inventory`
   * ou de migration própria, que não é aplicada automaticamente.
   */
  PPPOE_HISTORY_ENABLED: z
    .string()
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Janela de frescor (segundos) das leituras PPPoE no resumo/histórico. Ausente
   * mantém 180 s (Huawei/MikroTik) e 660 s (Juniper). A janela precisa cobrir o
   * ciclo real de poll da implantação; na IMPLANTAR o ciclo medido é ~6 min.
   */
  PPPOE_FRESHNESS_WINDOW_SECONDS: optionalSeconds,
  PPPOE_JUNIPER_FRESHNESS_WINDOW_SECONDS: optionalSeconds,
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
};
