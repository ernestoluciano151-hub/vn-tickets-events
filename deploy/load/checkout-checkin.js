/**
 * Teste de carga (k6): página do evento, compra completa e check-in.
 *
 * CRIA pedidos, pagamentos simulados e bilhetes. Correr só contra um servidor ainda SEM dados reais
 * e com PAYMENTS_MODE=mock; o script recusa arrancar sem ALLOW_WRITES=sim. Instruções e leitura dos
 * resultados: docs/DEPLOYMENT.md, "Teste de carga".
 *
 * Por omissão fala diretamente com a app e apresenta um IP diferente por comprador. Com BASE_URL a apontar
 * para o Nginx, este substitui esse IP pelo do gerador: todos os compradores ficam atrás do mesmo IP, até ao
 * teto de 5 compras por segundo (ADR-0023).
 */
import http from "k6/http";
import { check, fail, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";
import { uuidv4 } from "./uuid.js";

const BASE = __ENV.BASE_URL || "http://127.0.0.1:3000";
const SLUG = __ENV.EVENT_SLUG;
const EVENT_ID = __ENV.EVENT_ID;
const BATCH_ID = __ENV.BATCH_ID;
const PEAK = Number(__ENV.PURCHASES_PER_SECOND || 2);
const VIEWS = Number(__ENV.VIEWS_PER_SECOND || PEAK * 10);
const DURATION = __ENV.DURATION || "40s";
/** Cada operador pode fazer 240 leituras por minuto; cada compra faz duas (entrada e repetição). */
const OPERATORS = (__ENV.OPERATORS || "").split(",").filter(Boolean);

const purchaseTime = new Trend("vn_purchase_duration", true);
const checkinTime = new Trend("vn_checkin_duration", true);
const purchased = new Rate("vn_purchase_ok");
const checkedIn = new Rate("vn_checkin_ok");
const doubleEntries = new Counter("vn_double_entries");

const arrival = (rate, exec) => ({
  executor: "ramping-arrival-rate",
  exec,
  startRate: 1,
  timeUnit: "1s",
  preAllocatedVUs: Math.max(10, rate * 8),
  maxVUs: Math.max(30, rate * 20),
  stages: [
    { duration: "10s", target: rate },
    { duration: DURATION, target: rate },
  ],
});

export const options = {
  scenarios: { visitas: arrival(VIEWS, "view"), compras: arrival(PEAK, "purchase") },
  thresholds: {
    "http_req_duration{name:evento}": ["p(95)<800"],
    vn_checkin_duration: ["p(95)<300"],
    vn_purchase_duration: ["p(95)<3000"],
    vn_purchase_ok: ["rate>0.99"],
    vn_checkin_ok: ["rate>0.99"],
    vn_double_entries: ["count==0"],
    dropped_iterations: ["count==0"],
  },
};

const unescapeHtml = (s) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? unescapeHtml(m[1]) : undefined;
};

/** Um IP privado por iteração, só para os contadores de limite por IP. */
const fakeIp = () => `10.${(__VU >> 8) % 256}.${__VU % 256}.${(__ITER % 254) + 1}`;

/**
 * Os cookies vão à mão (cada pedido usa um `CookieJar` vazio): são `Secure` e aqui fala-se HTTP com a
 * app, e as sessões dos operadores não se podem misturar.
 */
const headersFor = (ip, cookies) => ({
  "X-Forwarded-For": ip,
  Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; "),
});

function remember(cookies, res) {
  for (const [name, values] of Object.entries(res.cookies)) cookies[name] = values[values.length - 1].value;
}

