import { Prisma } from "@prisma/client";
import prisma from "../db.server";

/** Prisma requires Prisma.JsonNull (not JS `null`) to write an actual SQL NULL to a Json column. */
function toJsonInput(value: object | null): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}

export type DisposalAction = "archive" | "draft" | "delete";

export interface OptionMapping {
  name: string;
  /** Shopify product GID -> the option value for that product once merged in as a variant. */
  valuesByProductId: Record<string, string>;
  /** "namespace.key" of the metafield this option was promoted from, if any. */
  sourceMetafieldKey?: string;
}

export interface MergeGroup {
  id: string;
  /** The product that survives the merge; every other product's variants fold into it. */
  parentProductId: string;
  childProductIds: string[];
  optionMappings: OptionMapping[];
  /** "namespace.key" of every differing metafield the admin chose to carry per-variant instead of losing it. */
  keptMetafieldKeys: string[];
  /** "namespace.key" -> productId -> the value to carry onto that product's variant once merged. */
  variantMetafieldOverrides: Record<string, Record<string, string>>;
  /** Default outcome for every child product once merged away. */
  disposal: DisposalAction;
  /** productId -> outcome, for children that override the group's default. */
  disposalOverrides: Record<string, DisposalAction>;
  /** Whether the admin has confirmed they're OK losing non-whitelisted differing metafield values. */
  acknowledgedDataLoss: boolean;
  titleOverride?: string;
  handleOverride?: string;
  /** Admin-facing label for this merge job; never written to the product itself. */
  groupName?: string;
}

