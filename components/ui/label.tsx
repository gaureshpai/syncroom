import type { LabelHTMLAttributes } from "react";

export function Label({
  className = "",
  ...props
}: LabelHTMLAttributes<HTMLLabelElement>) {
  // biome-ignore lint/a11y/noLabelWithoutControl: Call sites provide htmlFor.
  return <label className={`ui-label ${className}`} {...props} />;
}
