// Who the business's contacts are. The engine knows WhatsApp; the host knows its customers. Three questions:
//   list()  → everyone the business may write to, with the facts audiences and automations filter on;
//   cards() → the name / email / photo shown beside a chat, for a few numbers;
//   view()  → what the business knows about one number: the side panel of a chat, and the AI's context (optional).
// postgresContacts() (postgres.ts) answers them from the wa_people table; most hosts write their own from their users table.
import type { ContactRecord } from "./waAudience";
import type { ContactView } from "./contactContext";
import type { WaMerchant } from "./whatssy";
import type { MoveDef } from "../core/agentRules.ts";

/** The card of a chat's number. (`WaMerchant` is its first name in the code; the same shape.) */
export type WaContactCard = WaMerchant;

export interface WaContacts {
  list(tenantId?: string): Promise<ContactRecord[]>;
  /** Keyed by the number in digits (no +). Numbers the business doesn't know are simply absent. */
  cards(phones: string[], tenantId?: string): Promise<Map<string, WaContactCard>>;
  /** The "next steps" a contact can be at (connect a channel, add a product…): reply rules can be tied to one, and view()
   *  says which one a contact is at. Optional: with none, that part of the screens is hidden. */
  moves?: readonly MoveDef[];
  view?(phone: string, card: WaContactCard | null, tenantId?: string): Promise<ContactView | null>;
}
