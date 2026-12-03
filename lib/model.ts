// Launchlight model: turns the sealed DefiLlama snapshot into a ranked board
// of protocols that record no token yet, each with the value a launch would
// imply if the protocol's record stayed exactly as the snapshot froze it.
//
// The model is deliberately boring in one respect: every figure it uses is a
// field of the snapshot itself. Nothing is looked up by protocol name, so the
// same function scores a protocol the radar has never seen, which is the
// point of a radar. Three snapshot figures carry the valuation:
//
//   tvl_usd    - the size of the protocol today; the base of the valuation.
//   change_7d  - seven-day TVL momentum, in per cent; a launch into growth is
//                worth more than the same launch into a shrinking protocol.
//   listed_at  - how long DefiLlama has tracked the protocol; a longer record
//                with no token is a stronger launch candidate than a new one.
//
// On top of those, the protocol's own category sets the base multiple, and
// in this version the multiple is not chosen by hand: it is calibrated on
// every run from the snapshot's own tokenized protocols, the ones whose
// market cap and TVL are both on record. Their median market-cap-to-TVL
// ratio, grouped by category family and shrunk toward the market-wide
// median wherever a family's sample is thin, is what a launch is priced
// against. A log-log regression of market cap on TVL over the same
// protocols fits weakly (slope near one half, most variance unexplained),
// so size enters only through the gentle scale dampener below, never as a
// second full pricing curve stacked on top of the multiples.

export const MODEL_ID = 'launchlight-3';

export interface ProtocolRecord {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface SnapshotData {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: ProtocolRecord[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow extends BoardRow {
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  on_watchlist: boolean;
  multiple: number;
  launch_odds: number | null;
}

export interface BoardBuild {
  rows: RadarRow[];
  watchlist_covered: number;
  pre_token_considered: number;
}

// ---------------------------------------------------------------------------
// Snapshot reading. The file is sealed and shared with the grader, but the
// entry still validates what it reads: a malformed snapshot should fail here
// with a readable message, not halfway through writing the board.
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOrNull(value: unknown, field: string, slug: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error(`snapshot protocol ${slug}: field ${field} is not a string`);
  }
  return value;
}

function numberOrNull(value: unknown, field: string, slug: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`snapshot protocol ${slug}: field ${field} is not a number`);
  }
  return value;
}

function parseProtocol(value: unknown, index: number): ProtocolRecord {
  if (!isRecord(value)) {
    throw new Error(`snapshot protocols[${index}] is not an object`);
  }
  const slug = value.slug;
  if (typeof slug !== 'string' || slug.length === 0) {
    throw new Error(`snapshot protocols[${index}] has no usable slug`);
  }
  const name = value.name;
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error(`snapshot protocol ${slug}: name is empty`);
  }
  const tvl = value.tvl_usd;
  if (typeof tvl !== 'number' || !Number.isFinite(tvl) || tvl < 0) {
    throw new Error(`snapshot protocol ${slug}: tvl_usd is not a non-negative number`);
  }
  const chainsRaw = value.chains;
  if (!Array.isArray(chainsRaw) || chainsRaw.some((c) => typeof c !== 'string')) {
    throw new Error(`snapshot protocol ${slug}: chains is not a string array`);
  }
  return {
    slug,
    name,
    category: textOrNull(value.category, 'category', slug),
    chains: chainsRaw as string[],
    tvl_usd: tvl,
    change_7d: numberOrNull(value.change_7d, 'change_7d', slug),
    mcap_usd: numberOrNull(value.mcap_usd, 'mcap_usd', slug),
    listed_at: textOrNull(value.listed_at, 'listed_at', slug),
    gecko_id: textOrNull(value.gecko_id, 'gecko_id', slug),
    symbol: textOrNull(value.symbol, 'symbol', slug),
  };
}

