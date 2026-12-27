/**
 * Pure Color Harmony Engine (zero DOM dependencies).
 *
 * Shared across PR #5 (Anti-Impulse Store Check, Carry-On Packing Generator)
 * and PR #6 (Outfit Advisor).
 *
 * Guarantees:
 *   - Deterministic 0..100 integer scoring (zero NaN/Infinity).
 *   - Bilingual Bulgarian & English color normalization (case-insensitive, trimmed).
 */

export const NEUTRAL_COLORS = Object.freeze([
  "black",
  "white",
  "grey",
  "navy",
  "beige",
  "brown",
  "denim",
]);

export const ACCENT_COLORS = Object.freeze([
  "olive",
  "green",
  "blue",
  "burgundy",
  "red",
  "yellow",
  "orange",
  "purple",
  "pink",
  "other",
]);

const NEUTRAL_SET = new Set(NEUTRAL_COLORS);

const TOP_CATEGORIES = new Set(["tshirt", "shirt_polo", "sweater_hoodie"]);
const BOTTOM_CATEGORIES = new Set(["jeans_pants", "shorts"]);

/**
 * Exact and alias lookup mapping (Bulgarian + English) to canonical color keys.
 */
const COLOR_SYNONYM_MAP = Object.freeze({
  // black
  black: "black",
  charcoal: "black",
  anthracite: "black",
  graphite: "black",
  jet: "black",
  obsidian: "black",
  ebony: "black",
  "черен": "black",
  "черна": "black",
  "черно": "black",
  "черни": "black",
  "антрацит": "black",
  "графит": "black",
  "графитен": "black",

  // white
  white: "white",
  "off white": "white",
  offwhite: "white",
  ivory: "white",
  ecru: "white",
  snow: "white",
  "бял": "white",
  "бяла": "white",
  "бяло": "white",
  "бели": "white",
  "екрю": "white",
  "слонова кост": "white",

  // grey
  grey: "grey",
  gray: "grey",
  "light grey": "grey",
  "light gray": "grey",
  "dark grey": "grey",
  "dark gray": "grey",
  "heather grey": "grey",
  "heather gray": "grey",
  silver: "grey",
  ash: "grey",
  slate: "grey",
  stone: "grey",
  "сив": "grey",
  "сива": "grey",
  "сиво": "grey",
  "сиви": "grey",
  "светлосив": "grey",
  "тъмносив": "grey",
  "сребрист": "grey",
  "пепеляв": "grey",

  // navy
  navy: "navy",
  "navy blue": "navy",
  "dark blue": "navy",
  midnight: "navy",
  "midnight blue": "navy",
  "тъмносин": "navy",
  "тъмносиня": "navy",
  "тъмносиньо": "navy",
  "тъмносини": "navy",
  "тъмно син": "navy",
  "тъмно синя": "navy",
  "тъмно синьо": "navy",
  "маслено син": "navy",

  // beige
  beige: "beige",
  cream: "beige",
  khaki: "beige",
  sand: "beige",
  oatmeal: "beige",
  taupe: "beige",
  champagne: "beige",
  "бежов": "beige",
  "бежова": "beige",
  "бежово": "beige",
  "бежови": "beige",
  "кремав": "beige",
  "кремава": "beige",
  "кремаво": "beige",
  "каки": "beige",
  "пясъчен": "beige",
  "пясъчна": "beige",
  "пясъчно": "beige",

  // brown
  brown: "brown",
  camel: "brown",
  tan: "brown",
  chocolate: "brown",
  coffee: "brown",
  espresso: "brown",
  cognac: "brown",
  chestnut: "brown",
  mocha: "brown",
  mahogany: "brown",
  "кафяв": "brown",
  "кафява": "brown",
  "кафяво": "brown",
  "кафяви": "brown",
  "шоколадов": "brown",
  "коняк": "brown",
  "камилски": "brown",
  "кестеняв": "brown",

  // denim
  denim: "denim",
  indigo: "denim",
  "raw denim": "denim",
  "light denim": "denim",
  "dark denim": "denim",
  chambray: "denim",
  "дънков": "denim",
  "дънкова": "denim",
  "дънково": "denim",
  "дънкови": "denim",
  "деним": "denim",
  "индиго": "denim",

  // olive
  olive: "olive",
  "olive green": "olive",
  "army green": "olive",
  moss: "olive",
  sage: "olive",
  "маслинен": "olive",
  "маслинена": "olive",
  "маслинено": "olive",
  "маслинени": "olive",
  "масленозелен": "olive",
  "маслено зелен": "olive",
  "военнозелен": "olive",

  // green
  green: "green",
  "forest green": "green",
  "dark green": "green",
  "light green": "green",
  emerald: "green",
  mint: "green",
  pine: "green",
  hunter: "green",
  lime: "green",
  "зелен": "green",
  "зелена": "green",
  "зелено": "green",
  "зелени": "green",
  "изумруден": "green",
  "мента": "green",
  "тъмнозелен": "green",
  "светлозелен": "green",

  // blue
  blue: "blue",
  "sky blue": "blue",
  "light blue": "blue",
  "royal blue": "blue",
  "baby blue": "blue",
  cobalt: "blue",
  azure: "blue",
  teal: "blue",
  turquoise: "blue",
  cyan: "blue",
  petrol: "blue",
  "син": "blue",
  "синя": "blue",
  "синьо": "blue",
  "сини": "blue",
  "светлосин": "blue",
  "светло син": "blue",
  "небесносин": "blue",
  "кобалт": "blue",
  "тюркоаз": "blue",
  "тюркоазен": "blue",
  "петрол": "blue",
  "петролен": "blue",

  // burgundy
  burgundy: "burgundy",
  maroon: "burgundy",
  wine: "burgundy",
  oxblood: "burgundy",
  bordeaux: "burgundy",
  claret: "burgundy",
  "бордо": "burgundy",
  "винен": "burgundy",
  "винена": "burgundy",
  "винено": "burgundy",
  "виненочервен": "burgundy",

  // red
  red: "red",
  crimson: "red",
  scarlet: "red",
  ruby: "red",
  coral: "red",
  cherry: "red",
  brick: "red",
  "червен": "red",
  "червена": "red",
  "червено": "red",
  "червени": "red",
  "ален": "red",
  "корал": "red",
  "коралов": "red",

  // yellow
  yellow: "yellow",
  mustard: "yellow",
  ochre: "yellow",
  gold: "yellow",
  golden: "yellow",
  lemon: "yellow",
  amber: "yellow",
  "жълт": "yellow",
  "жълта": "yellow",
  "жълто": "yellow",
  "жълти": "yellow",
  "горчица": "yellow",
  "горчичен": "yellow",
  "охра": "yellow",
  "златист": "yellow",

  // orange
  orange: "orange",
  rust: "orange",
  terracotta: "orange",
  peach: "orange",
  apricot: "orange",
  copper: "orange",
  "оранжев": "orange",
  "оранжева": "orange",
  "оранжево": "orange",
  "оранжеви": "orange",
  "ръждив": "orange",
  "теракота": "orange",
  "прасковен": "orange",

  // purple
  purple: "purple",
  violet: "purple",
  plum: "purple",
  lavender: "purple",
  lilac: "purple",
  mauve: "purple",
  eggplant: "purple",
  "лилав": "purple",
  "лилава": "purple",
  "лилаво": "purple",
  "лилави": "purple",
  "виолетов": "purple",
  "сливов": "purple",
  "лавандулов": "purple",

  // pink
  pink: "pink",
  rose: "pink",
  blush: "pink",
  salmon: "pink",
  magenta: "pink",
  fuchsia: "pink",
  "розов": "pink",
  "розова": "pink",
  "розово": "pink",
  "розови": "pink",
  "цикламен": "pink",
  "магента": "pink",
  "фуксия": "pink",

  // other
  other: "other",
  multicolor: "other",
  "multi color": "other",
  patterned: "other",
  "шарен": "other",
  "многоцветен": "other",
  "друг": "other",
});

