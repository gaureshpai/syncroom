export type Room = { id: string; title: string; role: "owner" | "member" };
export type Member = {
  id: string;
  email: string;
  role: string;
  joined_at: string;
};
export type Change = {
  id: string;
  action: string;
  email: string;
  details: Record<string, string>;
  created_at: string;
};
export type Snapshot = Room & { members: Member[]; changelog: Change[] };
