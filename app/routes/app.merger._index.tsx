import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useNavigate, useNavigation, useSearchParams, useSubmit } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import {
  createDraftSession,
  createEmptyGroup,
  deleteMergeSession,
  listDraftSessions,
  saveDraftGroup,
} from "../lib/mergeSession.server";
import StepIndicator from "../components/StepIndicator";

const PAGE_SIZE = 25;
const FILTER_OPTION_LIMIT = 250;

interface ProductRow {
  id: string;
  title: string;
  vendor: string;
  status: string;
  productType: string;
  totalInventory: number;
  imageUrl: string | null;
}

/** Matches Shopify's own admin product-status pill colors: green for active, plain gray otherwise. */
function statusTone(status: string): "success" | "neutral" {
  return status === "ACTIVE" ? "success" : "neutral";
}

/** Wraps a filter value in Shopify search syntax, quoting it so multi-word values (e.g. a vendor name with a space) aren't split into separate terms. Quoted `field:"value"` is an EXACT match - correct here since these are known-exact values picked from a dropdown of the store's real vendors/types/tags/statuses. */
function searchTerm(field: string, value: string): string {
  return `${field}:"${value.replace(/"/g, '\\"')}"`;
}

/**
 * Substring title search. Unlike searchTerm's exact quoted match, free-typed search needs
 * wildcards - title:"snowboard" matches nothing unless a product is titled exactly
 * "snowboard"; title:*snowboard* matches any title containing it. Each word gets its own
 * wildcarded term (implicitly AND'd) so word order in what's typed doesn't matter.
 */
