/**
 * Identificador de rede para limites por IP. Em IPv6, um cliente recebe normalmente um /64 inteiro e
 * pode mudar de endereço à vontade dentro dele, por isso conta o /64. Em IPv4 conta o endereço.
 * Um valor que não seja IPv6 (IPv4 ou o marcador "local") é devolvido tal como está.
 */
export function networkOf(ip: string): string {
  if (!ip.includes(":")) return ip;
  const address = ip.split("%")[0].toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (mapped) return mapped[1];
  const [head, tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(zeros).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
