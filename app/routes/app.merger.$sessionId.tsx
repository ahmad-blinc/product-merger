import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useNavigation, useSubmit } from "react-router";
import { authenticate } from "../shopify.server";
import { getMergeSession, saveDraftGroup, type DisposalAction, type MergeGroup } from "../lib/mergeSession.server";
import { computeFieldDiffs, suggestOptionName, type FieldDiff, type GroupProductData } from "../lib/mergeCompare";
import StepIndicator from "../components/StepIndicator";

const MAX_OPTIONS = 3;

interface ProductNode {
  id: string;
  title: string;
  handle: string;
  vendor: string;
  productType: string;
  status: string;
  tags?: string[];
  featuredMedia?: { preview?: { image?: { url: string } } };
  variants?: { edges: { node: { id: string; price: string; sku: string | null } }[] };
  metafields?: { edges: { node: { namespace: string; key: string; value: string; type: string } }[] };
}

const GET_GROUP_PRODUCTS_QUERY = `#graphql
  query GetGroupProducts($ids: [ID!]!) {
    nodes(ids: $ids) {
      id
      ... on Product {
        title
        handle
        vendor
        productType
        status
        tags
        featuredMedia {
          preview {
            image {
              url
              altText
            }
          }
        }
        variants(first: 1) {
          edges {
            node {
              id
              price
              sku
            }
          }
        }
        metafields(first: 50) {
          edges {
            node {
              namespace
              key
              value
              type
            }
          }
        }
      }
    }
  }
`;

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const sessionId = params.sessionId!;

  const mergeSession = await getMergeSession(session.shop, sessionId);
  if (!mergeSession) throw redirect("/app/merger");

  const group = mergeSession.draftGroup;
  if (!group) throw redirect("/app/merger");

  const productIds = [group.parentProductId, ...group.childProductIds];
  const response = await admin.graphql(GET_GROUP_PRODUCTS_QUERY, { variables: { ids: productIds } });
  const json = await response.json();
  const nodes: ProductNode[] = (json.data?.nodes ?? []).filter(
    (node: ProductNode | null): node is ProductNode => Boolean(node?.title),
  );

  const members: GroupProductData[] = nodes.map((node) => ({
    id: node.id,
    title: node.title,
    handle: node.handle,
    vendor: node.vendor,
    productType: node.productType,
    status: node.status,
    tags: node.tags ?? [],
    imageUrl: node.featuredMedia?.preview?.image?.url ?? null,
    variantId: node.variants?.edges?.[0]?.node?.id ?? null,
    price: node.variants?.edges?.[0]?.node?.price ?? null,
    sku: node.variants?.edges?.[0]?.node?.sku ?? null,
    metafields: (node.metafields?.edges ?? []).map((edge) => edge.node),
  }));

  const membersById = new Map(members.map((member) => [member.id, member]));
  const parent = membersById.get(group.parentProductId) ?? null;
  const children = group.childProductIds
    .map((id) => membersById.get(id))
    .filter((member): member is GroupProductData => Boolean(member));

  const fieldDiffs = computeFieldDiffs(members).filter((field) => field.differs);

  // Groups saved before keptMetafieldKeys existed won't have it in stored JSON.
  const normalizedGroup: MergeGroup = { ...group, keptMetafieldKeys: group.keptMetafieldKeys ?? [] };

  return { sessionId: mergeSession.id, group: normalizedGroup, parent, children, fieldDiffs };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const sessionId = params.sessionId!;
  const formData = await request.formData();

  let group: MergeGroup;
  try {
    group = JSON.parse(String(formData.get("group") ?? ""));
  } catch {
    return { error: "Invalid group data." };
  }

  await saveDraftGroup(session.shop, sessionId, group);
  return redirect(`/app/merger/${sessionId}/review`);
};

