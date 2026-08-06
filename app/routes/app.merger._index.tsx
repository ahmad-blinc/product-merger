import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useLoaderData, useSearchParams, useSubmit } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import {
  createDraftSession,
  createEmptyGroup,
  deleteMergeSession,
  listDraftSessions,
  saveDraftGroup,
} from "../lib/mergeSession.server";

const PAGE_SIZE = 25;

/** Matches Shopify's own admin product-status pill colors: green for active, plain gray otherwise. */
function statusTone(status: string): "success" | "neutral" {
  return status === "ACTIVE" ? "success" : "neutral";
}

interface ProductRow {
  id: string;
  title: string;
  vendor: string;
  status: string;
  productType: string;
  totalInventory: number;
  imageUrl: string | null;
}

const BROWSE_PRODUCTS_QUERY = `#graphql
  query BrowseProducts($query: String, $first: Int!, $after: String) {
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
  }
`;

/** Wraps a filter value in Shopify search syntax, quoting it so multi-word values (e.g. a vendor name with a space) aren't split into separate terms. */
function searchTerm(field: string, value: string): string {
  return `${field}:"${value.replace(/"/g, '\\"')}"`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const status = url.searchParams.get("status")?.trim() || "any";
  const vendor = url.searchParams.get("vendor")?.trim() ?? "";
  const productType = url.searchParams.get("productType")?.trim() ?? "";
  const after = url.searchParams.get("after") || undefined;

  const draftSessions = await listDraftSessions(session.shop);

  const queryParts: string[] = [];
  if (q) queryParts.push(q);
  if (status !== "any") queryParts.push(searchTerm("status", status));
  if (vendor) queryParts.push(searchTerm("vendor", vendor));
  if (productType) queryParts.push(searchTerm("product_type", productType));
  const combinedQuery = queryParts.join(" ") || undefined;

  const response = await admin.graphql(BROWSE_PRODUCTS_QUERY, {
    variables: { query: combinedQuery, first: PAGE_SIZE, after },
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

  return {
    products,
    q,
    status,
    vendor,
    productType,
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

export default function MergerIndex() {
  const { draftSessions, products, q, status, vendor, productType, hasNextPage, endCursor } =
    useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const [selected, setSelected] = useState<Map<string, ProductRow>>(new Map());
  const submit = useSubmit();
  const shopify = useAppBridge();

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
              <Form method="get">
                <s-grid gridTemplateColumns="2fr 1fr 1fr 1fr auto" gap="small" alignItems="end">
                  <s-search-field
                    label="Search products"
                    labelAccessibilityVisibility="exclusive"
                    name="q"
                    placeholder="Search by title, vendor, tag..."
                    defaultValue={q}
                  ></s-search-field>
                  <s-select label="Status" labelAccessibilityVisibility="exclusive" name="status" value={status}>
                    <s-option value="any">All statuses</s-option>
                    <s-option value="active">Active</s-option>
                    <s-option value="draft">Draft</s-option>
                    <s-option value="archived">Archived</s-option>
                  </s-select>
                  <s-text-field
                    label="Vendor"
                    labelAccessibilityVisibility="exclusive"
                    name="vendor"
                    placeholder="Any vendor"
                    defaultValue={vendor}
                  ></s-text-field>
                  <s-text-field
                    label="Product type"
                    labelAccessibilityVisibility="exclusive"
                    name="productType"
                    placeholder="Any type"
                    defaultValue={productType}
                  ></s-text-field>
                  <s-button type="submit">Apply filters</s-button>
                </s-grid>
              </Form>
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
            <s-button href={nextHref}>Next page</s-button>
          </s-box>
        ) : null}
      </s-section>
    </s-page>
  );
}
