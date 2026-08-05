import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useSubmit } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import {
  createDraftSession,
  createEmptyGroup,
  deleteMergeSession,
  listDraftSessions,
  saveDraftGroup,
} from "../lib/mergeSession.server";

interface PickedProduct {
  id: string;
  title: string;
  imageUrl: string | null;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const draftSessions = await listDraftSessions(session.shop);

  return {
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
  const { draftSessions } = useLoaderData<typeof loader>();
  const shopify = useAppBridge();
  const [selected, setSelected] = useState<PickedProduct[]>([]);
  const submit = useSubmit();

  const pickProducts = async () => {
    const result = await shopify.resourcePicker({
      type: "product",
      multiple: true,
      action: "select",
      selectionIds: selected.map((p) => ({ id: p.id })),
    });
    if (!result) return;

    setSelected(
      result.map((product) => ({
        id: product.id,
        title: product.title,
        imageUrl: product.images?.[0]?.originalSrc ?? null,
      })),
    );
  };

  const removeSelected = (id: string) => {
    setSelected((prev) => prev.filter((p) => p.id !== id));
  };

  const startMerge = () => {
    const formData = new FormData();
    for (const product of selected) formData.append("productId", product.id);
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
          Choose products that should really be one — Shopify&apos;s own product picker, with
          the same search and filters you already know from the Products page.
        </s-paragraph>

        <s-button onClick={pickProducts}>
          {selected.length > 0 ? "Change selection" : "Choose products"}
        </s-button>

        {selected.length > 0 ? (
          <s-stack direction="block" gap="small">
            {selected.map((product) => (
              <s-box key={product.id} padding="small" borderWidth="base" borderRadius="base">
                <s-stack direction="inline" gap="base" alignItems="center">
                  {product.imageUrl ? (
                    <s-thumbnail src={product.imageUrl} alt={product.title} size="small"></s-thumbnail>
                  ) : null}
                  <s-text>{product.title}</s-text>
                  <s-button variant="tertiary" tone="critical" onClick={() => removeSelected(product.id)}>
                    Remove
                  </s-button>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        ) : null}

        {selected.length > 0 ? (
          <s-button variant="primary" disabled={selected.length < 2} onClick={startMerge}>
            Start merge with {selected.length} products
          </s-button>
        ) : null}
      </s-section>
    </s-page>
  );
}
