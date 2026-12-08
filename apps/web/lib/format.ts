/** Client-safe formatting helpers (tUSD8 has 6 decimals). */

export const toBig = (v: bigint | string | number | undefined | null): bigint => {
  if (v === undefined || v === null || v === '') return 0n;
  return typeof v === 'bigint' ? v : BigInt(v);
};

/** Base units to a fixed number of decimals: 160000 → "0.16". */
export function tusd(raw: bigint | string | number | undefined | null, digits = 2): string {
  const v = toBig(raw);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').slice(0, digits);
  return `${neg ? '-' : ''}${whole}${digits > 0 ? `.${frac}` : ''}`;
}

/** At least `min` decimals, more only when they carry value: 22000 → "0.022", 300000 → "0.30". */
export function price(raw: bigint | string | number | undefined | null, min = 2): string {
  const full = tusd(raw, 6);
  const [w, f] = full.split('.');
  let frac = f.replace(/0+$/, '');
  if (frac.length < min) frac = frac.padEnd(min, '0');
  return `${w}.${frac}`;
}

export const shortHex = (h: string | undefined, head = 6, tail = 4) =>
  !h ? '' : h.length <= head + tail + 1 ? h : `${h.slice(0, head)}…${h.slice(-tail)}`;

/** bytes32 ASCII label back to text (SKUs, order refs). */
export function hexLabel(value: string): string {
  const bytes = value.replace(/^0x/, '').match(/../g) ?? [];
  return bytes
    .map((b) => parseInt(b, 16))
    .filter((c) => c !== 0)
    .map((c) => String.fromCharCode(c))
    .join('');
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Period in seconds to words used after an amount: "a day", "a week". */
export function periodWords(seconds: number): string {
  if (seconds === 86_400) return 'a day';
  if (seconds === 604_800) return 'a week';
  if (seconds === 3_600) return 'an hour';
  if (seconds % 86_400 === 0) return `every ${seconds / 86_400} days`;
  if (seconds % 3_600 === 0) return `every ${seconds / 3_600} hours`;
  return `every ${seconds} seconds`;
}

export function periodNoun(seconds: number): string {
  if (seconds === 86_400) return 'today';
  if (seconds === 604_800) return 'this week';
  return 'this period';
}

/** JSON replacer for bigints. */
export const bigintReplacer = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
/** Small counts as words at the start of a sentence: 12 → "Twelve". */
export const numberWord = (n: number, capital = false) => {
  const w = WORDS[n] ?? String(n);
  return capital ? w.charAt(0).toUpperCase() + w.slice(1) : w;
};