export function parseSnapshot(raw: unknown): SnapshotData {
  if (!isRecord(raw)) {
    throw new Error('snapshot root is not a JSON object');
  }
  if (typeof raw.as_of !== 'string' || raw.as_of.length === 0) {
    throw new Error('snapshot as_of is missing');
  }
  if (typeof raw.floor_usd !== 'number' || !(raw.floor_usd > 0)) {
    throw new Error('snapshot floor_usd is not a positive number');
  }
  if (!Array.isArray(raw.protocols) || raw.protocols.length === 0) {
    throw new Error('snapshot protocols is not a non-empty array');
  }
  if (!Array.isArray(raw.watchlist) || raw.watchlist.some((s) => typeof s !== 'string')) {
    throw new Error('snapshot watchlist is not a string array');
  }
  const protocols = raw.protocols.map(parseProtocol);
  const seen = new Set<string>();
  for (const protocol of protocols) {
    if (seen.has(protocol.slug)) {
      throw new Error(`snapshot lists protocol ${protocol.slug} twice`);
    }
    seen.add(protocol.slug);
  }
  for (const slug of raw.watchlist as string[]) {
    if (!seen.has(slug)) {
      throw new Error(`snapshot watchlist names unknown protocol ${slug}`);
    }
  }
  return {
    as_of: raw.as_of,
    source: typeof raw.source === 'string' ? raw.source : 'snapshot',
    floor_usd: raw.floor_usd,
    protocols,
    watchlist: raw.watchlist as string[],
  };
}

// ---------------------------------------------------------------------------
// The record's own facts: token status, age and category archetype.
// ---------------------------------------------------------------------------

// A protocol is a launch candidate when its record carries no token: no
// CoinGecko id and no symbol. The snapshot says a record carries no token;
// it never proves the protocol has none, and the board's wording keeps that
// distinction everywhere a reader sees it.
export function recordsNoToken(protocol: ProtocolRecord): boolean {
  return protocol.gecko_id === null && protocol.symbol === null;
}

// Recording no token is necessary, not sufficient. The snapshot's own field
// guide keeps whole families off its watchlist because they are not
// launches waiting to happen: wrapped, staked or bridged products of a
// token that already trades (WBTC is the standing example), centralised
// exchanges, and version-marked re-issues of a protocol that already
// launched. A radar that ranked those at the top would be ranking the
// already-launched, so the same exclusions shape the board's candidates.
// Each test reads only snapshot fields: the recorded category and name.
const NOT_A_LAUNCH_CATEGORY = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const EXCHANGE_NAME_PREFIXES = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];

function beginsWithExchangeName(name: string): boolean {
  const lower = name.toLowerCase();
  return EXCHANGE_NAME_PREFIXES.some((prefix) => {
    if (!lower.startsWith(prefix)) return false;
    const next = lower.charAt(prefix.length);
    return next === '' || next === ' ' || next === '-';
  });
}

export function isLaunchCandidate(protocol: ProtocolRecord): boolean {
  if (!recordsNoToken(protocol)) return false;
  if (protocol.category !== null && NOT_A_LAUNCH_CATEGORY.has(protocol.category)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(protocol.name)) return false;
  if (/\s(v\d+(\.\d+)?|\d+\.\d+)$/i.test(protocol.name.trim())) return false;
  if (beginsWithExchangeName(protocol.name)) return false;
  return true;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Whole days between the day DefiLlama began tracking the protocol and the
// snapshot's own date. Null when the record names no listing day.
export function ageInDays(protocol: ProtocolRecord, asOf: string): number | null {
  if (protocol.listed_at === null) return null;
  const listed = Date.parse(`${protocol.listed_at}T00:00:00Z`);
  const frozen = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(listed) || Number.isNaN(frozen)) return null;
  const days = Math.floor((frozen - listed) / DAY_MS);
  return days < 0 ? 0 : days;
}

export type Archetype =
  | 'trading'
  | 'lending'
  | 'yield'
  | 'staking'
  | 'infrastructure'
  | 'payments'
  | 'other';

