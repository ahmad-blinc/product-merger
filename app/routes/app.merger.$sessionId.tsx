import type { LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { getMergeSession } from "../lib/mergeSession.server";

interface ProductNode {
  id: string;
  title: string;
  status: string;
}

const GET_PRODUCTS_BY_IDS_QUERY = `#graphql
  query GetProductsByIds($ids: [ID!]!) {
    nodes(ids: $ids) {
      id
      ... on Product {
        title
        status
      }
    }
  }
`;

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const sessionId = params.sessionId!;

  const mergeSession = await getMergeSession(session.shop, sessionId);
  if (!mergeSession) {
    throw redirect("/app/merger");
  }

  // TODO(compare-screen): this stub only shows the draft group being built.
  // The comparison/option-assignment UI replaces this with the full builder.
  const group = mergeSession.draftGroup ?? mergeSession.groups[0] ?? null;
  if (!group) {
    throw redirect("/app/merger");
  }

  const productIds = [group.parentProductId, ...group.childProductIds];
  const response = await admin.graphql(GET_PRODUCTS_BY_IDS_QUERY, {
    variables: { ids: productIds },
  });
  const json = await response.json();
  const products: ProductNode[] = (json.data?.nodes ?? []).filter(Boolean);
  const byId = new Map(products.map((p) => [p.id, p]));

  return {
    sessionId: mergeSession.id,
    parent: byId.get(group.parentProductId) ?? null,
    children: group.childProductIds.map((id) => byId.get(id) ?? { id, title: id, status: "UNKNOWN" }),
  };
};

export default function MergerSession() {
  const { parent, children } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Build merge group">
      <s-link slot="breadcrumb-actions" href="/app/merger">
        Merger
      </s-link>
      <s-section heading="Parent product">
        <s-paragraph color="subdued">
          Every other product&apos;s variants fold into this one — its data, images, and handle survive the merge.
        </s-paragraph>
        {parent ? (
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text type="strong">{parent.title}</s-text>
          </s-box>
        ) : (
          <s-text color="subdued">Parent product not found.</s-text>
        )}
      </s-section>

      <s-section heading="Merging in">
        <s-stack direction="block" gap="small">
          {children.map((child) => (
            <s-box key={child.id} padding="small" borderWidth="base" borderRadius="base">
              <s-text>{child.title}</s-text>
            </s-box>
          ))}
        </s-stack>
      </s-section>

      <s-section heading="Coming next">
        <s-paragraph color="subdued">
          Comparing fields, assigning variant options, and confirming the merge live here next.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
