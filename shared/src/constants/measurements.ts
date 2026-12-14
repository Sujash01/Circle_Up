/**
 * Centralized CircleUp Measurement System
 * Shared across the Admin CRM, backend validation, and customer-facing storefront.
 */

export interface MeasurementFieldMeta {
  key: string;
  label: string;
  shortLabel?: string;
  defaultUnit: 'in' | 'cm' | 'm';
  aliases: readonly string[];
  guideTip: string;
}

export interface MeasurementGroupDefinition {
  id: string;
  label: string;
  keys: readonly string[];
}

export interface CategoryMeasurementConfig {
  id: string;
  title: string;
  targetGarments: string;
  unitLabel: string;
  dimensions: readonly string[];
  groups?: readonly MeasurementGroupDefinition[];
  howToMeasureTitle: string;
  howToMeasureSteps: readonly { label: string; instruction: string }[];
  hasReferenceChart: boolean;
}

export const MEASUREMENT_FIELDS: Record<string, MeasurementFieldMeta> = {
  Bust: { key: 'Bust', label: 'Bust', defaultUnit: 'in', aliases: ['bust'], guideTip: 'Measured across the fullest part of the chest (doubled when flat).' },
  Chest: { key: 'Chest', label: 'Chest', defaultUnit: 'in', aliases: ['chest'], guideTip: 'Measured across the chest 1 inch below the armhole.' },
  Underbust: { key: 'Underbust', label: 'Underbust', defaultUnit: 'in', aliases: ['underbust', 'under bust', 'under_bust'], guideTip: 'Measured horizontally right below the bust line.' },
  Waist: { key: 'Waist', label: 'Waist', defaultUnit: 'in', aliases: ['waist'], guideTip: 'Measured at the narrowest natural waistline or top waistband edge.' },
  Hip: { key: 'Hip', label: 'Hip', defaultUnit: 'in', aliases: ['hip', 'hips'], guideTip: 'Measured across the fullest point below the waist.' },
  Shoulder: { key: 'Shoulder', label: 'Shoulder', defaultUnit: 'in', aliases: ['shoulder', 'shoulders'], guideTip: 'Measured straight across from shoulder seam to shoulder seam.' },
  Armhole: { key: 'Armhole', label: 'Armhole', defaultUnit: 'in', aliases: ['armhole', 'arm hole', 'arm_hole'], guideTip: 'Measured along the curve from the shoulder seam to the underarm.' },
  'Sleeve Length': { key: 'Sleeve Length', label: 'Sleeve Length', shortLabel: 'Sleeve', defaultUnit: 'in', aliases: ['sleeve', 'sleeve length', 'sleevelength', 'sleeve_length'], guideTip: 'Measured from the shoulder seam down to the sleeve cuff.' },
  Length: { key: 'Length', label: 'Length', defaultUnit: 'in', aliases: ['length'], guideTip: 'Measured vertically from the highest shoulder or waistband point to hem.' },
  Width: { key: 'Width', label: 'Width', defaultUnit: 'in', aliases: ['width'], guideTip: 'Measured straight across the widest section of the piece.' },
  Rise: { key: 'Rise', label: 'Rise', defaultUnit: 'in', aliases: ['rise', 'front rise', 'front_rise'], guideTip: 'Measured from the top of the waistband to the crotch seam.' },
  Inseam: { key: 'Inseam', label: 'Inseam', defaultUnit: 'in', aliases: ['inseam', 'inside leg', 'in_seam'], guideTip: 'Measured from the crotch seam down to the inner hem.' },
  Outseam: { key: 'Outseam', label: 'Outseam', defaultUnit: 'in', aliases: ['outseam', 'out seam', 'out_seam', 'outer leg'], guideTip: 'Measured along the outer side from waistband top to hem.' },
  'Leg Opening': { key: 'Leg Opening', label: 'Leg Opening', defaultUnit: 'in', aliases: ['leg opening', 'legopening', 'leg_opening', 'hem opening'], guideTip: 'Measured flat across the bottom cuff or leg hem opening (doubled).' },

  // Co-ord Top group
  'Top Bust': { key: 'Top Bust', label: 'Bust', defaultUnit: 'in', aliases: ['topbust', 'top bust', 'top_bust', 'kurti bust', 'kurtibust'], guideTip: 'Measured around the fullest part of the top.' },
  'Top Waist': { key: 'Top Waist', label: 'Waist', defaultUnit: 'in', aliases: ['topwaist', 'top waist', 'top_waist', 'kurti waist', 'kurtiwaist'], guideTip: 'Measured across the waistline of the top.' },
  'Top Shoulder': { key: 'Top Shoulder', label: 'Shoulder', defaultUnit: 'in', aliases: ['topshoulder', 'top shoulder', 'top_shoulder', 'kurti shoulder'], guideTip: 'Measured from shoulder seam to shoulder seam on the top.' },
  'Top Armhole': { key: 'Top Armhole', label: 'Armhole', defaultUnit: 'in', aliases: ['toparmhole', 'top armhole', 'top_armhole'], guideTip: 'Measured around the top armhole curve.' },
  'Top Sleeve Length': { key: 'Top Sleeve Length', label: 'Sleeve Length', defaultUnit: 'in', aliases: ['topsleevelength', 'top sleeve length', 'top sleeve', 'top_sleeve_length', 'kurti sleeve'], guideTip: 'Measured from top shoulder seam to cuff.' },
  'Top Length': { key: 'Top Length', label: 'Length', defaultUnit: 'in', aliases: ['toplength', 'top length', 'top_length', 'kurti length'], guideTip: 'Measured from shoulder top to top hem.' },

  // Co-ord Bottomwear group
  'Bottom Waist': { key: 'Bottom Waist', label: 'Waist', defaultUnit: 'in', aliases: ['bottomwaist', 'bottom waist', 'bottom_waist', 'pants waist', 'pantswaist'], guideTip: 'Measured along the bottomwear waistband.' },
  'Bottom Hip': { key: 'Bottom Hip', label: 'Hip', defaultUnit: 'in', aliases: ['bottomhip', 'bottom hip', 'bottom_hip', 'pants hip', 'pantship'], guideTip: 'Measured across the fullest seat/hip area of the bottom.' },
  'Bottom Rise': { key: 'Bottom Rise', label: 'Rise', defaultUnit: 'in', aliases: ['bottomrise', 'bottom rise', 'bottom_rise', 'pants rise'], guideTip: 'Measured from waistband to crotch seam.' },
  'Bottom Inseam': { key: 'Bottom Inseam', label: 'Inseam', defaultUnit: 'in', aliases: ['bottominseam', 'bottom inseam', 'bottom_inseam', 'pants inseam', 'pantsinseam'], guideTip: 'Measured along inner leg from crotch to hem.' },
  'Bottom Outseam': { key: 'Bottom Outseam', label: 'Outseam', defaultUnit: 'in', aliases: ['bottomoutseam', 'bottom outseam', 'bottom_outseam', 'pants outseam'], guideTip: 'Measured along outer side from waistband to hem.' },
  'Bottom Leg Opening': { key: 'Bottom Leg Opening', label: 'Leg Opening', defaultUnit: 'in', aliases: ['bottomlegopening', 'bottom leg opening', 'bottom_leg_opening'], guideTip: 'Measured across the bottom leg hem.' },
  'Bottom Length': { key: 'Bottom Length', label: 'Length', defaultUnit: 'in', aliases: ['bottomlength', 'bottom length', 'bottom_length', 'pants length'], guideTip: 'Measured from waistband to hem.' },

  // Saree & Blouse group
  'Saree Length': { key: 'Saree Length', label: 'Saree Length', defaultUnit: 'm', aliases: ['sareelength', 'saree length', 'saree_length', 'drape length'], guideTip: 'Total length of the saree drape (typically in meters, e.g. 5.5 m).' },
  'Saree Width': { key: 'Saree Width', label: 'Saree Width', defaultUnit: 'in', aliases: ['sareewidth', 'saree width', 'saree_width', 'drape width'], guideTip: 'Width (height) of the saree fabric from selvedge to border.' },
  'Blouse Bust': { key: 'Blouse Bust', label: 'Blouse Bust', defaultUnit: 'in', aliases: ['blousebust', 'blouse bust', 'blouse_bust'], guideTip: 'Bust measurement of the accompanying blouse.' },
  'Blouse Waist': { key: 'Blouse Waist', label: 'Blouse Waist', defaultUnit: 'in', aliases: ['blousewaist', 'blouse waist', 'blouse_waist'], guideTip: 'Waist/hem band measurement of the blouse.' },
  'Blouse Shoulder': { key: 'Blouse Shoulder', label: 'Blouse Shoulder', defaultUnit: 'in', aliases: ['blouseshoulder', 'blouse shoulder', 'blouse_shoulder'], guideTip: 'Shoulder width of the blouse.' },
  'Blouse Sleeve Length': { key: 'Blouse Sleeve Length', label: 'Blouse Sleeve Length', defaultUnit: 'in', aliases: ['blousesleevelength', 'blouse sleeve length', 'blouse sleeve', 'blouse_sleeve_length'], guideTip: 'Sleeve length of the blouse.' },
  'Blouse Armhole': { key: 'Blouse Armhole', label: 'Blouse Armhole', defaultUnit: 'in', aliases: ['blousearmhole', 'blouse armhole', 'blouse_armhole'], guideTip: 'Armhole depth/opening of the blouse.' },
  'Blouse Length': { key: 'Blouse Length', label: 'Blouse Length', defaultUnit: 'in', aliases: ['blouselength', 'blouse length', 'blouse_length'], guideTip: 'Top-to-hem length of the blouse.' },

  // Footwear & Handbags
  'Insole Length': { key: 'Insole Length', label: 'Insole Length', defaultUnit: 'in', aliases: ['insolelength', 'insole length', 'insole_length'], guideTip: 'Measured internally from heel edge to the tip of the toe box.' },
  'Ball Width': { key: 'Ball Width', label: 'Ball Width', defaultUnit: 'in', aliases: ['ballwidth', 'ball width', 'ball_width'], guideTip: 'Measured across the widest part of the forefoot sole.' },
  'Heel Height': { key: 'Heel Height', label: 'Heel Height', defaultUnit: 'in', aliases: ['heelheight', 'heel height', 'heel_height'], guideTip: 'Measured vertically at the back heel block.' },
  'Shaft Height': { key: 'Shaft Height', label: 'Shaft Height', defaultUnit: 'in', aliases: ['shaftheight', 'shaft height', 'shaft_height'], guideTip: 'Measured from the arch base up to the top collar of boots.' },
  Height: { key: 'Height', label: 'Height', defaultUnit: 'in', aliases: ['height'], guideTip: 'Vertical height excluding handles or straps.' },
  Depth: { key: 'Depth', label: 'Depth', defaultUnit: 'in', aliases: ['depth', 'gusset'], guideTip: 'Front-to-back gusset depth when filled naturally.' },
  'Strap Drop': { key: 'Strap Drop', label: 'Strap Drop', defaultUnit: 'in', aliases: ['strapdrop', 'strap drop', 'strap_drop', 'handle drop'], guideTip: 'Distance from top of strap/handle to the bag opening.' },
};