/**
 * Fallback keyword rules (ordered most-specific first) when exact synonym lookup misses.
 */
const SUBSTRING_FALLBACKS = Object.freeze([
  ["navy", "navy"],
  ["тъмносин", "navy"],
  ["тъмно син", "navy"],
  ["denim", "denim"],
  ["дънк", "denim"],
  ["olive", "olive"],
  ["маслин", "olive"],
  ["burgundy", "burgundy"],
  ["бордо", "burgundy"],
  ["винен", "burgundy"],
  ["charcoal", "black"],
  ["black", "black"],
  ["черен", "black"],
  ["черн", "black"],
  ["white", "white"],
  ["бял", "white"],
  ["бел", "white"],
  ["grey", "grey"],
  ["gray", "grey"],
  ["сив", "grey"],
  ["beige", "beige"],
  ["cream", "beige"],
  ["khaki", "beige"],
  ["sand", "beige"],
  ["бежов", "beige"],
  ["каки", "beige"],
  ["brown", "brown"],
  ["camel", "brown"],
  ["tan", "brown"],
  ["кафяв", "brown"],
  ["green", "green"],
  ["зелен", "green"],
  ["blue", "blue"],
  ["син", "blue"],
  ["red", "red"],
  ["червен", "red"],
  ["yellow", "yellow"],
  ["жълт", "yellow"],
  ["orange", "orange"],
  ["оранжев", "orange"],
  ["purple", "purple"],
  ["violet", "purple"],
  ["лилав", "purple"],
  ["pink", "pink"],
  ["розов", "pink"],
]);

