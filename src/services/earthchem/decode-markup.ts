/**
 * @fileoverview Display text shared by EarthChem publications, comments and method notes.
 * @module services/earthchem/decode-markup
 */

/** Core HTML named entities found in EarthChem publication records. */
const HTML_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['apos', "'"],
  ['gt', '>'],
  ['lt', '<'],
  ['nbsp', ' '],
  ['quot', '"'],
]);

/** LaTeX accent marks paired with their Unicode combining characters. */
const LATEX_COMBINING = new Map<string, string>([
  ["'", '\u0301'],
  ['`', '\u0300'],
  ['"', '\u0308'],
  ['^', '\u0302'],
  ['~', '\u0303'],
  ['.', '\u0307'],
]);

/** LaTeX Greek-letter commands used inside `$...$` math spans. */
const LATEX_MATH_SYMBOLS = new Map<string, string>([
  ['alpha', 'α'],
  ['beta', 'β'],
  ['gamma', 'γ'],
  ['delta', 'δ'],
  ['epsilon', 'ε'],
  ['mu', 'μ'],
  ['sigma', 'σ'],
  ['omega', 'ω'],
  ['Gamma', 'Γ'],
  ['Delta', 'Δ'],
  ['Sigma', 'Σ'],
  ['Omega', 'Ω'],
]);

const HAS_MARKUP_TRIGGER = /[\\<&${]/;
const ESCAPED_LINEBREAK = /\\N(?=\s|$)/g;
const FORMATTING_TAGS = /<\/?(?:sub|sup|i|b)>/gi;
const HTML_ENTITY = /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,10}));/gi;
const LATEX_MATH_SUP = /\$[ \t]{0,4}sup[ \t]{1,4}([0-9A-Za-z+-]{1,16})[ \t]{0,4}\$/g;
const LATEX_MATH_CMD = /\$\\([A-Za-z]{2,12})\$/g;
const LATEX_RING_A = /\{\\?(aa|AA)\}/g;
const LATEX_ACCENT = /\{\\?(['`"^~.])([A-Za-z])\}/g;
const LATEX_BARE_BRACES = /\{([0-9A-Za-z]{1,16})\}/g;

function decodeHtmlEntity(
  match: string,
  hex: string | undefined,
  dec: string | undefined,
  named: string | undefined,
): string {
  if (named !== undefined) return HTML_ENTITIES.get(named.toLowerCase()) ?? match;
  const codePoint = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
  const valid =
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff) &&
    (codePoint >= 0x20 || codePoint === 0x09 || codePoint === 0x0a);
  return valid ? String.fromCodePoint(codePoint) : match;
}

/**
 * Decodes HTML character references only (named, decimal, and hexadecimal), leaving formatting tags,
 * literal angle brackets, bare ampersands, and LaTeX untouched.
 */
export function decodeEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(HTML_ENTITY, decodeHtmlEntity);
}

/** Decodes HTML character references and trims whitespace, returning `undefined` when absent or blank. */
export function decodeTrimmed(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = decodeEntities(value).trim();
  return text === '' ? undefined : text;
}

/**
 * Decodes database markup without collapsing real newlines, for multi-line fields such as
 * method-note descriptions. Runs `\/` → `/` before stripping formatting tags because PetDB stores
 * `<\/SUB>` and `<\/SUP>`, and strips tags before decoding entities so `&lt;sub&gt;` stays literal.
 */
export function decodeMarkup(value: string): string {
  if (!HAS_MARKUP_TRIGGER.test(value)) return value;
  return decodeEntities(
    value.replaceAll('\\/', '/').replace(ESCAPED_LINEBREAK, ' ').replace(FORMATTING_TAGS, ''),
  )
    .replace(LATEX_MATH_SUP, '$1')
    .replace(LATEX_MATH_CMD, (match, name: string) => LATEX_MATH_SYMBOLS.get(name) ?? match)
    .replaceAll('~{}', ' ')
    .replace(LATEX_RING_A, (_, letters: string) => (letters === 'AA' ? 'Å' : 'å'))
    .replace(LATEX_ACCENT, (_, accent: string, letter: string) =>
      `${letter}${LATEX_COMBINING.get(accent) ?? ''}`.normalize('NFC'),
    )
    .replace(LATEX_BARE_BRACES, '$1');
}