const ALIAS_TO_CANONICAL = new Map<string, string>();
for (const [canonicalKey, meta] of Object.entries(MEASUREMENT_FIELDS)) {
  ALIAS_TO_CANONICAL.set(canonicalKey.toLowerCase(), canonicalKey);
  ALIAS_TO_CANONICAL.set(canonicalKey.toLowerCase().replace(/\s+/g, ''), canonicalKey);
  ALIAS_TO_CANONICAL.set(canonicalKey.toLowerCase().replace(/\s+/g, '_'), canonicalKey);
  for (const alias of meta.aliases) {
    ALIAS_TO_CANONICAL.set(alias.toLowerCase(), canonicalKey);
  }
}

export const CATEGORY_MEASUREMENT_CONFIGS: Record<string, CategoryMeasurementConfig> = {
  'top-bralette': {
    id: 'top-bralette',
    title: 'Tops & Shirts Size Guide',
    targetGarments: 'Tops, Shirts, Bralettes, Corsets, Hoodies, Sweaters & Knitwear',
    unitLabel: 'in',
    dimensions: ['Bust', 'Underbust', 'Waist', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length'],
    howToMeasureTitle: 'How to Measure Tops & Shirts',
    howToMeasureSteps: [
      { label: 'Chest / Bust', instruction: 'Measure flat across the widest chest point right under the armholes and double it.' },
      { label: 'Shoulder & Armhole', instruction: 'Measure straight seam-to-seam across the back shoulder, and follow the armhole curve to underarm.' },
      { label: 'Sleeve & Length', instruction: 'Measure sleeve from shoulder seam to cuff, and garment length from highest shoulder point to hem.' },
    ],
    hasReferenceChart: true,
  },
  kurti: {
    id: 'kurti',
    title: 'Kurti Measurement Guide',
    targetGarments: 'Short Kurtis, Long Kurtis & Tunics',
    unitLabel: 'in',
    dimensions: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length'],
    howToMeasureTitle: 'How to Measure a Kurti',
    howToMeasureSteps: [
      { label: 'Bust & Waist', instruction: 'Measure flat across chest underarm-to-underarm and across the waist narrowest point, then double.' },
      { label: 'Hip & Side Slit', instruction: 'Measure hip width across the side-slit line for comfortable movement.' },
      { label: 'Shoulder, Armhole & Sleeve', instruction: 'Check armhole curve and sleeve length from shoulder crown to cuff.' },
    ],
    hasReferenceChart: true,
  },
  'womens-bottomwear': {
    id: 'womens-bottomwear',
    title: "Women's Bottomwear Guide",
    targetGarments: "Women's Jeans, Trousers, Work Pants, Cargos & Lowers",
    unitLabel: 'in',
    dimensions: ['Waist', 'Hip', 'Rise', 'Inseam', 'Outseam', 'Leg Opening', 'Length'],
    howToMeasureTitle: "How to Measure Women's Bottomwear",
    howToMeasureSteps: [
      { label: 'Waist & Hip', instruction: 'Button/zip closed, measure straight across the top waistband edge and 7 inches down at the fullest hip.' },
      { label: 'Rise', instruction: 'Measure from the top front waistband down to the center crotch seam intersection.' },
      { label: 'Inseam, Outseam & Leg Opening', instruction: 'Measure inner leg seam from crotch to hem, outer side from waistband to hem, and flat hem width (doubled).' },
    ],
    hasReferenceChart: true,
  },
  dress: {
    id: 'dress',
    title: 'Dresses & One-Pieces Guide',
    targetGarments: 'Dresses, Bodysuits, Jumpsuits & Rompers',
    unitLabel: 'in',
    dimensions: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length'],
    howToMeasureTitle: 'How to Measure Dresses & One-Pieces',
    howToMeasureSteps: [
      { label: 'Bust, Waist & Hip', instruction: 'Laid flat, measure across fullest bust, natural waist seam, and fullest hip/skirt flare.' },
      { label: 'Shoulder & Armhole', instruction: 'Measure across upper shoulder seams and curved armhole depth.' },
      { label: 'Sleeve & Overall Length', instruction: 'Measure from shoulder strap/seam down to hem edge.' },
    ],
    hasReferenceChart: true,
  },
  'co-ord-set': {
    id: 'co-ord-set',
    title: 'Co-ord Set Measurement Guide',
    targetGarments: 'Matched Two-Piece Sets & Loungewear Co-ords',
    unitLabel: 'in',
    dimensions: [
      'Top Bust', 'Top Waist', 'Top Shoulder', 'Top Armhole', 'Top Sleeve Length', 'Top Length',
      'Bottom Waist', 'Bottom Hip', 'Bottom Rise', 'Bottom Inseam', 'Bottom Outseam', 'Bottom Leg Opening', 'Bottom Length',
    ],
    groups: [
      { id: 'top', label: 'Top Measurements', keys: ['Top Bust', 'Top Waist', 'Top Shoulder', 'Top Armhole', 'Top Sleeve Length', 'Top Length'] },
      { id: 'bottom', label: 'Bottomwear Measurements', keys: ['Bottom Waist', 'Bottom Hip', 'Bottom Rise', 'Bottom Inseam', 'Bottom Outseam', 'Bottom Leg Opening', 'Bottom Length'] },
    ],
    howToMeasureTitle: 'How to Measure Co-ord Sets',
    howToMeasureSteps: [
      { label: 'Top Component', instruction: 'Compare Top Bust, Waist, Shoulder, Armhole, and Sleeve Length against a well-fitting top you own.' },
      { label: 'Bottomwear Component', instruction: 'Check Bottom Waist, Hip, Rise, and Inseam independently so both pieces fit comfortably.' },
    ],
    hasReferenceChart: false,
  },
  saree: {
    id: 'saree',
    title: 'Saree Measurement Guide',
    targetGarments: 'Vintage Silk Sarees, Handloom & Embroidered Drapes',
    unitLabel: 'm / in',
    dimensions: ['Saree Length', 'Saree Width'],
    howToMeasureTitle: 'How to Read Saree Measurements',
    howToMeasureSteps: [
      { label: 'Saree Length', instruction: 'Standard sarees measure around 5.5 m (or ~6.2 m if unstitched blouse fabric is attached).' },
      { label: 'Saree Width', instruction: 'Total height from the top selvedge to the bottom fall/border (typically 44–48 in).' },
    ],
    hasReferenceChart: false,
  },
  blouse: {
    id: 'blouse',
    title: 'Blouse Measurement Guide',
    targetGarments: 'Saree Blouses, Cholis & Heritage Embroidered Blouses',
    unitLabel: 'in',
    dimensions: ['Bust', 'Underbust', 'Waist', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length'],
    howToMeasureTitle: 'How to Measure a Blouse',
    howToMeasureSteps: [
      { label: 'Bust & Underbust', instruction: 'Most tailored blouses sit fitted at the underbust band — verify both Bust and Underbust.' },
      { label: 'Shoulder, Armhole & Sleeve', instruction: 'Measure armhole opening and sleeve length carefully for structured ethnic fits.' },
    ],
    hasReferenceChart: true,
  },
  'saree-blouse': {
    id: 'saree-blouse',
    title: 'Saree & Blouse Set Guide',
    targetGarments: 'Matched Sarees with Stitched or Paired Blouses',
    unitLabel: 'm / in',
    dimensions: [
      'Saree Length', 'Saree Width',
      'Blouse Bust', 'Blouse Waist', 'Blouse Shoulder', 'Blouse Armhole', 'Blouse Sleeve Length', 'Blouse Length',
    ],
    groups: [
      { id: 'saree', label: 'Saree Drape', keys: ['Saree Length', 'Saree Width'] },
      { id: 'blouse', label: 'Blouse Measurements', keys: ['Blouse Bust', 'Blouse Waist', 'Blouse Shoulder', 'Blouse Armhole', 'Blouse Sleeve Length', 'Blouse Length'] },
    ],
    howToMeasureTitle: 'How to Measure Saree & Blouse Sets',
    howToMeasureSteps: [
      { label: 'Saree Drape', instruction: 'Check overall drape length (in meters) and border height (width in inches).' },
      { label: 'Blouse Fit', instruction: 'Verify Blouse Bust, Waist, Shoulder, Armhole, and Sleeve Length against your best-fitting blouse.' },
    ],
    hasReferenceChart: false,
  },
  skirt: {
    id: 'skirt',
    title: 'Skirts & Shorts Guide',
    targetGarments: 'Mini Skirts, Midis, Maxi Skirts & Shorts',
    unitLabel: 'in',
    dimensions: ['Waist', 'Hip', 'Length', 'Leg Opening'],
    howToMeasureTitle: 'How to Measure Skirts & Shorts',
    howToMeasureSteps: [
      { label: 'Waist & Hip', instruction: 'Measure flat across waistband (unstretched/stretched range if elastic) and widest hip line.' },
      { label: 'Length & Opening', instruction: 'Measure vertically from top waistband to hem, and hem/leg opening for shorts.' },
    ],
    hasReferenceChart: true,
  },
  'women-blazer': {
    id: 'women-blazer',
    title: "Women's Outerwear & Blazer Guide",
    targetGarments: 'Blazers, Denim Jackets, Leather Jackets, Trenches & Winter Coats',
    unitLabel: 'in',
    dimensions: ['Bust', 'Waist', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length'],
    howToMeasureTitle: 'How to Measure Outerwear & Blazers',
    howToMeasureSteps: [
      { label: 'Shoulder & Armhole', instruction: 'Measure outside shoulder-to-shoulder seams and armhole depth so layers fit smoothly underneath.' },
      { label: 'Bust & Sleeve Length', instruction: 'Buttoned flat, measure pit-to-pit doubled and outer sleeve from shoulder crown to cuff.' },
    ],
    hasReferenceChart: true,
  },
  'mens-blazer': {
    id: 'mens-blazer',
    title: "Men's / Unisex Shirts & Outerwear Guide",
    targetGarments: "Men's Blazers, Oversized Shirts, Suit Jackets & Overcoats",
    unitLabel: 'in',
    dimensions: ['Chest', 'Waist', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length'],
    howToMeasureTitle: 'How to Measure Men’s / Unisex Upperwear',
    howToMeasureSteps: [
      { label: 'Chest & Shoulder', instruction: 'Buttoned flat, double pit-to-pit width for chest and measure across upper back shoulder seams.' },
      { label: 'Sleeve & Length', instruction: 'Measure sleeve from shoulder seam to cuff and back length from collar base to hem.' },
    ],
    hasReferenceChart: true,
  },
  'mens-pants': {
    id: 'mens-pants',
    title: "Men's / Unisex Bottomwear Guide",
    targetGarments: "Men's Jeans, Trousers, Chinos, Cargos & Lowers",
    unitLabel: 'in',
    dimensions: ['Waist', 'Hip', 'Rise', 'Inseam', 'Outseam', 'Leg Opening', 'Length'],
    howToMeasureTitle: 'How to Measure Bottomwear',
    howToMeasureSteps: [
      { label: 'Waist, Hip & Rise', instruction: 'Measure buttoned flat waistband (doubled), hip at zipper base, and front rise to crotch seam.' },
      { label: 'Inseam, Outseam & Opening', instruction: 'Measure inside leg seam, outer side seam, and flat leg opening doubled.' },
    ],
    hasReferenceChart: true,
  },
  footwear: {
    id: 'footwear',
    title: 'Footwear Measurements',
    targetGarments: 'Shoes, Boots, Heels, Loafers & Trainers',
    unitLabel: 'in',
    dimensions: ['Insole Length', 'Width', 'Ball Width', 'Heel Height', 'Shaft Height'],
    howToMeasureTitle: 'How to Measure Footwear',
    howToMeasureSteps: [
      { label: 'Insole Length', instruction: 'Stand on paper with heel against a wall, mark your longest toe, and compare to the inner insole length.' },
      { label: 'Width / Ball Width', instruction: 'Check forefoot width across the widest ball of the shoe before ordering narrow silhouettes.' },
      { label: 'Heel & Shaft Height', instruction: 'Measured vertically at the heel counter for heels and boots.' },
    ],
    hasReferenceChart: false,
  },
  handbag: {
    id: 'handbag',
    title: 'Handbags & Accessories Dimensions',
    targetGarments: 'Handbags, Slings, Totes, Belts & Shawls',
    unitLabel: 'in',
    dimensions: ['Width', 'Height', 'Depth', 'Strap Drop', 'Length'],
    howToMeasureTitle: 'How to Measure Handbags & Accessories',
    howToMeasureSteps: [
      { label: 'Width, Height & Depth', instruction: 'Measured across the main body (width), bottom-to-top opening (height), and side gusset (depth).' },
      { label: 'Strap Drop / Belt Length', instruction: 'Strap drop is vertical clearance when held; belt/shawl length is full end-to-end span.' },
    ],
    hasReferenceChart: false,
  },
  'item-dimensions': {
    id: 'item-dimensions',
    title: 'Object & Piece Dimensions',
    targetGarments: 'Small Finds, Collectibles, Decor & Accessories',
    unitLabel: 'in / cm',
    dimensions: ['Length', 'Width', 'Height', 'Depth'],
    howToMeasureTitle: 'Piece Dimension Reference',
    howToMeasureSteps: [
      { label: 'Physical Footprint', instruction: 'Recorded straight edge-to-edge along the widest and tallest dimensions of the piece.' },
    ],
    hasReferenceChart: false,
  },
};

export function canonicalizeMeasurementKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  const exact = MEASUREMENT_FIELDS[trimmed];
  if (exact) return exact.key;
  const normalized = trimmed.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const compact = normalized.replace(/\s+/g, '');
  const mapped = ALIAS_TO_CANONICAL.get(normalized) ?? ALIAS_TO_CANONICAL.get(compact);
  if (mapped) return mapped;
  return trimmed
    .split(/[\s_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function sanitizeMeasurementsData(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(raw as Record<string, unknown>)) {
    const key = canonicalizeMeasurementKey(rawKey);
    if (!key) continue;
    const strVal =
      typeof rawVal === 'string'
        ? rawVal.trim()
        : typeof rawVal === 'number' && Number.isFinite(rawVal)
          ? String(rawVal)
          : '';
    if (!strVal) continue;
    cleaned[key] = strVal;
  }
  return cleaned;
}

function cleanParsedTokenValue(raw: string): string {
  // Preserve explicit units (cm, mm, m, in, ") and exact decimals; strip legacy Excel trailing apostrophe "'" used for inches
  return raw.trim().replace(/^[:=-]+/, '').replace(/'$/g, '').trim();
}

function extractFlatKeyValuePairs(segment: string, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  const parts = segment
    .replace(/^[({[\s]+|[)}\]\s]+$/g, '')
    .split(/[|,;]/);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([a-zA-Z][a-zA-Z0-9\s/_-]*?)\s*[:=-]\s*(.+)$/);
    if (!match || !match[1] || !match[2]) continue;
    const val = cleanParsedTokenValue(match[2]);
    if (!val) continue;
    const rawKey = prefix ? `${prefix} ${match[1].trim()}` : match[1].trim();
    const key = canonicalizeMeasurementKey(rawKey);
    if (key) result[key] = val;
  }
  return result;
}

/**
 * Parses legacy and structured measurement strings into key-value measurementsData.
 * Supports:
 * - "(waist-26', hip-34', length-13')"
 * - "L (chest-50', waist-48', shoulder-20', sleeve-27', length-30')"
 * - "L {Kurti (bust-46', waist-46') Pants (waist-36', hip-50', inseam-24')}"
 * - "Bust: 34 in | Waist: 28.5 in"
 */
export function parseMeasurementsText(rawText?: string | null): Record<string, string> {
  if (!rawText || typeof rawText !== 'string') return {};
  let working = rawText.trim();
  if (!working || working === '-' || working === '—') return {};

  const out: Record<string, string> = {};

  // Handle nested multi-garment blocks first: Kurti (...), Top (...), Pants (...), Bottom (...), Saree (...), Blouse (...)
  const groupRegex = /\b(Kurti|Top|Pants?|Bottom(?:wear)?|Skirt|Saree|Blouse)\s*\(([^)]+)\)/gi;
  let matchedGroup = false;
  working = working.replace(groupRegex, (_full, groupName: string, inner: string) => {
    matchedGroup = true;
    const lowerGroup = groupName.toLowerCase();
    const prefix =
      lowerGroup === 'saree'
        ? 'Saree'
        : lowerGroup === 'blouse'
          ? 'Blouse'
          : lowerGroup.startsWith('pan') || lowerGroup.startsWith('bot') || lowerGroup === 'skirt'
            ? 'Bottom'
            : 'Top';
    Object.assign(out, extractFlatKeyValuePairs(inner, prefix));
    return ' ';
  });

  // Extract parenthesized/braced segments if present
  const bracketMatches = [...working.matchAll(/[({\[]([^})\]]+)[})\]]/g)];
  if (bracketMatches.length > 0) {
    for (const match of bracketMatches) {
      if (match[1]) {
        Object.assign(out, extractFlatKeyValuePairs(match[1]));
      }
    }
  } else if (!matchedGroup) {
    Object.assign(out, extractFlatKeyValuePairs(working));
  }

  return sanitizeMeasurementsData(out);
}

