export function initials(email: string) {
  return email
    .split("@")[0]
    .split(/[._-]/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
export function displayName(email: string) {
  return email.split("@")[0].replace(/[._-]/g, " ");
}
export function makeCode(length: number) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    (value) => alphabet[value % alphabet.length],
  ).join("");
}
export function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
