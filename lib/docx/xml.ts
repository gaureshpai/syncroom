// Word writes these parts with fixed prefixes, but other apps may not, and the
// strict variant uses other namespaces. Compare local names only.
export function attr(el: Element | null | undefined, name: string) {
  if (!el) return null;
  const value = el.getAttribute("w:" + name) ?? el.getAttribute(name);
  if (value !== null) return value;
  for (const item of el.attributes)
    if (item.localName === name) return item.value;
  return null;
}
export function child(el: Element | null | undefined, name: string) {
  for (let c = el?.firstElementChild; c; c = c.nextElementSibling)
    if (c.localName === name) return c;
}
export const all = (el: Element | Document, name: string) =>
  Array.from(el.getElementsByTagNameNS("*", name));
/** A yes or no property. Present without a value means yes. */
export function on(el: Element | undefined) {
  if (!el) return;
  const value = attr(el, "val");
  return !(value === "0" || value === "false" || value === "off");
}
