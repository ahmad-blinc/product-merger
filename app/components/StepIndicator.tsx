const STEPS = ["Pick products", "Compare & assign", "Review & merge"];

export default function StepIndicator({ current }: { current: number }) {
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      {STEPS.map((step, index) => (
        <s-stack key={step} direction="inline" gap="small-200" alignItems="center">
          <s-badge tone={index === current ? "info" : "neutral"}>{`${index + 1}. ${step}`}</s-badge>
          {index < STEPS.length - 1 ? <s-text color="subdued">{"→"}</s-text> : null}
        </s-stack>
      ))}
    </s-stack>
  );
}