/** Submete um formulário como um browser sem JavaScript: relê os campos escondidos e envia multipart. */
function submit(path, marker, fields, ip, cookies, name) {
  const page = http.get(BASE + path, { headers: headersFor(ip, cookies), redirects: 0, jar: new http.CookieJar(), tags: { name: `${name}:form` } });
  remember(cookies, page); // inclui a sessão de compra emitida pela página do evento (ADR-0023)
  const form = (String(page.body).match(/<form[\s\S]*?<\/form>/g) || []).find((f) => f.includes(marker));
  if (!form) return null;
  const data = {};
  for (const tag of form.match(/<input[^>]*>/g) || []) {
    if (attr(tag, "type") === "hidden" && attr(tag, "name")) data[attr(tag, "name")] = attr(tag, "value") || "";
  }
  Object.assign(data, fields);
  const boundary = `----k6${uuidv4()}`;
  const body =
    Object.entries(data)
      .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
      .join("") + `--${boundary}--\r\n`;
  const res = http.post(BASE + path, body, {
    headers: Object.assign(headersFor(ip, cookies), { "Content-Type": `multipart/form-data; boundary=${boundary}`, Origin: BASE }),
    redirects: 0,
    jar: new http.CookieJar(),
    tags: { name },
  });
  remember(cookies, res);
  return res;
}

const pathOf = (location) => String(location || "").replace(/^https?:\/\/[^/]+/, "");

export function setup() {
  if (__ENV.ALLOW_WRITES !== "sim") fail("Este teste cria pedidos e bilhetes. Confirme com ALLOW_WRITES=sim.");
  if (!SLUG || !EVENT_ID || !BATCH_ID) fail("Faltam EVENT_SLUG, EVENT_ID e BATCH_ID.");
  if (!OPERATORS.length || !__ENV.OPERATOR_PASSWORD) fail("Faltam OPERATORS (emails) e OPERATOR_PASSWORD.");
  const readsPerMinute = (PEAK * 2 * 60) / OPERATORS.length;
  if (readsPerMinute > 200) fail(`São precisos mais operadores: cada um faria ${readsPerMinute} leituras/min (limite 240).`);
  return OPERATORS.map((email, i) => {
    const cookies = {};
    const res = submit("/entrar", 'name="password"', { email, password: __ENV.OPERATOR_PASSWORD }, `10.250.0.${i + 1}`, cookies, "login");
    if (!res || res.status !== 303) fail(`O operador ${i + 1} não conseguiu iniciar sessão.`);
    return cookies;
  });
}

export function view() {
  const res = http.get(`${BASE}/e/${SLUG}`, { headers: { "X-Forwarded-For": fakeIp() }, tags: { name: "evento" } });
  check(res, { "página do evento 200": (r) => r.status === 200 });
}

function read(cookies, input) {
  return http.post(`${BASE}/api/checkin/validate`, JSON.stringify({ eventId: EVENT_ID, input, scanId: uuidv4() }), {
    headers: Object.assign(headersFor("10.250.0.1", cookies), { "Content-Type": "application/json", Origin: BASE }),
    jar: new http.CookieJar(),
    tags: { name: "checkin" },
  });
}

export function purchase(operators) {
  const ip = fakeIp();
  const cookies = {};
  const started = Date.now();
  let res = submit(
    `/e/${SLUG}`,
    'name="eventSlug"',
    { [`qty:${BATCH_ID}`]: 1, idempotencyKey: uuidv4(), buyerName: "Teste de Carga", buyerEmail: `carga-${uuidv4()}@demo.test` },
    ip,
    cookies,
    "checkout",
  );
  if (res && res.status === 303) {
    res = submit(pathOf(res.headers.Location), 'name="paymentId"', { outcome: "approve" }, ip, cookies, "pagamento");
  }
  let code;
  if (res && res.status === 303) {
    const order = http.get(BASE + pathOf(res.headers.Location), { headers: headersFor(ip, cookies), jar: new http.CookieJar(), tags: { name: "pedido" } });
    const m = /QR Code do bilhete ([A-Z0-9-]+)/.exec(String(order.body));
    code = m && m[1];
  }
  purchased.add(!!code);
  if (!code) return;
  purchaseTime.add(Date.now() - started);

  sleep(1);
  const operator = operators[__ITER % operators.length];
  const first = read(operator, code);
  checkinTime.add(first.timings.duration);
  checkedIn.add(first.status === 200 && first.json("result") === "ACCEPTED");
  // O mesmo bilhete nunca pode entrar duas vezes, mesmo sob carga.
  const second = read(operator, code);
  if (second.status === 200 && second.json("result") === "ACCEPTED") doubleEntries.add(1);
}