function titleSearchTerm(value: string): string {
  return value
    .split(/\s+/)
    .map((word) => word.replace(/["*]/g, ""))
    .filter(Boolean)
    .map((word) => `title:*${word}*`)
    .join(" ");
}

/** ORs together every selected value for one field, e.g. (vendor:"A" OR vendor:"B"). */
function orGroup(field: string, values: string[]): string | null {
  if (values.length === 0) return null;
  if (values.length === 1) return searchTerm(field, values[0]);
  return `(${values.map((value) => searchTerm(field, value)).join(" OR ")})`;
}

const BROWSE_PRODUCTS_QUERY = `#graphql
  query BrowseProducts($query: String, $first: Int!, $after: String, $optionLimit: Int!) {
    products(first: $first, after: $after, query: $query, sortKey: TITLE) {
      edges {
        node {
          id
          title
          vendor
          status
          productType
          totalInventory
          featuredMedia {
            preview {
              image {
                url
                altText
              }
            }
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
    productVendors(first: $optionLimit) {
      edges {
        node
      }
    }
    productTypes(first: $optionLimit) {
      edges {
        node
      }
    }
    productTags(first: $optionLimit) {
      edges {
        node
      }
    }
  }
`;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const status = url.searchParams.get("status")?.trim() || "any";
  const vendors = url.searchParams.getAll("vendor");
  const productTypes = url.searchParams.getAll("productType");
  const tags = url.searchParams.getAll("tag");
  const after = url.searchParams.get("after") || undefined;

  const draftSessions = await listDraftSessions(session.shop);

  const queryParts: string[] = [];
  if (q) queryParts.push(titleSearchTerm(q));
  if (status !== "any") queryParts.push(searchTerm("status", status));
  const vendorGroup = orGroup("vendor", vendors);
  if (vendorGroup) queryParts.push(vendorGroup);
  const typeGroup = orGroup("product_type", productTypes);
  if (typeGroup) queryParts.push(typeGroup);
  const tagGroup = orGroup("tag", tags);
  if (tagGroup) queryParts.push(tagGroup);
  const combinedQuery = queryParts.join(" ") || undefined;

  const response = await admin.graphql(BROWSE_PRODUCTS_QUERY, {
    variables: { query: combinedQuery, first: PAGE_SIZE, after, optionLimit: FILTER_OPTION_LIMIT },
  });
  const json = await response.json();
  const edges = json.data?.products?.edges ?? [];
  const products: ProductRow[] = edges.map(
    (edge: {
      node: {
        id: string;
        title: string;
        vendor: string;
        status: string;
        productType: string;
        totalInventory: number;
        featuredMedia?: { preview?: { image?: { url: string } } };
      };
    }) => ({
      id: edge.node.id,
      title: edge.node.title,
      vendor: edge.node.vendor,
      status: edge.node.status,
      productType: edge.node.productType,
      totalInventory: edge.node.totalInventory,
      imageUrl: edge.node.featuredMedia?.preview?.image?.url ?? null,
    }),
  );

  const vendorOptions: string[] = (json.data?.productVendors?.edges ?? []).map(
    (edge: { node: string }) => edge.node,
  );
  const typeOptions: string[] = (json.data?.productTypes?.edges ?? []).map(
    (edge: { node: string }) => edge.node,
  );
  const tagOptions: string[] = (json.data?.productTags?.edges ?? []).map(
    (edge: { node: string }) => edge.node,
  );

  return {
    products,
    q,
    status,
    vendors,
    productTypes,
    tags,
    vendorOptions,
    typeOptions,
    tagOptions,
    hasNextPage: Boolean(json.data?.products?.pageInfo?.hasNextPage),
    endCursor: json.data?.products?.pageInfo?.endCursor ?? null,
    draftSessions: draftSessions.map((s) => ({
      id: s.id,
      label: s.draftGroup?.groupName?.trim() || s.name?.trim() || `Merge ${s.id}`,
      inProgress: Boolean(s.draftGroup),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "delete-draft") {
    const id = String(formData.get("sessionId") ?? "");
    await deleteMergeSession(session.shop, id);
    return { ok: true };
  }

  const productIds = formData.getAll("productId").map(String);
  if (productIds.length < 2) {
    return { error: "Select at least 2 products to merge." };
  }

  const [parentProductId, ...childProductIds] = productIds;
  const draftSession = await createDraftSession(session.shop);
  await saveDraftGroup(
    session.shop,
    draftSession.id,
    createEmptyGroup(parentProductId, childProductIds),
  );

  return redirect(`/app/merger/${draftSession.id}`);
};

interface ChoiceListChangeEvent extends Event {
  currentTarget: EventTarget & { values: string[] };
}

function MultiSelectFilter({
  id,
  label,
  options,
  selected,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
}) {
  const [filterText, setFilterText] = useState("");
  const visible = options.filter((option) => option.toLowerCase().includes(filterText.toLowerCase()));

  return (
    <>
      <s-button commandFor={id} variant="secondary" disabled={disabled}>
        {label}
        {selected.length > 0 ? ` (${selected.length})` : ""}
      </s-button>
      <s-popover id={id}>
        <s-stack direction="block" gap="small-200" padding="small-200">
          <s-text-field
            label={`Filter ${label}`}
            labelAccessibilityVisibility="exclusive"
            placeholder={`Filter ${label.toLowerCase()}`}
            value={filterText}
            onInput={(event: Event) => setFilterText((event.currentTarget as HTMLInputElement).value)}
          ></s-text-field>
          <s-choice-list
            label={label}
            labelAccessibilityVisibility="exclusive"
            name={id}
            multiple
            values={selected}
            onChange={(event: ChoiceListChangeEvent) => onChange(event.currentTarget.values)}
          >
            {visible.map((option) => (
              <s-choice key={option} value={option}>
                {option}
              </s-choice>
            ))}
          </s-choice-list>
          {selected.length > 0 ? (
            <s-link
              href=""
              onClick={(event: Event) => {
                event.preventDefault();
                onChange([]);
              }}
            >
              Clear
            </s-link>
          ) : null}
        </s-stack>
      </s-popover>
    </>
  );
}

export default function MergerIndex() {
  const {
    draftSessions,
    products,
    q,
    status,
    vendors,
    productTypes,
    tags,
    vendorOptions,
    typeOptions,
    tagOptions,
    hasNextPage,
    endCursor,
  } = useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const [selected, setSelected] = useState<Map<string, ProductRow>>(new Map());
  const submit = useSubmit();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const shopify = useAppBridge();
  const isLoading = navigation.state !== "idle";

  // Controlled filter inputs, applied only when "Apply filters" is clicked -
  // resynced from the loader's data (the last *applied* filters) whenever it changes,
  // so the fields reflect reality after a navigation instead of drifting from it.
  const [qInput, setQInput] = useState(q);
  const [statusInput, setStatusInput] = useState(status);
  const [vendorInput, setVendorInput] = useState<string[]>(vendors);
  const [typeInput, setTypeInput] = useState<string[]>(productTypes);
  const [tagInput, setTagInput] = useState<string[]>(tags);

  useEffect(() => {
    setQInput(q);
    setStatusInput(status);
    setVendorInput(vendors);
    setTypeInput(productTypes);
    setTagInput(tags);
  }, [q, status, vendors, productTypes, tags]);

  const toggle = (product: ProductRow) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(product.id)) next.delete(product.id);
      else next.set(product.id, product);
      return next;
    });
  };

  const previewProduct = (productId: string) => {
    void shopify.intents.invoke?.(`edit:shopify/Product,${productId}`);
  };

  const visibleIds = products.map((p) => p.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const someSelected = !allSelected && visibleIds.some((id) => selected.has(id));

  const toggleSelectAll = () => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (allSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const product of products) next.set(product.id, product);
      }
      return next;
    });
  };

  const applyFilters = () => {
    const params = new URLSearchParams();
    if (qInput.trim()) params.set("q", qInput.trim());
    if (statusInput !== "any") params.set("status", statusInput);
    for (const value of vendorInput) params.append("vendor", value);
    for (const value of typeInput) params.append("productType", value);
    for (const value of tagInput) params.append("tag", value);
    navigate(`/app/merger?${params.toString()}`);
  };

  const clearFilters = () => navigate("/app/merger");

  const sameValues = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index]);

  const isDirty =
    qInput.trim() !== q ||
    statusInput !== status ||
    !sameValues(vendorInput, vendors) ||
    !sameValues(typeInput, productTypes) ||
    !sameValues(tagInput, tags);

  const isFiltered = Boolean(q || status !== "any" || vendors.length || productTypes.length || tags.length);

  const nextHref = (() => {
    const next = new URLSearchParams(searchParams);
    if (endCursor) next.set("after", endCursor);
    return `/app/merger?${next.toString()}`;
  })();

  const startMerge = () => {
    const formData = new FormData();
    for (const product of selected.values()) formData.append("productId", product.id);
    submit(formData, { method: "post" });
  };

  const discardDraft = (sessionId: string) => {
    const formData = new FormData();
    formData.set("intent", "delete-draft");
    formData.set("sessionId", sessionId);
    submit(formData, { method: "post" });
  };

  return (
    <s-page heading="Merger">
      <s-section>
        <StepIndicator current={0}></StepIndicator>
      </s-section>

      {draftSessions.length > 0 ? (
        <s-section heading="Resume a merge in progress">
          <s-stack direction="block" gap="base">
            {draftSessions.map((draftSession) => (
              <s-box key={draftSession.id} padding="base" borderWidth="base" borderRadius="base">
                <s-stack direction="inline" gap="base" alignItems="center">
                  <s-text type="strong">{draftSession.label}</s-text>
                  {draftSession.inProgress ? <s-badge tone="warning">In progress</s-badge> : null}
                  <s-button href={`/app/merger/${draftSession.id}`}>Resume</s-button>
                  <s-button
                    variant="tertiary"
                    tone="critical"
                    onClick={() => discardDraft(draftSession.id)}
                  >
                    Discard
                  </s-button>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        </s-section>
      ) : null}

      <s-section padding="none">
        <s-box padding="base" paddingBlockEnd="none">
          <s-heading>Start a new merge</s-heading>
        </s-box>
        <s-table>
          {selected.size > 0 ? (
            <s-box slot="filters" padding="small" background="strong">
              <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
                <s-text type="strong">{selected.size} selected</s-text>
                <s-stack direction="inline" gap="small">
                  <s-button variant="tertiary" onClick={() => setSelected(new Map())}>
                    Clear
                  </s-button>
                  <s-button variant="primary" disabled={selected.size < 2} onClick={startMerge}>
                    Start merge with {selected.size} {selected.size === 1 ? "product" : "products"}
                  </s-button>
                </s-stack>
              </s-stack>
            </s-box>
          ) : (
            <s-box slot="filters" padding="small">
              <s-grid gridTemplateColumns="2fr auto auto auto auto auto auto" gap="small" alignItems="center">
                <s-text-field
                  label="Search by title"
                  labelAccessibilityVisibility="exclusive"
                  placeholder="Search by title..."
                  value={qInput}
                  onInput={(event: Event) => setQInput((event.currentTarget as HTMLInputElement).value)}
                ></s-text-field>
                <s-select
                  label="Status"
                  labelAccessibilityVisibility="exclusive"
                  value={statusInput}
                  onChange={(event: Event) => setStatusInput((event.currentTarget as HTMLSelectElement).value)}
                >
                  <s-option value="any">All statuses</s-option>
                  <s-option value="active">Active</s-option>
                  <s-option value="draft">Draft</s-option>
                  <s-option value="archived">Archived</s-option>
                </s-select>
                <MultiSelectFilter
                  id="vendor-filter"
                  label="Vendor"
                  options={vendorOptions}
                  selected={vendorInput}
                  onChange={setVendorInput}
                  disabled={isLoading}
                ></MultiSelectFilter>
                <MultiSelectFilter
                  id="type-filter"
                  label="Type"
                  options={typeOptions}
                  selected={typeInput}
                  onChange={setTypeInput}
                  disabled={isLoading}
                ></MultiSelectFilter>
                <MultiSelectFilter
                  id="tag-filter"
                  label="Tag"
                  options={tagOptions}
                  selected={tagInput}
                  onChange={setTagInput}
                  disabled={isLoading}
                ></MultiSelectFilter>
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-button variant="primary" onClick={applyFilters} disabled={isLoading || !isDirty}>
                    Apply filters
                  </s-button>
                  {isLoading ? <s-spinner size="base" accessibilityLabel="Loading"></s-spinner> : null}
                </s-stack>
                {isFiltered ? (
                  <s-button variant="tertiary" onClick={clearFilters} disabled={isLoading}>
                    Clear filters
                  </s-button>
                ) : null}
              </s-grid>
            </s-box>
          )}

          <s-table-header-row>
            <s-table-header listSlot="primary">
              <s-stack direction="inline" gap="small" alignItems="center">
                <s-checkbox
                  checked={allSelected}
                  indeterminate={someSelected}
                  onChange={toggleSelectAll}
                  accessibilityLabel="Select all products on this page"
                ></s-checkbox>
                <s-text>Product</s-text>
              </s-stack>
            </s-table-header>
            <s-table-header>Vendor</s-table-header>
            <s-table-header>Type</s-table-header>
            <s-table-header format="numeric">Inventory</s-table-header>
            <s-table-header listSlot="secondary">Status</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {products.map((product) => (
              <s-table-row key={product.id}>
                <s-table-cell>
                  <s-stack direction="inline" gap="small" alignItems="center">
                    <s-checkbox
                      checked={selected.has(product.id)}
                      onChange={() => toggle(product)}
                      accessibilityLabel={`Select ${product.title}`}
                    ></s-checkbox>
                    <s-thumbnail src={product.imageUrl ?? undefined} alt={product.title} size="small"></s-thumbnail>
                    <s-link
                      href=""
                      tone="neutral"
                      onClick={(event: Event) => {
                        event.preventDefault();
                        previewProduct(product.id);
                      }}
                    >
                      {product.title}
                    </s-link>
                  </s-stack>
                </s-table-cell>
                <s-table-cell>{product.vendor}</s-table-cell>
                <s-table-cell>{product.productType}</s-table-cell>
                <s-table-cell>{product.totalInventory}</s-table-cell>
                <s-table-cell>
                  <s-badge tone={statusTone(product.status)}>{product.status}</s-badge>
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>

        {products.length === 0 ? (
          <s-box padding="base">
            <s-text color="subdued">No products match these filters.</s-text>
          </s-box>
        ) : null}

        {hasNextPage ? (
          <s-box padding="base">
            <s-button href={nextHref} disabled={isLoading}>
              Next page
            </s-button>
          </s-box>
        ) : null}
      </s-section>
    </s-page>
  );
}
