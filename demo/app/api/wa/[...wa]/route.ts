// The whole integration on the server side: the package's handlers on a backend.
// Here the backend is an in-memory mock (lib/mockBackend.ts). In a real app:
//   import { createWa, hostFromEnv, createPostgresDatabase, postgresContacts, postgresStorage } from "mcpunified-whatsapp/server";
//   export const { GET, POST } = createWa(hostFromEnv({ db, storage, contacts, auth, brand: { name: "Northwind" } })).handlers;
import { createWaHandlers } from "mcpunified-whatsapp/server";
import { mockBackend } from "@/lib/mockBackend";

export const dynamic = "force-dynamic";

// Demo auth: everyone is the admin, and the second factor is asked once per browser (a cookie). Never do this in a real app.
const handlers = createWaHandlers({
  backend: mockBackend,
  auth: {
    admin: async () => ({ id: "admin-1", email: "admin@example.com" }),
    stepUp: async (req) => (/(^|;\s*)wa_demo_stepup=1/.test(req.headers.get("cookie") ?? "") ? null
      : Response.json({ stepUp: true }, { status: 428, headers: { "set-cookie": "wa_demo_stepup=1; Path=/; Max-Age=86400; SameSite=Lax" } })),
  },
});
export const GET = handlers.GET;
export const POST = handlers.POST;