export interface MergeSessionRecord {
  id: string;
  shop: string;
  status: "draft" | "completed";
  groups: MergeGroup[];
  draftGroup: MergeGroup | null;
  name: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toRecord(row: {
  id: string;
  shop: string;
  status: string;
  groups: unknown;
  draftGroup: unknown;
  name: string | null;
  createdAt: Date;
  updatedAt: Date;
}): MergeSessionRecord {
  return {
    id: row.id,
    shop: row.shop,
    status: row.status === "completed" ? "completed" : "draft",
    groups: Array.isArray(row.groups) ? (row.groups as MergeGroup[]) : [],
    draftGroup: (row.draftGroup as MergeGroup | null) ?? null,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createEmptyGroup(
  parentProductId: string,
  childProductIds: string[] = [],
): MergeGroup {
  return {
    id: `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    parentProductId,
    childProductIds,
    optionMappings: [],
    keptMetafieldKeys: [],
    variantMetafieldOverrides: {},
    disposal: "archive",
    disposalOverrides: {},
    acknowledgedDataLoss: false,
  };
}

/** Draft merge sessions for this shop, newest first — the "resume a merge in progress" list. */
export async function listDraftSessions(shop: string): Promise<MergeSessionRecord[]> {
  const rows = await prisma.mergeSession.findMany({
    where: { shop, status: "draft" },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return rows.map(toRecord);
}

export async function createDraftSession(shop: string): Promise<MergeSessionRecord> {
  const row = await prisma.mergeSession.create({ data: { shop } });
  return toRecord(row);
}

/** Fetches a session, scoped to `shop` — the sole tenant boundary. Returns null if it belongs to another shop. */
export async function getMergeSession(shop: string, id: string): Promise<MergeSessionRecord | null> {
  const row = await prisma.mergeSession.findFirst({ where: { id, shop } });
  return row ? toRecord(row) : null;
}

export async function saveDraftGroup(
  shop: string,
  id: string,
  draftGroup: MergeGroup | null,
): Promise<MergeSessionRecord | null> {
  const { count } = await prisma.mergeSession.updateMany({
    where: { id, shop },
    data: { draftGroup: toJsonInput(draftGroup) },
  });
  if (count === 0) return null;
  return getMergeSession(shop, id);
}

/**
 * Confirms a group by appending it to the session's groups. Re-fetches every already-merged
 * product id for this shop right before writing, instead of trusting whatever the caller had
 * cached — a stale caller (a second tab on the same session, a cached page reached via
 * back/forward) could otherwise merge a product that's already been merged into another group
 * without either merge ever finding out. Rejecting the write when a product in the incoming
 * group is already used anywhere for this shop closes that race regardless of why the
 * caller's state was stale.
 */
export async function confirmGroup(
  shop: string,
  sessionId: string,
  group: MergeGroup,
): Promise<{ data: MergeSessionRecord | null; error: string | null }> {
  const session = await getMergeSession(shop, sessionId);
  if (!session) {
    return { data: null, error: "Merge session not found." };
  }

  const mergedLabels = await getMergedProductLabelsForShop(shop);
  const incomingProductIds = [group.parentProductId, ...group.childProductIds];
  const collision = incomingProductIds.find((id) => mergedLabels.has(id));
  if (collision) {
    return {
      data: null,
      error: `That product is already merged into "${mergedLabels.get(collision)}". Delete that group first if you want to move it into this one instead.`,
    };
  }

  const { count } = await prisma.mergeSession.updateMany({
    where: { id: sessionId, shop },
    data: {
      groups: toJsonInput([...session.groups, group] as unknown as object),
      draftGroup: Prisma.JsonNull,
    },
  });
  if (count === 0) return { data: null, error: "Merge session not found." };

  return { data: await getMergeSession(shop, sessionId), error: null };
}

export async function markSessionCompleted(shop: string, id: string): Promise<MergeSessionRecord | null> {
  const { count } = await prisma.mergeSession.updateMany({
    where: { id, shop },
    data: { status: "completed" },
  });
  if (count === 0) return null;
  return getMergeSession(shop, id);
}

/** Removes a single confirmed group from a session — un-merges it without touching the rest of the session. */
export async function deleteGroupFromSession(
  shop: string,
  id: string,
  groupId: string,
): Promise<MergeSessionRecord | null> {
  const session = await getMergeSession(shop, id);
  if (!session) return null;

  const { count } = await prisma.mergeSession.updateMany({
    where: { id, shop },
    data: { groups: toJsonInput(session.groups.filter((g) => g.id !== groupId) as unknown as object) },
  });
  if (count === 0) return null;
  return getMergeSession(shop, id);
}

/** Deletes a merge session outright — discards an abandoned draft, or cleans up a completed session left with zero groups. */
export async function deleteMergeSession(shop: string, id: string): Promise<{ error: string | null }> {
  const { count } = await prisma.mergeSession.deleteMany({ where: { id, shop } });
  if (count === 0) return { error: "Nothing was deleted — the session may already be gone." };
  return { error: null };
}

/**
 * Every product id already used in ANY confirmed group from ANY session (draft or completed)
 * for this shop, mapped to a friendly label for the group holding it (its name, falling back
 * to its title override or the parent product id). A Map (not a Set) so a collision can always
 * be reported by group name instead of the more technical, merchant-invisible concept of a
 * "session".
 */
export async function getMergedProductLabelsForShop(shop: string): Promise<Map<string, string>> {
  const rows = await prisma.mergeSession.findMany({ where: { shop }, select: { groups: true } });

  const labels = new Map<string, string>();
  for (const row of rows) {
    const groups = Array.isArray(row.groups) ? (row.groups as unknown as MergeGroup[]) : [];
    for (const group of groups) {
      const label = group.groupName?.trim() || group.titleOverride?.trim() || group.parentProductId;
      labels.set(group.parentProductId, label);
      for (const child of group.childProductIds) labels.set(child, label);
    }
  }
  return labels;
}

export function mergedProductIdsInSession(session: MergeSessionRecord): Set<string> {
  const ids = new Set<string>();
  for (const group of session.groups) {
    ids.add(group.parentProductId);
    for (const child of group.childProductIds) ids.add(child);
  }
  if (session.draftGroup) {
    ids.add(session.draftGroup.parentProductId);
    for (const child of session.draftGroup.childProductIds) ids.add(child);
  }
  return ids;
}