export function serializeMeasurementsData(
  data: Record<string, string>,
  orderedKeys?: readonly string[],
): string | null {
  const clean = sanitizeMeasurementsData(data);
  const keys = Object.keys(clean);
  if (keys.length === 0) return null;

  const seen = new Set<string>();
  const ordered: string[] = [];
  if (orderedKeys) {
    for (const key of orderedKeys) {
      const canonical = canonicalizeMeasurementKey(key);
      if (clean[canonical] && !seen.has(canonical)) {
        seen.add(canonical);
        ordered.push(canonical);
      }
    }
  }
  for (const key of keys) {
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  }

  return ordered.map((key) => `${key}: ${clean[key]}`).join(' | ');
}

export function formatMeasurementDisplayValue(rawValue: string, fieldKey?: string): string {
  const trimmed = cleanParsedTokenValue(rawValue);
  if (!trimmed) return '';
  if (/[a-zA-Z"′″]+$/.test(trimmed)) return trimmed;
  const meta = fieldKey ? MEASUREMENT_FIELDS[canonicalizeMeasurementKey(fieldKey)] : undefined;
  const unit = meta?.defaultUnit ?? 'in';
  return `${trimmed} ${unit}`;
}

export interface MeasurementDisplayEntry {
  key: string;
  label: string;
  value: string;
  formattedValue: string;
}

export interface MeasurementDisplaySection {
  id: string;
  title?: string;
  entries: MeasurementDisplayEntry[];
}

export function buildMeasurementDisplaySections(
  rawData?: Record<string, string> | null,
  config?: CategoryMeasurementConfig,
  fallbackText?: string | null,
): MeasurementDisplaySection[] {
  const fromData = sanitizeMeasurementsData(rawData);
  const effective = Object.keys(fromData).length > 0 ? fromData : parseMeasurementsText(fallbackText);
  const allKeys = Object.keys(effective);
  if (allKeys.length === 0) return [];

  const consumed = new Set<string>();
  const toEntry = (key: string): MeasurementDisplayEntry => {
    const meta = MEASUREMENT_FIELDS[key];
    return {
      key,
      label: meta?.label ?? key,
      value: effective[key]!,
      formattedValue: formatMeasurementDisplayValue(effective[key]!, key),
    };
  };

  const sections: MeasurementDisplaySection[] = [];

  if (config?.groups && config.groups.length > 0) {
    for (const group of config.groups) {
      const groupEntries: MeasurementDisplayEntry[] = [];
      for (const dimKey of group.keys) {
        const canonical = canonicalizeMeasurementKey(dimKey);
        if (effective[canonical] && !consumed.has(canonical)) {
          consumed.add(canonical);
          groupEntries.push(toEntry(canonical));
        }
      }
      // Also capture flat fallbacks for Co-ord bottom/top if entered unprefixed under legacy keys
      if (groupEntries.length > 0) {
        sections.push({ id: group.id, title: group.label, entries: groupEntries });
      }
    }
  } else if (config?.dimensions && config.dimensions.length > 0) {
    const mainEntries: MeasurementDisplayEntry[] = [];
    for (const dimKey of config.dimensions) {
      const canonical = canonicalizeMeasurementKey(dimKey);
      if (effective[canonical] && !consumed.has(canonical)) {
        consumed.add(canonical);
        mainEntries.push(toEntry(canonical));
      }
    }
    if (mainEntries.length > 0) {
      sections.push({ id: config.id, entries: mainEntries });
    }
  }

  const remainingEntries: MeasurementDisplayEntry[] = [];
  for (const key of allKeys) {
    if (!consumed.has(key)) {
      consumed.add(key);
      remainingEntries.push(toEntry(key));
    }
  }

  if (remainingEntries.length > 0) {
    if (sections.length === 1 && !sections[0]!.title) {
      sections[0]!.entries.push(...remainingEntries);
    } else {
      sections.push({
        id: 'additional',
        title: sections.length > 0 ? 'Additional Measurements' : undefined,
        entries: remainingEntries,
      });
    }
  }

  return sections;
}

export function resolveMeasurementConfig(options: {
  sizeCategory?: string | null;
  categoryCode?: string | null;
  categorySlug?: string | null;
  subcategory?: string | null;
}): CategoryMeasurementConfig | undefined {
  const sizeCat = (options.sizeCategory ?? '').trim().toLowerCase();
  if (sizeCat === 'none') return undefined;
  const code = (options.categoryCode ?? '').trim().toUpperCase();
  const category = options.categorySlug?.trim().toLowerCase();
  // Older imports assigned generic tops and skirt charts across unrelated categories.
  if (category === 'footwear') return CATEGORY_MEASUREMENT_CONFIGS['footwear'];
  if (!sizeCat || sizeCat === 'top-bralette') {
    if (category === 'kurti' || /^(short |long )?kurti$/i.test(options.subcategory?.trim() ?? '')) {
      return CATEGORY_MEASUREMENT_CONFIGS['kurti'];
    }
    if (category === 'accessories' && code === 'TCE') return CATEGORY_MEASUREMENT_CONFIGS['item-dimensions'];
  }
  if (sizeCat === 'skirt' && ['WB', 'WB-J', 'WB-L', 'WB-O'].includes(code)) {
    return CATEGORY_MEASUREMENT_CONFIGS['womens-bottomwear'];
  }
  if (sizeCat && CATEGORY_MEASUREMENT_CONFIGS[sizeCat]) {
    return CATEGORY_MEASUREMENT_CONFIGS[sizeCat];
  }
  if (sizeCat === 'outerwear' || sizeCat === 'women-blazer') return CATEGORY_MEASUREMENT_CONFIGS['women-blazer'];
  if (sizeCat === 'co-ord' || sizeCat === 'co-ords' || sizeCat === 'coord' || sizeCat === 'set') {
    return CATEGORY_MEASUREMENT_CONFIGS['co-ord-set'];
  }
  if (sizeCat === 'sb' || sizeCat === 'saree-and-blouse') return CATEGORY_MEASUREMENT_CONFIGS['saree-blouse'];
  if (sizeCat === 'handbags' || sizeCat === 'bags') return CATEGORY_MEASUREMENT_CONFIGS['handbag'];

  const codeMap: Record<string, string> = {
    SET: 'co-ord-set',
    KU: 'kurti',
    K: 'kurti',
    WB: 'womens-bottomwear',
    'WB-J': 'womens-bottomwear',
    'WB-L': 'womens-bottomwear',
    'WB-O': 'womens-bottomwear',
    SS: 'skirt',
    SB: 'saree-blouse',
    T: 'top-bralette',
    FS: 'top-bralette',
    H: 'top-bralette',
    SZ: 'top-bralette',
    S: 'top-bralette',
    SC: 'top-bralette',
    CWZ: 'top-bralette',
    MS: 'mens-blazer',
    'MB-J': 'mens-pants',
    'MB-L': 'mens-pants',
    'MB-O': 'mens-pants',
    DJ: 'women-blazer',
    LJ: 'women-blazer',
    B: 'women-blazer',
    OWJ: 'women-blazer',
    DB: 'dress',
    FW: 'footwear',
    BB: 'handbag',
    SH: 'handbag',
    TCE: 'item-dimensions',
  };
  if (code === 'EX') return undefined;
  if (code && codeMap[code] && CATEGORY_MEASUREMENT_CONFIGS[codeMap[code]!]) {
    return CATEGORY_MEASUREMENT_CONFIGS[codeMap[code]!];
  }

  const combined = `${options.categorySlug ?? ''} ${options.subcategory ?? ''}`.toLowerCase();
  if (!combined.trim()) return undefined;
  if (combined.includes('thrifted-treasure') || combined.includes('small find')) {
    return undefined;
  }
  if (combined.includes('co-ord') || combined.includes('coord') || combined.includes('co ord')) {
    return CATEGORY_MEASUREMENT_CONFIGS['co-ord-set'];
  }
  if (combined.includes('saree') && combined.includes('blouse')) return CATEGORY_MEASUREMENT_CONFIGS['saree-blouse'];
  if (combined.includes('saree')) return CATEGORY_MEASUREMENT_CONFIGS['saree'];
  if (combined.includes('blouse')) return CATEGORY_MEASUREMENT_CONFIGS['blouse'];
  if (combined.includes('kurti')) return CATEGORY_MEASUREMENT_CONFIGS['kurti'];
  if (combined.includes('womens-bottomwear') || combined.includes("women's bottom") || combined.includes('women bottom')) {
    return CATEGORY_MEASUREMENT_CONFIGS['womens-bottomwear'];
  }
  if (combined.includes('skirt') || combined.includes('short')) return CATEGORY_MEASUREMENT_CONFIGS['skirt'];
  if (combined.includes('footwear') || combined.includes('shoe')) return CATEGORY_MEASUREMENT_CONFIGS['footwear'];
  if (combined.includes('handbag') || combined.includes('bag') || combined.includes('accessories')) {
    return CATEGORY_MEASUREMENT_CONFIGS['handbag'];
  }
  if (combined.includes('dress') || combined.includes('one-piece') || combined.includes('bodysuit') || combined.includes('jumpsuit')) {
    return CATEGORY_MEASUREMENT_CONFIGS['dress'];
  }
  if (combined.includes('womens-upperwear') || (combined.includes('women') && (combined.includes('upper') || combined.includes('blazer') || combined.includes('jacket') || combined.includes('coat')))) {
    return combined.includes('blazer') || combined.includes('jacket') || combined.includes('coat')
      ? CATEGORY_MEASUREMENT_CONFIGS['women-blazer']
      : CATEGORY_MEASUREMENT_CONFIGS['top-bralette'];
  }
  if (combined.includes('mens-bottomwear') || (/\bmen'?s?\b/i.test(combined) && (combined.includes('pant') || combined.includes('bottom')))) {
    return CATEGORY_MEASUREMENT_CONFIGS['mens-pants'];
  }
  if (combined.includes('mens-upperwear') || /\bmen'?s?\b/i.test(combined)) {
    return CATEGORY_MEASUREMENT_CONFIGS['mens-blazer'];
  }
  if (combined.includes('blazer') || combined.includes('outerwear') || combined.includes('jacket') || combined.includes('coat')) {
    return CATEGORY_MEASUREMENT_CONFIGS['women-blazer'];
  }
  if (combined.includes('top') || combined.includes('shirt') || combined.includes('upper')) {
    return CATEGORY_MEASUREMENT_CONFIGS['top-bralette'];
  }
  return undefined;
}
