export type Room = { id: string; title: string; role: "owner" | "member" };
export type Member = {
  id: string;
  email: string;
  role: "owner" | "member";
  joined_at: string;
};
export type Change = {
  id: string;
  action: string;
  email: string;
  details: Record<string, unknown>;
  created_at: string;
};
export type Snapshot = Room & { members: Member[]; changelog: Change[] };
