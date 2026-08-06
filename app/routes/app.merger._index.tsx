import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useLoaderData, useSearchParams, useSubmit } from "react-router";
import { authenticate } from "../shopify.server";
import {
  createDraftSession,
  createEmptyGroup,
  deleteMergeSession,
  listDraftSessions,
  saveDraftGroup,
} from "../lib/mergeSession.server";

const PAGE_SIZE = 25;

interface ProductRow {
  id: string;
  title: string;
  vendor: string;
  status: string;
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

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const status = url.searchParams.get("status")?.trim() || "any";
  const after = url.searchParams.get("after") || undefined;

  const draftSessions = await listDraftSessions(session.shop);

  const queryParts: string[] = [];
  if (q) queryParts.push(q);
  if (status !== "any") queryParts.push(`status:${status}`);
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
        featuredMedia?: { preview?: { image?: { url: string } } };
      };
    }) => ({
      id: edge.node.id,
      title: edge.node.title,
      vendor: edge.node.vendor,
      status: edge.node.status,
      imageUrl: edge.node.featuredMedia?.preview?.image?.url ?? null,
    }),
  );

  return {
    products,
    q,
    status,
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
  const { draftSessions, products, q, status, hasNextPage, endCursor } =
    useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const [selected, setSelected] = useState<Map<string, ProductRow>>(new Map());
  const submit = useSubmit();

  const toggle = (product: ProductRow) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(product.id)) next.delete(product.id);
      else next.set(product.id, product);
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

      <s-section heading="Start a new merge">
        <Form method="get">
          <s-stack direction="inline" gap="small" alignItems="end">
            <s-search-field
              label="Search products"
              labelAccessibilityVisibility="exclusive"
              name="q"
              placeholder="Search by title, vendor, tag..."
              defaultValue={q}
            ></s-search-field>
            <s-select label="Status" name="status" value={status}>
              <s-option value="any">All statuses</s-option>
              <s-option value="active">Active</s-option>
              <s-option value="draft">Draft</s-option>
              <s-option value="archived">Archived</s-option>
            </s-select>
            <s-button type="submit">Search</s-button>
          </s-stack>
        </Form>

        {products.length > 0 ? (
          <s-stack direction="block" gap="small">
            {products.map((product) => (
              <s-box key={product.id} padding="small" borderWidth="base" borderRadius="base">
                <s-stack direction="inline" gap="base" alignItems="center">
                  <s-checkbox
                    label={product.title}
                    checked={selected.has(product.id)}
                    onChange={() => toggle(product)}
                  ></s-checkbox>
                  {product.imageUrl ? (
                    <s-thumbnail src={product.imageUrl} alt={product.title} size="small"></s-thumbnail>
                  ) : null}
                  <s-text color="subdued">{product.vendor}</s-text>
                  <s-badge>{product.status}</s-badge>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        ) : (
          <s-text color="subdued">No products match these filters.</s-text>
        )}

        {hasNextPage ? <s-button href={nextHref}>Next page</s-button> : null}

        {selected.size > 0 ? (
          <s-section heading={`Selected (${selected.size})`}>
            <s-stack direction="block" gap="small">
              {Array.from(selected.values()).map((product) => (
                <s-box key={product.id} padding="small" borderWidth="base" borderRadius="base">
                  <s-stack direction="inline" gap="base" alignItems="center">
                    <s-text>{product.title}</s-text>
                    <s-button variant="tertiary" tone="critical" onClick={() => toggle(product)}>
                      Remove
                    </s-button>
                  </s-stack>
                </s-box>
              ))}
              <s-button variant="primary" disabled={selected.size < 2} onClick={startMerge}>
                Start merge with {selected.size} products
              </s-button>
            </s-stack>
          </s-section>
        ) : null}
      </s-section>
    </s-page>
  );
}
