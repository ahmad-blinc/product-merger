import type { LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { getMergeSession } from "../lib/mergeSession.server";
import StepIndicator from "../components/StepIndicator";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const sessionId = params.sessionId!;

  const mergeSession = await getMergeSession(session.shop, sessionId);
  if (!mergeSession) throw redirect("/app/merger");

  const group = mergeSession.draftGroup;
  if (!group) throw redirect("/app/merger");

  return {
    sessionId: mergeSession.id,
    optionCount: group.optionMappings.length,
    keptMetafieldCount: group.keptMetafieldKeys.length,
    childCount: group.childProductIds.length,
    disposal: group.disposal,
  };
};

export default function MergerReview() {
  const { sessionId, optionCount, keptMetafieldCount, childCount, disposal } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Review & merge">
      <s-link slot="breadcrumb-actions" href={`/app/merger/${sessionId}`}>
        Back
      </s-link>

      <s-section>
        <StepIndicator current={2}></StepIndicator>
      </s-section>

      <s-section heading="Summary">
        <s-unordered-list>
          <s-list-item>
            {childCount} product{childCount === 1 ? "" : "s"} merging in as variant options
          </s-list-item>
          <s-list-item>{optionCount} variant option(s) configured</s-list-item>
          <s-list-item>{keptMetafieldCount} metafield(s) kept per variant</s-list-item>
          <s-list-item>Merged-away products default to: {disposal}</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section heading="Coming next">
        <s-paragraph color="subdued">
          Executing the merge (creating the variant product via Shopify&apos;s API) and applying the
          archive/draft/delete disposal to each merged-in product lives here next.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