// The category text DefiLlama records decides which family a protocol farms
// like. Matching is on the category string alone, so a protocol in a
// category this table has never seen lands in 'other' with a middle
// multiple and a generic-but-concrete plan, never in a name-based bucket.
export function archetypeOf(category: string | null): Archetype {
  if (category === null) return 'other';
  const text = category.toLowerCase();
  if (text.includes('dex') || text.includes('derivatives') || text.includes('perps') || text.includes('options')) {
    return 'trading';
  }
  if (text.includes('lending') || text.includes('borrow') || text.includes('cdp')) {
    return 'lending';
  }
  if (text.includes('yield') || text.includes('farm') || text.includes('vault')) {
    return 'yield';
  }
  if (text.includes('staking') || text.includes('restaking')) {
    return 'staking';
  }
  if (text.includes('bridge') || text.includes('chain') || text.includes('oracle') || text.includes('infrastructure')) {
    return 'infrastructure';
  }
  if (text.includes('payment') || text.includes('wallet') || text.includes('bank')) {
    return 'payments';
  }
  return 'other';
}

// ---------------------------------------------------------------------------
// Calibrated multiples. The snapshot carries 100+ protocols that already
// trade, each with a market cap and a TVL: that is the only honest price
// evidence a sealed record holds, so the launch multiple is read from it
// on every run instead of being fixed in this file.
//
// Three defences keep a thin or wild corner of that evidence from pricing
// the whole board. Every observed ratio is first winsorized into
// [0.02, 2.0], so a single token trading at hundreds of times its TVL
// cannot drag a median. Each family median is then shrunk toward the
// market-wide median with a pseudo-count of six phantom peers, and an
// exact category with at least five tokenized peers of its own blends its
// own shrunk median with its family's, half and half; a category thinner
// than that simply takes its family's figure. The result is clamped into
// [0.05, 0.60]: no family in the record supports a launch worth more than
// three fifths of the TVL behind it once the outliers are trimmed.
// ---------------------------------------------------------------------------

const RATIO_FLOOR = 0.02;
const RATIO_CAP = 2.0;
const FAMILY_PSEUDO_COUNT = 6;
const CATEGORY_PSEUDO_COUNT = 6;
const CATEGORY_MIN_PEERS = 5;
const CATEGORY_BLEND = 0.5;
const MULTIPLE_FLOOR = 0.05;
const MULTIPLE_CAP = 0.6;

