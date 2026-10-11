import type { SupabaseClient } from "@supabase/supabase-js";
import type { Room, Snapshot } from "./types";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid room response");
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  if (typeof value !== "string" || !value)
    throw new Error("Invalid room response");
  return value;
}
function role(value: unknown): "owner" | "member" {
  if (value !== "owner" && value !== "member")
    throw new Error("Invalid room role");
  return value;
}
function date(value: unknown): string {
  const result = string(value);
  if (!Number.isFinite(Date.parse(result)))
    throw new Error("Invalid room timestamp");
  return result;
}
function changelogDetails(value: unknown): Record<string, unknown> {
  // Older record_room_event versions accepted any JSON value. Preserve the
  // event while treating legacy non-object details as absent display metadata.
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
export function parseRoom(value: unknown): Room {
  const row = object(value);
  return { id: string(row.id), title: string(row.title), role: role(row.role) };
}
export function parseSnapshot(value: unknown): Snapshot {
  const row = object(value);
  if (!Array.isArray(row.members) || !Array.isArray(row.changelog))
    throw new Error("Invalid room snapshot");
  return {
    ...parseRoom(row),
    members: row.members.map((value: unknown) => {
      const member = object(value);
      return {
        id: string(member.id),
        email: string(member.email),
        role: role(member.role),
        joined_at: date(member.joined_at),
      };
    }),
    changelog: row.changelog.map((value: unknown) => {
      const entry = object(value);
      return {
        id: string(entry.id),
        email: string(entry.email),
        action: string(entry.action),
        details: changelogDetails(entry.details),
        created_at: date(entry.created_at),
      };
    }),
  };
}

export class RoomApi {
  constructor(private client: SupabaseClient) {}
  async snapshot(roomId: string, signal?: AbortSignal): Promise<Snapshot> {
    const request = this.client.rpc("get_room_snapshot", { p_room_id: roomId });
    const { data, error } = await (signal
      ? request.abortSignal(signal)
      : request);
    if (error) throw new Error(error.message);
    return parseSnapshot(data);
  }
  async create(id: string, title: string, password: string) {
    const { data, error } = await this.client.rpc("create_room", {
      p_room_id: id,
      p_title: title.trim(),
      p_password: password,
    });
    if (error) throw new Error(error.message);
    return parseRoom(data);
  }
  async join(id: string, password: string) {
    const { data, error } = await this.client.rpc("join_room", {
      p_room_id: id.trim().toLowerCase(),
      p_password: password,
    });
    if (error) throw new Error(error.message);
    return parseRoom(data);
  }
  async acceptInvite(token: string) {
    const { data, error } = await this.client.rpc("accept_room_invite", {
      p_token: token,
    });
    if (error) throw new Error(error.message);
    return parseRoom(data);
  }
  async record(
    roomId: string,
    action: "document_edited" | "room_renamed",
    details: Record<string, string>,
  ) {
    const { error } = await this.client.rpc("record_room_event", {
      p_room_id: roomId,
      p_action: action,
      p_details: details,
    });
    if (error) throw new Error(error.message);
  }
}
export function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "The request failed. Please try again.";
}