function pairKey(a, b) {
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

const PENALIZED_NEUTRAL_PAIRS = new Set([
  pairKey("black", "navy"),
  pairKey("black", "brown"),
]);

const COMPATIBLE_ACCENT_PAIRS = new Set([
  pairKey("olive", "burgundy"),
  pairKey("blue", "yellow"),
  pairKey("blue", "burgundy"),
  pairKey("green", "yellow"),
]);

const CLASHING_ACCENT_PAIRS = new Set([
  pairKey("red", "green"),
  pairKey("red", "pink"),
  pairKey("orange", "pink"),
  pairKey("purple", "yellow"),
]);

/**
 * Normalize a raw Bulgarian or English color string into a canonical key.
 * Neutrals: black, white, grey, navy, beige, brown, denim.
 * Accents/earthy: olive, green, blue, burgundy, red, yellow, orange, purple, pink, other.
 */
export function normalizeColor(rawColor) {
  if (typeof rawColor !== "string") {
    return "other";
  }
  const cleaned = rawColor
    .trim()
    .toLowerCase()
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replace(/\s+/g, " ");

  if (!cleaned) {
    return "other";
  }

  if (Object.prototype.hasOwnProperty.call(COLOR_SYNONYM_MAP, cleaned)) {
    return COLOR_SYNONYM_MAP[cleaned];
  }

  for (const [needle, canonical] of SUBSTRING_FALLBACKS) {
    if (cleaned.includes(needle)) {
      return canonical;
    }
  }

  return "other";
}

/**
 * Return "neutral" or "accent" for a canonical (or raw) color.
 */
export function getColorGroup(normalizedColor) {
  const canonical = normalizeColor(normalizedColor);
  return NEUTRAL_SET.has(canonical) ? "neutral" : "accent";
}

/**
 * Deterministic 0..100 color harmony score for two colors.
 *
 * Rules:
 *   - Neutral + Neutral = 92 (72 for black + navy or black + brown)
 *   - Neutral + Accent = 88
 *   - Same accent + same accent = 55
 *   - Compatible accent pairs (olive+burgundy, blue+yellow, blue+burgundy, green+yellow) = 78
 *   - Clashing accent pairs (red+green, red+pink, orange+pink, purple+yellow) = 35
 *   - Other accent + accent pairs = 60
 */
export function scoreColorPair(colorA, colorB) {
  const a = normalizeColor(colorA);
  const b = normalizeColor(colorB);
  const groupA = NEUTRAL_SET.has(a) ? "neutral" : "accent";
  const groupB = NEUTRAL_SET.has(b) ? "neutral" : "accent";

  if (groupA === "neutral" && groupB === "neutral") {
    return PENALIZED_NEUTRAL_PAIRS.has(pairKey(a, b)) ? 72 : 92;
  }

  if (groupA !== groupB) {
    return 88;
  }

  if (a === b) {
    return 55;
  }

  const key = pairKey(a, b);
  if (COMPATIBLE_ACCENT_PAIRS.has(key)) {
    return 78;
  }
  if (CLASHING_ACCENT_PAIRS.has(key)) {
    return 35;
  }
  return 60;
}

function isComplementaryGarment(candidate, other) {
  if (!other || typeof other !== "object") {
    return false;
  }
  if (other.status !== undefined && other.status !== "active") {
    return false;
  }
  if (candidate.id && other.id && candidate.id === other.id) {
    return false;
  }

  const candCat = candidate.category;
  const otherCat = other.category;

  if (TOP_CATEGORIES.has(candCat)) {
    return BOTTOM_CATEGORIES.has(otherCat) || otherCat === "shoes";
  }
  if (BOTTOM_CATEGORIES.has(candCat)) {
    return TOP_CATEGORIES.has(otherCat) || otherCat === "shoes";
  }
  if (candCat === "outerwear" || candCat === "shoes") {
    return TOP_CATEGORIES.has(otherCat) || BOTTOM_CATEGORIES.has(otherCat);
  }

  // activewear / other <-> all active garments in the same style or neutral base
  const sameStyle = Boolean(candidate.style && other.style && candidate.style === other.style);
  const isNeutralBase = getColorGroup(other.color_primary) === "neutral";
  return sameStyle || isNeutralBase;
}

/**
 * Evaluate how well a candidate garment's color harmonizes with complementary active garments.
 *
 * @param {{ id?: string, category: string, color_primary: string, style?: string }} candidate
 * @param {Array<object>} activeGarments
 * @returns {{ score_pct: number | null, compared_count: number, compatible_count: number }}
 */
export function calculateGarmentCompatibility(candidate, activeGarments) {
  if (!candidate || typeof candidate !== "object") {
    return {
      score_pct: null,
      compared_count: 0,
      compatible_count: 0,
    };
  }

  const safeGarments = Array.isArray(activeGarments) ? activeGarments : [];
  let comparedCount = 0;
  let compatibleCount = 0;
  let totalScore = 0;

  for (const garment of safeGarments) {
    if (!isComplementaryGarment(candidate, garment)) {
      continue;
    }
    const pairScore = scoreColorPair(candidate.color_primary, garment.color_primary);
    comparedCount += 1;
    totalScore += pairScore;
    if (pairScore >= 70) {
      compatibleCount += 1;
    }
  }

  if (comparedCount === 0) {
    return {
      score_pct: null,
      compared_count: 0,
      compatible_count: 0,
    };
  }

  return {
    score_pct: Math.round(totalScore / comparedCount),
    compared_count: comparedCount,
    compatible_count: compatibleCount,
  };
}