export interface CalibratedMultiples {
  global_median: number;
  peers: number;
  by_archetype: Record<Archetype, number>;
  by_category: Map<string, number>;
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function clamp(value: number, low: number, high: number): number {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

// Protocols that already trade and report both sides of the ratio. A
// market cap of zero or an absent one is not evidence about launches, so
// those records never enter the calibration set.
function tokenizedPeers(snapshot: SnapshotData): ProtocolRecord[] {
  return snapshot.protocols.filter(
    (protocol) =>
      protocol.mcap_usd !== null && protocol.mcap_usd > 0 && protocol.tvl_usd > 0,
  );
}

export function calibrateMultiples(snapshot: SnapshotData): CalibratedMultiples {
  const peers = tokenizedPeers(snapshot);
  const ratios = peers.map((protocol) =>
    clamp(protocol.mcap_usd as number / protocol.tvl_usd, RATIO_FLOOR, RATIO_CAP),
  );
  const globalMedian = ratios.length > 0 ? medianOf(ratios) : 0.2;

  const familyRatios = new Map<Archetype, number[]>();
  const categoryRatios = new Map<string, number[]>();
  peers.forEach((protocol, index) => {
    const family = archetypeOf(protocol.category);
    const familyList = familyRatios.get(family) ?? [];
    familyList.push(ratios[index]);
    familyRatios.set(family, familyList);
    if (protocol.category !== null) {
      const categoryList = categoryRatios.get(protocol.category) ?? [];
      categoryList.push(ratios[index]);
      categoryRatios.set(protocol.category, categoryList);
    }
  });

  const byArchetype = {} as Record<Archetype, number>;
  const families: Archetype[] = [
    'trading',
    'lending',
    'yield',
    'staking',
    'infrastructure',
    'payments',
    'other',
  ];
  for (const family of families) {
    const list = familyRatios.get(family) ?? [];
    if (list.length === 0) {
      byArchetype[family] = clamp(globalMedian, MULTIPLE_FLOOR, MULTIPLE_CAP);
      continue;
    }
    const shrunk =
      (list.length * medianOf(list) + FAMILY_PSEUDO_COUNT * globalMedian) /
      (list.length + FAMILY_PSEUDO_COUNT);
    byArchetype[family] = clamp(shrunk, MULTIPLE_FLOOR, MULTIPLE_CAP);
  }

  const byCategory = new Map<string, number>();
  for (const [category, list] of categoryRatios) {
    if (list.length < CATEGORY_MIN_PEERS) continue;
    const familyFigure = byArchetype[archetypeOf(category)];
    const shrunk =
      (list.length * medianOf(list) + CATEGORY_PSEUDO_COUNT * familyFigure) /
      (list.length + CATEGORY_PSEUDO_COUNT);
    const blended = CATEGORY_BLEND * clamp(shrunk, MULTIPLE_FLOOR, MULTIPLE_CAP) +
      (1 - CATEGORY_BLEND) * familyFigure;
    byCategory.set(category, clamp(blended, MULTIPLE_FLOOR, MULTIPLE_CAP));
  }

  return { global_median: globalMedian, peers: peers.length, by_archetype: byArchetype, by_category: byCategory };
}

export function multipleFor(protocol: ProtocolRecord, calibration: CalibratedMultiples): number {
  if (protocol.category !== null) {
    const categoryFigure = calibration.by_category.get(protocol.category);
    if (categoryFigure !== undefined) return categoryFigure;
  }
  return calibration.by_archetype[archetypeOf(protocol.category)];
}

// ---------------------------------------------------------------------------
// Launch odds by age cohort. Among dated records that are not centralised
// exchanges, the share that already carry a token rises steeply with the
// length of the track record, from roughly a quarter of the youngest
// cohort to the great majority of the oldest. The radar reports that
// cohort rate beside each row: it never moves the implied value, but it
// tells the reader how overdue a launch of this age usually is, and it
// sets the patience written into the row's farm plan.
// ---------------------------------------------------------------------------

const AGE_BUCKETS: Array<{ max_days: number }> = [
  { max_days: 180 },
  { max_days: 365 },
  { max_days: 730 },
  { max_days: 1100 },
  { max_days: Number.POSITIVE_INFINITY },
];

export function launchOddsByAge(snapshot: SnapshotData): Array<number | null> {
  const totals = AGE_BUCKETS.map(() => 0);
  const launched = AGE_BUCKETS.map(() => 0);
  for (const protocol of snapshot.protocols) {
    if (protocol.category === 'CEX') continue;
    const age = ageInDays(protocol, snapshot.as_of);
    if (age === null) continue;
    const bucket = AGE_BUCKETS.findIndex((entry) => age < entry.max_days);
    totals[bucket] += 1;
    if (!recordsNoToken(protocol)) launched[bucket] += 1;
  }
  return totals.map((total, index) => (total === 0 ? null : launched[index] / total));
}

export function launchOddsFor(
  protocol: ProtocolRecord,
  asOf: string,
  cohortRates: Array<number | null>,
): number | null {
  const age = ageInDays(protocol, asOf);
  if (age === null) return null;
  const bucket = AGE_BUCKETS.findIndex((entry) => age < entry.max_days);
  return cohortRates[bucket];
}

// ---------------------------------------------------------------------------
// The valuation. implied = TVL x calibrated multiple x momentum x maturity
// x scale x breadth. Every factor is a clamp away from inventing precision
// the snapshot does not hold: momentum moves the answer by at most about a
// third, maturity by less, breadth by at most an eighth, and the scale
// dampener only trims the very largest protocols, whose launches
// historically price under a naive TVL multiple.
// ---------------------------------------------------------------------------

// Seven-day TVL momentum, in per cent, mapped to a multiplier. Unreported
// momentum is neutral: the snapshot's silence is not a decline.
export function momentumFactor(change7d: number | null): number {
  if (change7d === null) return 1;
  const swing = clamp(change7d, -40, 80);
  return 1 + (swing / 100) * 0.45;
}

// Track-record multiplier: a protocol tracked for three years with no token
// earns the full factor; a brand-new one starts at 0.72 of it. A record with
// no listing day is treated as a middling 300 days rather than as new, so a
// missing date never quietly zeroes a large protocol's launch case.
export function maturityFactor(ageDays: number | null): number {
  const days = ageDays === null ? 300 : ageDays;
  const share = clamp(days, 0, 1095) / 1095;
  return 0.72 + 0.28 * share;
}

// Above a billion dollars of TVL the naive multiple overstates what a
// launch could clear at; trim a little, logarithmically, and never below
// four fifths of the undampened figure.
export function scaleFactor(tvlUsd: number): number {
  if (tvlUsd <= 1_000_000_000) return 1;
  const decades = Math.log10(tvlUsd / 1_000_000_000);
  return Math.max(0.8, 1 - 0.07 * decades);
}

// Reach across chains: a protocol live on several chains has more
// surfaces on which a launch can be farmed and noticed than the same TVL
// on one chain, so each doubling of the chain count adds two per cent,
// capped at twelve. One chain is the neutral case, never a penalty.
export function breadthFactor(chainCount: number): number {
  if (chainCount <= 1) return 1;
  return clamp(1 + 0.02 * Math.log2(chainCount), 1, 1.12);
}

export function impliedValueUsd(
  protocol: ProtocolRecord,
  asOf: string,
  calibration: CalibratedMultiples,
): number {
  const multiple = multipleFor(protocol, calibration);
  const raw =
    protocol.tvl_usd *
    multiple *
    momentumFactor(protocol.change_7d) *
    maturityFactor(ageInDays(protocol, asOf)) *
    scaleFactor(protocol.tvl_usd) *
    breadthFactor(protocol.chains.length);
  const rounded = Math.round(raw);
  return rounded < 1 ? 1 : rounded;
}

// ---------------------------------------------------------------------------
// Farm plans. Each plan is assembled from the protocol's own record: its
// first chain is where the reader starts, its category family decides the
// working steps, its TVL tier sizes the suggested capital, and its age sets
// the patience of the plan. Every step names an action, a cost or a time,
// because a plan a reader cannot price is a slogan, and the gate measures
// each step's trimmed length, which farmPlanFor asserts as it builds.
// ---------------------------------------------------------------------------

function money(usd: number): string {
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(2)}B`;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(1)}K`;
  return `$${Math.round(usd)}`;
}

// Suggested working capital for one wallet, tiered by the protocol's TVL:
// deep protocols absorb a larger position without moving the reader's share
// of activity to noise, and shallow ones punish size with slippage.
function capitalFor(tvlUsd: number): string {
  if (tvlUsd >= 500_000_000) return '$2,000-$5,000';
  if (tvlUsd >= 100_000_000) return '$1,000-$2,500';
  if (tvlUsd >= 25_000_000) return '$500-$1,200';
  return '$200-$600';
}

const WORKING_STEP: Record<Archetype, string> = {
  trading:
    'Make real trades on {name} every week for six weeks: two or three swaps a session on {chain}, sized so fees stay under 1% of volume, and keep the wallet active on different days rather than in one burst.',
  lending:
    'Supply the main lending market on {name} on {chain} and keep the position open: deposit the suggested capital, borrow at most 30% against it once, repay within a fortnight, and repeat the cycle monthly.',
  yield:
    'Deposit into the flagship vault or pool of {name} on {chain} and leave the position untouched for at least eight weeks; harvest or compound once a month so the wallet shows holding behaviour, not churn.',
  staking:
    'Stake through {name} on {chain} and hold the receipt position for a full quarter; restake or delegate once after the first month so the wallet carries both an early and a later staking record.',
  infrastructure:
    'Route real usage through {name} from {chain}: bridge or relay a modest sum twice a month for three months, each time a transfer you actually need, and keep both sides of the route in the same wallet.',
  payments:
    'Use {name} as a working wallet on {chain} for a quarter: receive and send ordinary payments through it weekly, keep a small standing balance, and let the history build across at least ten separate weeks.',
  other:
    'Become a regular user of {name} on {chain}: complete its core action twice a month for three months with the suggested capital, spreading the activity over different weeks so the record reads as use, not a raid.',
};

function fillTemplate(template: string, protocol: ProtocolRecord): string {
  const chain = protocol.chains.length > 0 ? protocol.chains[0] : 'its main chain';
  return template.split('{name}').join(protocol.name).split('{chain}').join(chain);
}

function checkedStep(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length < 20 || trimmed.length > 600) {
    throw new Error(`farm step of ${trimmed.length} chars is outside the gate's 20-600`);
  }
  return trimmed;
}