export default function MergerCompare() {
  const { group: initialGroup, parent, children, fieldDiffs } = useLoaderData<typeof loader>();
  const [group, setGroup] = useState<MergeGroup>(initialGroup);
  const submit = useSubmit();
  const navigation = useNavigation();
  const isSaving = navigation.state !== "idle";

  const members = parent ? [parent, ...children] : children;

  const isPromoted = (fieldKey: string) => group.optionMappings.some((mapping) => mapping.sourceMetafieldKey === fieldKey);
  const isKept = (fieldKey: string) => group.keptMetafieldKeys.includes(fieldKey);

  const promoteToOption = (field: FieldDiff) => {
    if (group.optionMappings.length >= MAX_OPTIONS) return;
    setGroup((prev) => ({
      ...prev,
      keptMetafieldKeys: prev.keptMetafieldKeys.filter((key) => key !== field.key),
      optionMappings: [
        ...prev.optionMappings,
        { name: suggestOptionName(field.label), valuesByProductId: field.valuesByProductId, sourceMetafieldKey: field.key },
      ],
    }));
  };

  const removeOption = (index: number) => {
    setGroup((prev) => ({ ...prev, optionMappings: prev.optionMappings.filter((_, i) => i !== index) }));
  };

  const updateOptionName = (index: number, name: string) => {
    setGroup((prev) => ({
      ...prev,
      optionMappings: prev.optionMappings.map((mapping, i) => (i === index ? { ...mapping, name } : mapping)),
    }));
  };

  const toggleKeepMetafield = (field: FieldDiff) => {
    setGroup((prev) => ({
      ...prev,
      keptMetafieldKeys: prev.keptMetafieldKeys.includes(field.key)
        ? prev.keptMetafieldKeys.filter((key) => key !== field.key)
        : [...prev.keptMetafieldKeys, field.key],
    }));
  };

  const saveAndContinue = () => {
    const formData = new FormData();
    formData.set("group", JSON.stringify(group));
    submit(formData, { method: "post" });
  };

  const lostFields = fieldDiffs.filter((field) => !isPromoted(field.key) && !isKept(field.key));

  return (
    <s-page heading="Build merge group">
      <s-link slot="breadcrumb-actions" href="/app/merger">
        Merger
      </s-link>

      <s-section>
        <StepIndicator current={1}></StepIndicator>
      </s-section>

      <s-section heading="Parent product">
        <s-paragraph color="subdued">
          Every other product&apos;s variants fold into this one — its data, images, and handle survive the merge.
        </s-paragraph>
        {parent ? (
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-thumbnail src={parent.imageUrl ?? undefined} alt={parent.title} size="small"></s-thumbnail>
            <s-text type="strong">{parent.title}</s-text>
          </s-stack>
        ) : (
          <s-banner tone="critical" heading="Parent product not found">
            <s-text>It may have been deleted from the store since this merge was started.</s-text>
          </s-banner>
        )}
      </s-section>

      <s-section heading="Merging in">
        <s-stack direction="block" gap="small">
          {children.map((child) => (
            <s-stack key={child.id} direction="inline" gap="small" alignItems="center">
              <s-thumbnail src={child.imageUrl ?? undefined} alt={child.title} size="small"></s-thumbnail>
              <s-text>{child.title}</s-text>
            </s-stack>
          ))}
        </s-stack>
      </s-section>

      {group.optionMappings.length > 0 ? (
        <s-section heading="Variant options">
          <s-stack direction="block" gap="small">
            {group.optionMappings.map((mapping, index) => (
              <s-box key={mapping.sourceMetafieldKey ?? index} padding="small" borderWidth="base" borderRadius="base">
                <s-stack direction="inline" gap="base" alignItems="center">
                  <s-text-field
                    label="Option name"
                    labelAccessibilityVisibility="exclusive"
                    value={mapping.name}
                    onInput={(event: Event) => updateOptionName(index, (event.currentTarget as HTMLInputElement).value)}
                  ></s-text-field>
                  <s-text color="subdued">
                    {members.map((member) => mapping.valuesByProductId[member.id] || "—").join(" / ")}
                  </s-text>
                  <s-button variant="tertiary" tone="critical" onClick={() => removeOption(index)}>
                    Remove
                  </s-button>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        </s-section>
      ) : null}

      <s-section heading="Fields that differ">
        {fieldDiffs.length === 0 ? (
          <s-text color="subdued">Nothing differs between these products besides what you&apos;d expect.</s-text>
        ) : (
          <s-stack direction="block" gap="small">
            {fieldDiffs.map((field) => {
              const promoted = isPromoted(field.key);
              const kept = isKept(field.key);
              return (
                <s-box key={field.key} padding="small" borderWidth="base" borderRadius="base">
                  <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
                    <s-stack direction="block" gap="small-200">
                      <s-text type="strong">{field.label}</s-text>
                      <s-text color="subdued">
                        {members.map((member) => field.valuesByProductId[member.id] || "—").join(" / ")}
                      </s-text>
                    </s-stack>
                    <s-stack direction="inline" gap="small" alignItems="center">
                      {promoted ? (
                        <s-badge tone="success">Option</s-badge>
                      ) : kept ? (
                        <s-badge tone="info">Kept per variant</s-badge>
                      ) : (
                        <s-badge tone="warning">Will be lost</s-badge>
                      )}
                      <s-button
                        variant="tertiary"
                        disabled={promoted || group.optionMappings.length >= MAX_OPTIONS}
                        onClick={() => promoteToOption(field)}
                      >
                        Make option
                      </s-button>
                      {field.type === "metafield" ? (
                        <s-button variant="tertiary" disabled={promoted} onClick={() => toggleKeepMetafield(field)}>
                          {kept ? "Don't keep" : "Keep per variant"}
                        </s-button>
                      ) : null}
                    </s-stack>
                  </s-stack>
                </s-box>
              );
            })}
          </s-stack>
        )}
      </s-section>

      {lostFields.length > 0 ? (
        <s-section heading="Data that will be lost">
          <s-banner
            tone="warning"
            heading={`${lostFields.length} field${lostFields.length === 1 ? "" : "s"} will fall back to the parent's value`}
          >
            <s-unordered-list>
              {lostFields.map((field) => (
                <s-list-item key={field.key}>{field.label}</s-list-item>
              ))}
            </s-unordered-list>
          </s-banner>
        </s-section>
      ) : null}

      <s-section heading="What happens to the merged-away products">
        <s-select
          label="Default outcome"
          value={group.disposal}
          onChange={(event: Event) =>
            setGroup((prev) => ({ ...prev, disposal: (event.currentTarget as HTMLSelectElement).value as DisposalAction }))
          }
        >
          <s-option value="archive">Archive</s-option>
          <s-option value="draft">Set to draft</s-option>
          <s-option value="delete">Delete permanently</s-option>
        </s-select>
        <s-paragraph color="subdued">
          Archive keeps the product recoverable; delete is permanent and can&apos;t be undone. Applies to every
          merged-in product below unless overridden individually on the review step.
        </s-paragraph>
      </s-section>

      <s-button variant="primary" onClick={saveAndContinue} disabled={isSaving || !parent}>
        Continue to review
      </s-button>
    </s-page>
  );
}
