import dns from 'node:dns/promises';
import net from 'node:net';

const ALLOWED_SEFAZ_HOST_PATTERNS: RegExp[] = [
  /\.fazenda\.[a-z]{2}\.gov\.br$/i,
  /\.sefaz\.[a-z]{2}\.gov\.br$/i,
  /\.sefa\.[a-z]{2}\.gov\.br$/i,
  /\.sefin\.[a-z]{2}\.gov\.br$/i,
  /\.sef\.[a-z]{2}\.gov\.br$/i,
  /\.receita\.[a-z]{2}\.gov\.br$/i,
  /\.economia\.[a-z]{2}\.gov\.br$/i,
  /^www\.nfce\.fazenda\.sp\.gov\.br$/i,
  /^nfce\.fazenda\.sp\.gov\.br$/i,
  /^www\.fazenda\.pr\.gov\.br$/i,
  /^nfce\.sefaz\.rs\.gov\.br$/i,
  /^www\.sefaz\.rs\.gov\.br$/i,
  /^nfce\.fazenda\.rj\.gov\.br$/i,
  /^portalsped\.fazenda\.mg\.gov\.br$/i,
  /^nfce\.fazenda\.mg\.gov\.br$/i,
  /^sat\.sef\.sc\.gov\.br$/i,
  /^sistemas\.sefaz\.[a-z]{2}\.gov\.br$/i,
  /^app\.sefaz\.[a-z]{2}\.gov\.br$/i,
  /^consultadfe\.fazenda\.rj\.gov\.br$/i,
  /^nfe\.sefaz\.[a-z]{2}\.gov\.br$/i,
  /^[a-z0-9.-]+\.gov\.br$/i,
];

function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast/reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // Unique local
    if (lower.startsWith('fe80')) return true; // Link-local
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

export async function validateSefazUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL informada é inválida.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Somente URLs HTTPS oficiais da SEFAZ são permitidas.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs com credenciais embutidas não são permitidas.');
  }

  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host) !== 0 || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Endereços locais ou IPs literais não são permitidos.');
  }

  const isAllowedSefaz =
    ALLOWED_SEFAZ_HOST_PATTERNS.some((re) => re.test(host)) &&
    (host.includes('fazenda') ||
      host.includes('sefaz') ||
      host.includes('sefa.') ||
      host.includes('sefin') ||
      host.includes('sef.') ||
      host.includes('receita') ||
      host.includes('economia') ||
      host.includes('nfce') ||
      host.includes('sat'));

  if (!isAllowedSefaz) {
    throw new Error(
      `Domínio "${host}" não pertence à lista oficial de portais fazendários/SEFAZ (.gov.br).`
    );
  }

  const addresses = await dns.lookup(host, { all: true });
  if (!addresses || addresses.length === 0) {
    throw new Error(`Não foi possível resolver o endereço DNS de ${host}.`);
  }
  for (const addr of addresses) {
    if (isPrivateOrReservedIp(addr.address)) {
      throw new Error('Destino resolveu para faixa de IP privada ou reservada.');
    }
  }

  return parsed;
}
