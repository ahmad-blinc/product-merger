export interface ProductMetafield {
  namespace: string;
  key: string;
  value: string;
  type: string;
}

export interface GroupProductData {
  id: string;
  title: string;
  handle: string;
  vendor: string;
  productType: string;
  status: string;
  tags: string[];
  imageUrl: string | null;
  variantId: string | null;
  price: string | null;
  sku: string | null;
  metafields: ProductMetafield[];
}

export interface FieldDiff {
  /** Standard field name (e.g. "vendor") or "namespace.key" for a metafield. */
  key: string;
  label: string;
  type: "standard" | "metafield";
  metafieldType?: string;
  valuesByProductId: Record<string, string>;
  differs: boolean;
}

const STANDARD_FIELDS: { key: "vendor" | "productType" | "status"; label: string }[] = [
  { key: "vendor", label: "Vendor" },
  { key: "productType", label: "Type" },
  { key: "status", label: "Status" },
];

/** "custom.belt_width_mm" -> "Belt Width Mm". */
function humanizeKey(fullKey: string): string {
  const shortKey = fullKey.includes(".") ? fullKey.slice(fullKey.lastIndexOf(".") + 1) : fullKey;
  return shortKey
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

/** One row per standard field and per distinct metafield (by namespace.key) seen across any member, flagging whether values actually differ. */
export function computeFieldDiffs(members: GroupProductData[]): FieldDiff[] {
  const fields: FieldDiff[] = [];

  for (const { key, label } of STANDARD_FIELDS) {
    const valuesByProductId: Record<string, string> = {};
    for (const member of members) valuesByProductId[member.id] = member[key] ?? "";
    const distinct = new Set(Object.values(valuesByProductId).filter(Boolean));
    fields.push({ key, label, type: "standard", valuesByProductId, differs: distinct.size > 1 });
  }

  const metafieldKeys = new Set<string>();
  for (const member of members) {
    for (const mf of member.metafields) metafieldKeys.add(`${mf.namespace}.${mf.key}`);
  }

  for (const fullKey of Array.from(metafieldKeys).sort()) {
    const valuesByProductId: Record<string, string> = {};
    let metafieldType: string | undefined;
    for (const member of members) {
      const mf = member.metafields.find((m) => `${m.namespace}.${m.key}` === fullKey);
      valuesByProductId[member.id] = mf?.value ?? "";
      if (mf) metafieldType = mf.type;
    }
    const distinct = new Set(Object.values(valuesByProductId).filter(Boolean));
    fields.push({
      key: fullKey,
      label: humanizeKey(fullKey),
      type: "metafield",
      metafieldType,
      valuesByProductId,
      differs: distinct.size > 1,
    });
  }

  return fields;
}

/** Strips a trailing "(unit)" for a cleaner default option name, e.g. "Belt Length (mm)" -> "Belt Length". */
export function suggestOptionName(label: string): string {
  const stripped = label.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return stripped || label;
}