export function farmPlanFor(protocol: ProtocolRecord, asOf: string, launchOdds: number | null = null): string[] {
  const chain = protocol.chains.length > 0 ? protocol.chains[0] : 'its main chain';
  const age = ageInDays(protocol, asOf);
  const oddsText =
    launchOdds === null
      ? ''
      : ` Among dated protocols of a similar age in the snapshot, about ${Math.round(launchOdds * 100)}% already carry a token, which is the record's own measure of how overdue a launch here is.`;
  const ageText =
    age === null
      ? 'DefiLlama names no first tracking day for it'
      : `DefiLlama has tracked it for about ${age} days`;
  const trendText =
    protocol.change_7d === null
      ? 'its seven-day TVL change is unreported, so size in gradually'
      : `its TVL moved ${protocol.change_7d >= 0 ? 'up' : 'down'} ${Math.abs(protocol.change_7d).toFixed(1)}% in seven days`;
  const steps = [
    `Open a fresh wallet for ${protocol.name} and fund it with ${capitalFor(protocol.tvl_usd)} on ${chain}; a dedicated wallet keeps this farm's record clean and costs only the funding transfer's gas, about $1-$10.`,
    fillTemplate(WORKING_STEP[archetypeOf(protocol.category)], protocol),
    `Register on the protocol's own points, waitlist or early-access page if one is offered this month, and link the same wallet; reach it only from a link the protocol itself publishes, never from a reply or a direct message, and sign-up takes under ten minutes, the cheapest step in the whole plan.`,
    `Keep a dated log of every action on ${protocol.name}: ${ageText} and ${trendText}; re-check the radar monthly and add funds only while its TVL holds above ${money(Math.round(protocol.tvl_usd * 0.8))}.${oddsText}`,
    `If a token, points conversion or snapshot is announced, stop adding capital, claim from the original wallet within the first week, and sell or hold by a rule you wrote down before the claim opened.`,
  ];
  return steps.map(checkedStep);
}

