type Environment = Record<string, string | undefined>;

export type Operator = {
  name: string;
  /** An email address or an https page. */
  contact: string;
  hosting: string;
  retention: string;
  deletion: string;
};

/** Facts only the person running the site can state. All or nothing, so a
 * public notice never appears with a gap in it. */
export function operator(env: Environment = process.env): Operator | null {
  const read = (key: string) => env["SYNCROOM_OPERATOR_" + key]?.trim() ?? "";
  const facts = {
    name: read("NAME"),
    contact: read("CONTACT"),
    hosting: read("HOSTING"),
    retention: read("RETENTION"),
    deletion: read("DELETION"),
  };
  if (Object.values(facts).some((fact) => !fact)) return null;
  const { contact } = facts;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) && !isPage(contact))
    return null;
  return facts;
}

const isPage = (value: string) =>
  URL.canParse(value) && new URL(value).protocol === "https:";

export function contactLink({ contact }: Operator) {
  return isPage(contact) ? contact : "mailto:" + contact;
}

/** The public site shows its notices once the operator has completed them.
 * Elsewhere they stay visible as drafts. */
export function noticesAvailable(env: Environment = process.env) {
  return !env.VERCEL || operator(env) !== null;
}
