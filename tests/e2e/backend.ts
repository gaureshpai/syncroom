import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import {
  createRoomUpdateHandler,
  createRoomUpdateReadinessHandler,
} from "../../lib/room-update-handler";

const now = "2026-10-01T00:00:00Z";
const aliceId = "11111111-1111-4111-8111-111111111111";
function identity(email = "alice@example.com") {
  return {
    id: email.startsWith("bob")
      ? "22222222-2222-4222-8222-222222222222"
      : aliceId,
    email,
    aud: "authenticated",
    role: "authenticated",
    app_metadata: { provider: "email" },
    user_metadata: {},
    identities: [],
    email_confirmed_at: now,
    created_at: now,
    updated_at: now,
  };
}
function session(user: ReturnType<typeof identity>) {
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      exp: Math.floor(Date.now() / 1000) + 3600,
      role: "authenticated",
    }),
  ).toString("base64url");
  return {
    access_token: `${Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url")}.${payload}.signature`,
    refresh_token: "test-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    user,
  };
}
export function backend() {
  const rooms = new Map<
    string,
    { title: string; password: string; owner: string }
  >();
  const updates: {
    sequence: number;
    state: string;
    room: string;
    id: string;
  }[] = [];
  const editEvents: { room: string; words: string }[] = [];
  const failures: {
    readinessAvailable: boolean;
    readinessRequests: number;
    renames: number;
    startedRenames: number;
    writes: number;
    passwordUpdates: number;
    callbackExchanges: number;
    logoutRequests: number;
    startedWrites: number;
    editEvents: number;
    startedEditEvents: number;
    delayEditEvent?: () => Promise<void>;
    delayWrite?: () => Promise<void>;
    delayRename?: () => Promise<void>;
    delaySnapshot?: () => Promise<void>;
  } = {
    readinessAvailable: true,
    readinessRequests: 0,
    renames: 0,
    startedRenames: 0,
    writes: 0,
    passwordUpdates: 0,
    callbackExchanges: 0,
    logoutRequests: 0,
    startedWrites: 0,
    editEvents: 0,
    startedEditEvents: 0,
  };
  const sockets = new Map<WebSocketRoute, string>();
  async function attach(page: Page) {
    let user = identity();
    // Run the real trusted handler with simulated Auth/SQL services. Browser
    // collaboration exercises the server boundary rather than bypassing it.
    const dependencies = {
      url: "http://127.0.0.1:54321",
      serviceKey: "test-server-key",
      fetch: (async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/auth/v1/user") return Response.json(user);
        const body = JSON.parse(String(init?.body));
        if (body.p_user_id !== user.id || !rooms.has(body.p_room))
          return Response.json(
            { message: "Membership denied" },
            { status: 403 },
          );
        if (url.pathname === "/rest/v1/rpc/check_room_append") {
          failures.readinessRequests++;
          return Response.json(failures.readinessAvailable);
        }
        failures.startedWrites++;
        if (failures.delayWrite) await failures.delayWrite();
        if (failures.writes > 0) {
          failures.writes--;
          return Response.json(
            { message: "Persistence temporarily unavailable" },
            { status: 500 },
          );
        }
        const existing = updates.find((row) => row.id === body.p_id);
        if (
          existing &&
          (existing.room !== body.p_room || existing.state !== body.p_state)
        )
          return Response.json(
            { message: "Conflicting update" },
            { status: 409 },
          );
        if (!existing)
          updates.push({
            sequence: updates.length + 1,
            id: body.p_id,
            room: body.p_room,
            state: body.p_state,
          });
        return Response.json(null);
      }) as typeof fetch,
    };
    const append = createRoomUpdateHandler(dependencies);
    const readiness = createRoomUpdateReadinessHandler(dependencies);
    await page.route("**/api/rooms/*/updates", async (route) => {
      const incoming = route.request();
      const room = new URL(incoming.url()).pathname.split("/")[3];
      const response = await (incoming.method() === "GET" ? readiness : append)(
        new Request(incoming.url(), {
          method: incoming.method(),
          headers: incoming.headers(),
          body: incoming.postData(),
        }),
        room,
      );
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    });
    await page.route("http://127.0.0.1:54321/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const cors = {
        "Access-Control-Allow-Origin": new URL(page.url()).origin,
        "Access-Control-Allow-Methods":
          "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          request.headers()["access-control-request-headers"] ??
          "apikey, authorization, content-type, x-client-info, x-supabase-api-version",
        "Access-Control-Allow-Credentials": "true",
        Vary: "Origin, Access-Control-Request-Headers",
      };
      if (request.method() === "OPTIONS")
        return route.fulfill({ status: 204, headers: cors });
      const body = request.postDataJSON() ?? {};
      const reply = (data: unknown, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(data),
          headers: cors,
        });
      if (url.pathname === "/auth/v1/token") {
        if (
          url.searchParams.get("grant_type") === "pkce" &&
          failures.callbackExchanges > 0
        ) {
          failures.callbackExchanges--;
          return reply(
            {
              error: "invalid_grant",
              error_description: "Authentication code expired",
            },
            400,
          );
        }
        user = identity(body.email ?? user.email);
        return reply(session(user));
      }
      if (url.pathname === "/auth/v1/user") {
        if (request.method() === "PUT") {
          failures.passwordUpdates++;
        }
        return reply(user);
      }
      if (url.pathname === "/auth/v1/logout") {
        failures.logoutRequests++;
        return reply({});
      }
      if (url.pathname === "/auth/v1/recover") return reply({});
      if (url.pathname.includes("/rpc/create_room")) {
        rooms.set(body.p_room_id, {
          title: body.p_title,
          password: body.p_password,
          owner: user.id,
        });
        return reply({
          id: body.p_room_id,
          title: body.p_title,
          role: "owner",
        });
      }
      if (url.pathname.includes("/rpc/join_room")) {
        const room = rooms.get(body.p_room_id);
        if (!room || room.password !== body.p_password)
          return reply(
            { code: "P0001", message: "Room code or password is incorrect" },
            400,
          );
        return reply({ id: body.p_room_id, title: room.title, role: "member" });
      }
      if (url.pathname.includes("/rpc/accept_room_invite")) {
        rooms.set("abcdefgh", {
          title: "Invited notes",
          password: "password123",
          owner: aliceId,
        });
        return reply({
          id: "abcdefgh",
          title: "Invited notes",
          role: "member",
        });
      }
      if (url.pathname.includes("/rpc/get_room_snapshot")) {
        if (failures.delaySnapshot) await failures.delaySnapshot();
        const room = rooms.get(body.p_room_id);
        return reply({
          id: body.p_room_id,
          title: room?.title ?? "Notes",
          role: room?.owner === user.id ? "owner" : "member",
          members: [
            {
              id: user.id,
              email: user.email,
              role: room?.owner === user.id ? "owner" : "member",
              joined_at: now,
            },
          ],
          changelog: [],
        });
      }
      if (url.pathname.includes("/rpc/append_room_update")) {
        return reply({ message: "Direct browser appends are forbidden" }, 403);
      }
      if (url.pathname.includes("/rpc/record_room_event")) {
        if (body.p_action === "document_edited") {
          failures.startedEditEvents++;
          if (failures.delayEditEvent) await failures.delayEditEvent();
          if (failures.editEvents > 0) {
            failures.editEvents--;
            return reply({ message: "Activity temporarily unavailable" }, 500);
          }
          editEvents.push({
            room: body.p_room_id,
            words: body.p_details.words,
          });
        }
        if (body.p_action === "room_renamed") {
          failures.startedRenames++;
          if (failures.delayRename) {
            await failures.delayRename();
          } else if (failures.renames > 0) {
            failures.renames--;
            return reply({ message: "Rename temporarily unavailable" }, 400);
          }
          const room = rooms.get(body.p_room_id);
          if (room) room.title = body.p_details.title;
        }
        return reply(null);
      }
      if (url.pathname === "/rest/v1/yjs_documents") return reply(null);
      if (url.pathname === "/rest/v1/yjs_updates") {
        const room = url.searchParams.get("room")?.replace(/^eq\./, "");
        const cursor = Number(
          url.searchParams.get("sequence")?.replace(/^gt\./, "") ?? 0,
        );
        return reply(
          updates
            .filter((row) => row.room === room && row.sequence > cursor)
            .slice(0, 500),
        );
      }
      return reply(
        { message: `Unexpected test backend request: ${url.pathname}` },
        500,
      );
    });
    await page.routeWebSocket("ws://127.0.0.1:54321/**", (socket) => {
      socket.onMessage((message) => {
        let joinRef: string | null,
          ref: string | null,
          topic: string,
          event: string,
          payload: Record<string, unknown>;
        if (typeof message === "string")
          [joinRef, ref, topic, event, payload] = JSON.parse(message);
        else {
          // realtime-js encodes outgoing user broadcasts as kind 3 binary frames.
          const lengths = [
            message[1],
            message[2],
            message[3],
            message[4],
            message[5],
          ];
          let offset = 7;
          const parts = lengths.map((length) => {
            const part = message.subarray(offset, offset + length).toString();
            offset += length;
            return part;
          });
          [joinRef, ref, topic] = parts;
          event = "broadcast";
          payload = {
            type: "broadcast",
            event: parts[3],
            payload: JSON.parse(message.subarray(offset).toString()),
          };
        }
        if (event === "phx_join") {
          expect((payload.config as { private: boolean }).private).toBe(true);
          expect(topic).toMatch(/^realtime:room:[a-z0-9]{8}$/);
          sockets.set(socket, topic);
          socket.send(
            JSON.stringify([
              joinRef,
              ref,
              topic,
              "phx_reply",
              { status: "ok", response: { postgres_changes: [] } },
            ]),
          );
        } else if (event === "heartbeat" || event === "phx_leave") {
          socket.send(
            JSON.stringify([
              joinRef,
              ref,
              topic,
              "phx_reply",
              { status: "ok", response: {} },
            ]),
          );
          if (event === "phx_leave") sockets.delete(socket);
        } else if (event === "broadcast") {
          for (const [peer, peerTopic] of sockets)
            if (peer !== socket && peerTopic === topic)
              peer.send(
                JSON.stringify([null, null, topic, "broadcast", payload]),
              );
        }
      });
      socket.onClose(() => sockets.delete(socket));
    });
  }
  return { attach, rooms, updates, failures, editEvents };
}
export async function signIn(page: Page, email = "alice@example.com") {
  await page.goto("/");
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
}
