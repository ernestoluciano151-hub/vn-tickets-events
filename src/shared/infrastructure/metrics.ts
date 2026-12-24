import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";

/**
 * Métricas em memória no formato de texto do Prometheus (versão 0.0.4), sem dependências.
 *
 * Porquê código próprio (ADR-0015): só precisamos de contadores, gauges e histogramas com
 * etiquetas, numa única instância da app (ADR-0006), e o formato de exposição é simples e estável.
 * O registo vive em `globalThis` para que route handlers, server actions e `instrumentation.ts`
 * (bundles distintos) partilhem os mesmos valores no processo.
 *
 * Regra das etiquetas: só valores de um conjunto fechado (nome da rota, estado HTTP, resultado).
 * Nunca IDs, emails, IPs ou tokens — cada valor diferente cria uma série nova.
 */

export type Labels = Record<string, string>;

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
/** Limite defensivo de séries por métrica: protege a memória contra etiquetas mal escolhidas. */
const MAX_SERIES = 500;

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function escapeHelp(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
}

function labelKey(labelNames: readonly string[], labels: Labels): string {
  return labelNames.map((n) => labels[n] ?? "").join("\u0000");
}

function renderLabels(pairs: [string, string][]): string {
  if (pairs.length === 0) return "";
  return `{${pairs.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(",")}}`;
}

function formatValue(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "+Inf";
  if (value === -Infinity) return "-Inf";
  return String(value);
}

interface Metric {
  readonly name: string;
  render(): string;
}

abstract class LabelledMetric<S> implements Metric {
  protected readonly series = new Map<string, { labels: [string, string][]; state: S }>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly string[],
  ) {
    if (!NAME.test(name)) throw new Error(`Nome de métrica inválido: ${name}`);
    for (const l of labelNames) if (!LABEL_NAME.test(l) || l === "le") throw new Error(`Etiqueta inválida: ${l}`);
  }

  protected abstract initial(): S;

  protected get(labels: Labels): S | undefined {
    const key = labelKey(this.labelNames, labels);
    let entry = this.series.get(key);
    if (!entry) {
      if (this.series.size >= MAX_SERIES) return undefined;
      entry = { labels: this.labelNames.map((n) => [n, labels[n] ?? ""]), state: this.initial() };
      this.series.set(key, entry);
    }
    return entry.state;
  }

  reset(): void {
    this.series.clear();
  }

  abstract render(): string;
}

export class Counter extends LabelledMetric<{ value: number }> {
  protected initial() {
    return { value: 0 };
  }

  inc(labels: Labels = {}, by = 1): void {
    if (!(by >= 0)) return; // contadores só sobem
    const s = this.get(labels);
    if (s) s.value += by;
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${escapeHelp(this.help)}`, `# TYPE ${this.name} counter`];
    for (const { labels, state } of this.series.values()) {
      lines.push(`${this.name}${renderLabels(labels)} ${formatValue(state.value)}`);
    }
    return lines.join("\n");
  }
}

export class Gauge extends LabelledMetric<{ value: number }> {
  protected initial() {
    return { value: 0 };
  }

  set(labels: Labels, value: number): void {
    const s = this.get(labels);
    if (s) s.value = value;
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${escapeHelp(this.help)}`, `# TYPE ${this.name} gauge`];
    for (const { labels, state } of this.series.values()) {
      lines.push(`${this.name}${renderLabels(labels)} ${formatValue(state.value)}`);
    }
    return lines.join("\n");
  }
}

export class Histogram extends LabelledMetric<{ buckets: number[]; sum: number; count: number }> {
  readonly bounds: readonly number[];

  constructor(name: string, help: string, labelNames: readonly string[], bounds: readonly number[]) {
    super(name, help, labelNames);
    const sorted = [...bounds].sort((a, b) => a - b);
    if (sorted.length === 0 || new Set(sorted).size !== sorted.length) throw new Error("Limites de histograma inválidos");
    this.bounds = sorted;
  }

  protected initial() {
    return { buckets: this.bounds.map(() => 0), sum: 0, count: 0 };
  }

  observe(labels: Labels, value: number): void {
    if (!Number.isFinite(value)) return;
    const s = this.get(labels);
    if (!s) return;
    s.sum += value;
    s.count += 1;
    const i = this.bounds.findIndex((b) => value <= b);
    if (i >= 0) s.buckets[i] += 1;
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${escapeHelp(this.help)}`, `# TYPE ${this.name} histogram`];
    for (const { labels, state } of this.series.values()) {
      // Os buckets do formato Prometheus são cumulativos.
      let cumulative = 0;
      this.bounds.forEach((bound, i) => {
        cumulative += state.buckets[i];
        lines.push(`${this.name}_bucket${renderLabels([...labels, ["le", formatValue(bound)]])} ${cumulative}`);
      });
      lines.push(`${this.name}_bucket${renderLabels([...labels, ["le", "+Inf"]])} ${state.count}`);
      lines.push(`${this.name}_sum${renderLabels(labels)} ${formatValue(state.sum)}`);
      lines.push(`${this.name}_count${renderLabels(labels)} ${state.count}`);
    }
    return lines.join("\n");
  }
}

export class Registry {
  private readonly metrics = new Map<string, Metric>();

  private add<M extends Metric>(metric: M): M {
    const existing = this.metrics.get(metric.name);
    if (existing) {
      if (existing.constructor !== metric.constructor) throw new Error(`Métrica ${metric.name} já existe com outro tipo`);
      return existing as M;
    }
    this.metrics.set(metric.name, metric);
    return metric;
  }