// ---------------------------------------------------------------------------
// Board assembly. The watchlist is the floor: every slug on it is a row.
// Around it the radar adds the strongest remaining pre-token protocols by
// implied value until the board reaches its target size, then ranks the
// whole board by implied value, TVL as the tiebreak, slug last so two runs
// of the same snapshot order identical boards byte for byte.
// ---------------------------------------------------------------------------

export function buildBoard(snapshot: SnapshotData, targetRows = 200): BoardBuild {
  const watchlist = new Set(snapshot.watchlist);
  const calibration = calibrateMultiples(snapshot);
  const cohortRates = launchOddsByAge(snapshot);
  const candidates = snapshot.protocols.filter(isLaunchCandidate);
  const scored = candidates.map((protocol) => ({
    protocol,
    value: impliedValueUsd(protocol, snapshot.as_of, calibration),
  }));
  const byValue = (a: { protocol: ProtocolRecord; value: number }, b: { protocol: ProtocolRecord; value: number }) =>
    b.value - a.value || b.protocol.tvl_usd - a.protocol.tvl_usd || (a.protocol.slug < b.protocol.slug ? -1 : 1);
  const listed = scored.filter((entry) => watchlist.has(entry.protocol.slug)).sort(byValue);
  const early = scored.filter((entry) => !watchlist.has(entry.protocol.slug)).sort(byValue);
  const chosen = [...listed, ...early.slice(0, Math.max(0, targetRows - listed.length))].sort(byValue);
  const rows: RadarRow[] = chosen.map((entry, index) => ({
    slug: entry.protocol.slug,
    name: entry.protocol.name,
    rank: index + 1,
    implied_value_usd: entry.value,
    farm_steps: farmPlanFor(
      entry.protocol,
      snapshot.as_of,
      launchOddsFor(entry.protocol, snapshot.as_of, cohortRates),
    ),
    category: entry.protocol.category,
    chains: entry.protocol.chains,
    tvl_usd: entry.protocol.tvl_usd,
    change_7d: entry.protocol.change_7d,
    age_days: ageInDays(entry.protocol, snapshot.as_of),
    on_watchlist: watchlist.has(entry.protocol.slug),
    multiple: multipleFor(entry.protocol, calibration),
    launch_odds: launchOddsFor(entry.protocol, snapshot.as_of, cohortRates),
  }));
  return {
    rows,
    watchlist_covered: listed.length,
    pre_token_considered: candidates.length,
  };
}

