/**
 * Parser for the single read-only Huawei VRP command `display interface brief`.
 *
 * The output is a legend followed by a fixed-width table. Column alignment
 * varies between VRP releases and interface name lengths, so the parser does
 * not rely on fixed offsets: it classifies the whitespace-separated tokens and
 * keeps the original PHY/Protocol strings instead of inventing states.
 */

export interface InterfaceBriefEntry {
  name: string;
  /** Name without the VRP sub-rate suffix, e.g. `100GE0/1/53` for `100GE0/1/53(100M)`. */
  baseName: string;
  phy: string;
  protocol: string;
  /** PHY `*down` — administratively disabled (`shutdown`) on the interface. */
  adminDown: boolean;
  /** Protocol is not `up` for any reason (PHY down, admin down, L2/L3 down...). */
  protocolDown: boolean;
  inUtiPercent: number | null;
  outUtiPercent: number | null;
  inErrors: number | null;
  outErrors: number | null;
}

export interface InterfaceBriefParseResult {
  interfaces: InterfaceBriefEntry[];
  headerFound: boolean;
  unparsedLines: string[];
  warnings: string[];
  /** Header plus at least one interface row were understood. */
  complete: boolean;
}

// eslint-disable-next-line no-control-regex -- ANSI escapes are part of real CLI captures.
const ANSI_ESCAPE = /\u001b\[[0-9;?]*[A-Za-z]/g;
const MORE_MARKER = /^-{2,}\s*more\s*-{2,}$/i;
const HEADER_LINE = /^\s*Interface\s+PHY\b/i;
const LEGEND_LINE =
  /^(?:PHY\s*:|InUti\/OutUti\s*:|[*#^]?down\s*:|\([A-Za-z]{1,2}\)\s*:|[A-Za-z][A-Za-z ]{0,40}:\s*\S)/;
const CLI_PROMPT = /^\s*(?:<[^>\r\n]{1,80}>|\[[~*]?[^\]\r\n]{1,80}\])\s*$/;
/** VRP appends a rate suffix to a port name on sub-rate (`port-mode`) ports. */
const INTERFACE_NAME = /^(?=.*[A-Za-z])[A-Za-z0-9][A-Za-z0-9._/-]{0,63}(?:\(\d+(?:\.\d+)?[KMG]?\))?$/;
const RATE_SUFFIX = /\(\d+(?:\.\d+)?[KMG]?\)$/;
const STATE_TOKEN =
  /^(?:[*#^]?(?:up|down)(?:\([A-Za-z]{1,2}\))?|up\*|down\*|\([A-Za-z]{1,2}\))$/i;
const PERCENT_TOKEN = /^\d+(?:\.\d+)?%$/;
const ABSENT_TOKEN = /^(?:--|-)$/;
const INTEGER_TOKEN = /^\d{1,12}$/;

function stripControls(line: string): string {
  return line.replace(ANSI_ESCAPE, "").replace(/\r/g, "");
}

function percentValue(token: string): number | null {
  if (PERCENT_TOKEN.test(token)) {
    const value = Number.parseFloat(token.slice(0, -1));
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function integerValue(token: string): number | null {
  if (INTEGER_TOKEN.test(token)) {
    const value = Number.parseInt(token, 10);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

/**
 * Splits the trailing columns of one interface row. Huawei places InUti/OutUti
 * before inErrors/outErrors, and any of them may be replaced by `--` on
 * platforms (or interfaces) where the counter is not reported.
 */
function parseTrailingColumns(tokens: string[]): {
  inUtiPercent: number | null;
  outUtiPercent: number | null;
  inErrors: number | null;
  outErrors: number | null;
  leftover: string[];
} {
  const utilization: Array<number | null> = [];
  const numbers: number[] = [];
  const leftover: string[] = [];
  for (const token of tokens) {
    if (PERCENT_TOKEN.test(token)) {
      utilization.push(percentValue(token));
      continue;
    }
    if (ABSENT_TOKEN.test(token)) {
      utilization.push(null);
      continue;
    }
    const integer = integerValue(token);
    if (integer !== null) {
      numbers.push(integer);
      continue;
    }
    leftover.push(token);
  }
  return {
    inUtiPercent: utilization[0] ?? null,
    outUtiPercent: utilization[1] ?? null,
    inErrors: numbers[0] ?? null,
    outErrors: numbers[1] ?? null,
    leftover,
  };
}

export function parseInterfaceBrief(output: string): InterfaceBriefParseResult {
  const lines = String(output ?? "").split("\n").map(stripControls);
  const unparsedLines: string[] = [];
  const warnings: string[] = [];
  const interfaces: InterfaceBriefEntry[] = [];
  let headerFound = false;
  let inTable = false;
  let leftoverRows = 0;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (MORE_MARKER.test(trimmed)) continue;
    if (CLI_PROMPT.test(trimmed)) {
      if (inTable) inTable = false;
      continue;
    }
    if (/^(?:quit|exit)$/i.test(trimmed)) {
      if (inTable) inTable = false;
      continue;
    }
    if (HEADER_LINE.test(trimmed)) {
      headerFound = true;
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (LEGEND_LINE.test(trimmed)) continue;

    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 3) {
      if (unparsedLines.length < 20) unparsedLines.push(trimmed);
      continue;
    }
    const [name, phy, protocol] = tokens as [string, string, string];
    if (!INTERFACE_NAME.test(name) || !STATE_TOKEN.test(phy) || !STATE_TOKEN.test(protocol)) {
      if (unparsedLines.length < 20) unparsedLines.push(trimmed);
      continue;
    }
    const trailing = parseTrailingColumns(tokens.slice(3));
    if (trailing.leftover.length) {
      leftoverRows += 1;
      if (unparsedLines.length < 20) unparsedLines.push(trimmed);
    }
    interfaces.push({
      name,
      baseName: name.replace(RATE_SUFFIX, ""),
      phy,
      protocol,
      adminDown: /^\*down/i.test(phy),
      protocolDown: !/^up/i.test(protocol),
      inUtiPercent: trailing.inUtiPercent,
      outUtiPercent: trailing.outUtiPercent,
      inErrors: trailing.inErrors,
      outErrors: trailing.outErrors,
    });
  }

  if (!headerFound) warnings.push("HEADER_NOT_FOUND");
  if (headerFound && interfaces.length === 0) warnings.push("NO_INTERFACE_ROWS");
  if (leftoverRows > 0) warnings.push(`UNEXPECTED_COLUMNS:${leftoverRows}`);

  return {
    interfaces,
    headerFound,
    unparsedLines,
    warnings,
    complete: headerFound && interfaces.length > 0,
  };
}

/** Removes prompt echoes, pagination markers and ANSI noise from a raw capture. */
export function cleanInterfaceBriefOutput(output: string, sentCommands: readonly string[] = []): string {
  const echoes = new Set(sentCommands.map((command) => command.trim()));
  const kept: string[] = [];
  for (const rawLine of String(output ?? "").split("\n")) {
    const stripped = stripControls(rawLine)
      .replace(/^\s*(?:<[^>\r\n]{1,80}>|\[[~*]?[^\]\r\n]{1,80}\])\s*/, "")
      .trimEnd();
    const trimmed = stripped.trim();
    if (!trimmed) continue;
    if (MORE_MARKER.test(trimmed)) continue;
    if (CLI_PROMPT.test(trimmed)) continue;
    if (echoes.has(trimmed)) continue;
    if (/^(?:screen-length|display interface brief|quit|exit)$/i.test(trimmed)) continue;
    kept.push(stripped);
  }
  return kept.join("\n");
}

export function truncateRaw(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0) return { text: "", truncated: text.length > 0 };
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}