  counter(name: string, help: string, labelNames: readonly string[] = []): Counter {
    return this.add(new Counter(name, help, labelNames));
  }

  gauge(name: string, help: string, labelNames: readonly string[] = []): Gauge {
    return this.add(new Gauge(name, help, labelNames));
  }

  histogram(name: string, help: string, labelNames: readonly string[], bounds: readonly number[]): Histogram {
    return this.add(new Histogram(name, help, labelNames, bounds));
  }

  names(): string[] {
    return [...this.metrics.keys()];
  }

  render(): string {
    return `${[...this.metrics.values()].map((m) => m.render()).join("\n")}\n`;
  }
}

export const PROMETHEUS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

// ---------------------------------------------------------------------------------------------
// Métricas da aplicação (definidas uma vez por processo).
// ---------------------------------------------------------------------------------------------

function createAppMetrics(registry: Registry) {
  return {
    registry,
    httpRequests: registry.counter("vn_http_requests_total", "Pedidos às rotas de API, por rota, método e estado HTTP.", [
      "route",
      "method",
      "status",
    ]),
    httpDuration: registry.histogram(
      "vn_http_request_duration_seconds",
      "Duração dos pedidos às rotas de API (até à resposta; num SSE, até abrir o stream).",
      ["route"],
      [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    ),
    unhandledErrors: registry.counter(
      "vn_unhandled_errors_total",
      "Erros não tratados capturados pelo Next.js (páginas, server actions, rotas), por tipo de rota.",
      ["route_type"],
    ),
    checkinDuration: registry.histogram(
      "vn_checkin_validation_duration_seconds",
      "Latência da validação de bilhetes no servidor, por canal e resultado.",
      ["channel", "result"],
      [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5, 5],
    ),
    webhooks: registry.counter("vn_webhooks_total", "Webhooks de pagamento recebidos, por provider e desfecho.", [
      "provider",
      "outcome",
    ]),
    authFailures: registry.counter(
      "vn_auth_failures_total",
      "Falhas de autenticação (password, segundo fator, reconfirmação de plataforma).",
      ["step"],
    ),
    rateLimited: registry.counter("vn_rate_limited_total", "Pedidos recusados por rate limiting, por regra.", ["rule"]),
    rateLimitFallback: registry.counter(
      "vn_rate_limit_memory_fallback_total",
      "Verificações de rate limiting feitas em memória porque o Redis falhou.",
    ),
    reservationsReleased: registry.counter(
      "vn_reservations_released_total",
      "Reservas expiradas libertadas por este processo (o worker reporta as suas à parte).",
    ),
    processResidentMemory: registry.gauge("process_resident_memory_bytes", "Memória residente do processo (bytes)."),
    processStartTime: registry.gauge("process_start_time_seconds", "Hora de arranque do processo (epoch, segundos)."),
    heapUsed: registry.gauge("nodejs_heap_used_bytes", "Heap V8 em uso (bytes)."),
    eventLoopDelayP99: registry.gauge(
      "nodejs_eventloop_delay_p99_seconds",
      "Percentil 99 do atraso do event loop desde a recolha anterior (segundos).",
    ),
  };
}

export type AppMetrics = ReturnType<typeof createAppMetrics>;

const globalForMetrics = globalThis as unknown as { vnMetrics?: AppMetrics; vnLoopDelay?: IntervalHistogram };

export function getMetrics(): AppMetrics {
  if (!globalForMetrics.vnMetrics) globalForMetrics.vnMetrics = createAppMetrics(new Registry());
  return globalForMetrics.vnMetrics;
}

/** Atualiza as métricas do processo (memória, event loop) imediatamente antes da exposição. */
export function collectProcessMetrics(metrics: AppMetrics = getMetrics()): void {
  if (!globalForMetrics.vnLoopDelay) {
    globalForMetrics.vnLoopDelay = monitorEventLoopDelay({ resolution: 20 });
    globalForMetrics.vnLoopDelay.enable();
  }
  const loop = globalForMetrics.vnLoopDelay;
  const memory = process.memoryUsage();
  metrics.processResidentMemory.set({}, memory.rss);
  metrics.heapUsed.set({}, memory.heapUsed);
  metrics.processStartTime.set({}, Math.round(Date.now() / 1000 - process.uptime()));
  metrics.eventLoopDelayP99.set({}, loop.count > 0 ? loop.percentile(99) / 1e9 : 0);
  loop.reset();
}

/** `checkin:user:<id>` → `checkin:user`. As chaves seguem `<âmbito>:<tipo>:<identificador…>`. */
export function rateLimitRuleName(key: string): string {
  const name = key.split(":").slice(0, 2).join(":");
  return /^[a-z0-9_:-]{1,40}$/.test(name) ? name : "other";
}

/** Recusa por limite que não passa por `enforceRateLimit` (ex.: reservas por pagar, contadas na BD). */
export function countRateLimited(key: string): void {
  try {
    getMetrics().rateLimited.inc({ rule: rateLimitRuleName(key) });
  } catch {
    /* métricas são best-effort */
  }
}

/** Atalhos de registo — falhas na métrica nunca afetam o pedido. */
export function countAuthFailure(step: "password" | "mfa" | "platform_step_up"): void {
  try {
    getMetrics().authFailures.inc({ step });
  } catch {
    /* métricas são best-effort */
  }
}

export function recordCheckinValidation(channel: "online" | "shift", result: string, seconds: number): void {
  try {
    getMetrics().checkinDuration.observe({ channel, result }, seconds);
  } catch {
    /* métricas são best-effort */
  }
}