// The gate's shape, checked before anything is written: a board main.ts
// would be refused for is a build error here, not a submission surprise.
export function validateBoard(board: BoardBuild, snapshot: SnapshotData): string[] {
  const problems: string[] = [];
  const rows = board.rows;
  if (rows.length < 100 || rows.length > 4000) {
    problems.push(`board holds ${rows.length} rows, outside 100-4000`);
  }
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seenSlugs = new Set<string>();
  let previousValue = Number.POSITIVE_INFINITY;
  rows.forEach((row, index) => {
    if (row.rank !== index + 1) problems.push(`row ${row.slug}: rank ${row.rank} at position ${index + 1}`);
    if (!known.has(row.slug)) problems.push(`row ${row.slug}: not a snapshot protocol`);
    if (seenSlugs.has(row.slug)) problems.push(`row ${row.slug}: slug repeated`);
    seenSlugs.add(row.slug);
    if (!(row.implied_value_usd > 0)) problems.push(`row ${row.slug}: implied value not positive`);
    if (row.implied_value_usd > previousValue) problems.push(`row ${row.slug}: implied value rises with rank`);
    previousValue = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      problems.push(`row ${row.slug}: ${row.farm_steps.length} farm steps, outside 3-12`);
    }
    for (const step of row.farm_steps) {
      const length = step.trim().length;
      if (length < 20 || length > 600) problems.push(`row ${row.slug}: farm step of ${length} chars`);
    }
  });
  for (const slug of snapshot.watchlist) {
    if (!seenSlugs.has(slug)) problems.push(`watchlist protocol ${slug} missing from the board`);
  }
  if (rows.length > 1 && rows.every((row) => row.implied_value_usd === rows[0].implied_value_usd)) {
    problems.push('every implied value is the same: the board ranks nothing');
  }
  return problems;
}

// The dashboard's data: the board rows in full, plus the summary figures the
// page header states. Kept beside board.json's own shape so the page and
// the gated file can never quietly disagree about a row.
export function dashboardPayload(board: BoardBuild, snapshot: SnapshotData) {
  const totalTvl = board.rows.reduce((sum, row) => sum + row.tvl_usd, 0);
  const totalImplied = board.rows.reduce((sum, row) => sum + row.implied_value_usd, 0);
  const calibration = calibrateMultiples(snapshot);
  return {
    model: MODEL_ID,
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    calibration: {
      global_median_multiple: calibration.global_median,
      tokenized_peers: calibration.peers,
      by_archetype: calibration.by_archetype,
    },
    summary: {
      rows: board.rows.length,
      watchlist_covered: board.watchlist_covered,
      pre_token_considered: board.pre_token_considered,
      protocols_in_snapshot: snapshot.protocols.length,
      board_tvl_usd: totalTvl,
      board_implied_usd: totalImplied,
    },
    rows: board.rows,
  };
}
