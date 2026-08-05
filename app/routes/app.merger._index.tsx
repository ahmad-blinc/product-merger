import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useLoaderData, useSubmit } from "react-router";
import { authenticate } from "../shopify.server";
import {
  createDraftSession,
  createEmptyGroup,
  deleteMergeSession,
  listDraftSessions,
  saveDraftGroup,
} from "../lib/mergeSession.server";

interface ProductSummary {
  id: string;
  title: string;
  vendor: string;
  status: string;
  imageUrl: string | null;
}

const SEARCH_PRODUCTS_QUERY = `#graphql
  query SearchProducts($query: String, $first: Int!) {
    products(first: $first, query: $query, sortKey: TITLE) {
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
    }
  }
`;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim() ?? "";

  const draftSessions = await listDraftSessions(session.shop);

  let products: ProductSummary[] = [];
  if (query) {
    const response = await admin.graphql(SEARCH_PRODUCTS_QUERY, {
      variables: { query, first: 25 },
    });
    const json = await response.json();
    products = (json.data?.products?.edges ?? []).map(
      (edge: { node: { id: string; title: string; vendor: string; status: string; featuredMedia?: { preview?: { image?: { url: string } } } } }) => ({
        id: edge.node.id,
        title: edge.node.title,
        vendor: edge.node.vendor,
        status: edge.node.status,
        imageUrl: edge.node.featuredMedia?.preview?.image?.url ?? null,
      }),
    );
  }

  return {
    query,
    products,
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
  const { draftSessions, products, query } = useLoaderData<typeof loader>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const submit = useSubmit();

  const toggleSelected = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startMerge = () => {
    const formData = new FormData();
    for (const id of selected) formData.append("productId", id);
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
        <s-paragraph color="subdued">
          Search for products that should really be one — a search for &quot;belt&quot; might find
          several single-SKU listings of the same product in different sizes.
        </s-paragraph>

        <Form method="get">
          <s-search-field
            label="Search products"
            labelAccessibilityVisibility="exclusive"
            name="q"
            placeholder="Search by title, vendor, tag..."
            defaultValue={query}
          ></s-search-field>
        </Form>

        {products.length > 0 ? (
          <s-stack direction="block" gap="small">
            {products.map((product) => (
              <s-box key={product.id} padding="small" borderWidth="base" borderRadius="base">
                <s-stack direction="inline" gap="base" alignItems="center">
                  <s-checkbox
                    label={product.title}
                    checked={selected.has(product.id)}
                    onChange={() => toggleSelected(product.id)}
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
        ) : query ? (
          <s-text color="subdued">No products match &quot;{query}&quot;.</s-text>
        ) : null}

        {selected.size > 0 ? (
          <s-button variant="primary" disabled={selected.size < 2} onClick={startMerge}>
            Start merge with {selected.size} products
          </s-button>
        ) : null}
      </s-section>
    </s-page>
  );
}
