// The WhatsApp provider: the service that really talks to WhatsApp for one business number. Whatssy is the first one
// (whatssy.ts → createWhatssyProvider); the Meta Cloud API (or any BSP) can be added by implementing this interface.
// The engine above it (24-hour window, stop = silence, limits, rehearsals) never calls a provider SDK directly.
//
// Wire shapes are plain JSON with snake_case fields (documented on each method). Every method takes an optional tenantId
// last, so one provider object can serve several business numbers.
//
// Errors: a method throws. When the service ANSWERED and said no (a template WhatsApp refuses, a closed window), throw
// WaRefused: the engine may then try something else (the welcome tries its next template). Any other error (a timeout, no
// network) means "unknown whether it left": the engine never sends a second message after it.

/** The provider answered, and refused. `status`: its HTTP status (or 0). */
export class WaRefused extends Error {
  readonly status: number;
  constructor(message: string, status = 0) { super(message); this.name = "WaRefused"; this.status = status; }
}

/** A chat of the list, as the provider gives it. */
export type WaRawChat = { phone: string; name?: string | null; unread?: number; window_open?: boolean; last_message?: { from: string; text?: string | null; at: string } | null };
/** A message of a chat. `from` is "you" for the business's own messages; anything else is the contact. */
export type WaRawMessage = { id?: string; wa_message_id?: string; from: string; type?: string; text?: string | null; status?: string | null; source?: string | null; at: string;
  reply_to?: { id?: string; wa_message_id?: string; from?: string; text?: string | null } | null; reactions?: { from?: string; emoji?: string }[] };
export interface WaProvider {
  /** A short name for messages to the admin ("Whatssy", "Meta Cloud API"). */
  readonly name: string;
  /** false = no key / not configured: nothing is sent and the admin sees "not connected". */
  connected(tenantId?: string): boolean;

  /** Newest chats first. Each: { phone, name?, window_open?, last_message?, last_message_at?, unread?, … }. */
  listConversations<T = unknown[]>(args: { limit?: number }, tenantId?: string): Promise<T>;
  /** One chat's messages (array, or { messages }). Each: { id, from: "you" | "customer", text, at/created_at, status?, source?, reply_to?, reactions? … }. */
  getMessages<T = unknown>(args: { phone: string; limit?: number }, tenantId?: string): Promise<T>;
  /** A free-form text. WhatsApp only allows it inside the 24-hour window: the engine checks before calling. */
  sendMessage<T = unknown>(args: { to: string; message: string; reply_to?: string }, tenantId?: string): Promise<T>;
  /** An approved template, at any time. → { id?, wa_message_id? }. More keys travel as they are: `header_media_url` (the public
   *  link of the header's image, video or PDF) is the one the engine uses. */
  sendTemplate<T = unknown>(args: { to: string; template_id: string; variables?: string[]; [more: string]: unknown }, tenantId?: string): Promise<T>;
  /** An emoji reaction to one message ("" removes it). */
  sendReaction<T = unknown>(args: { to: string; message_id: string; emoji: string }, tenantId?: string): Promise<T>;
  /** Templates of the business account. Each: { id, name, language, category, status, message, variables?, buttons?, header?, footer?, … }. */
  listTemplates<T = unknown[]>(args: { status?: string }, tenantId?: string): Promise<T>;
  /** Submits a template for WhatsApp's review. → { id?, status? }. */
  createTemplate<T = unknown>(payload: Record<string, unknown>, tenantId?: string): Promise<T>;
  deleteTemplate(id: string, tenantId?: string): Promise<void>;
  /** Asks WhatsApp again for every template's review status. */
  refreshTemplates(tenantId?: string): Promise<void>;
  /** → { whatsapp?: { connected?, quality? } }: the number's connection and quality rating. */
  getAccount<T = unknown>(tenantId?: string): Promise<T>;
  /** → { status?, error? } of one sent message. */
  getMessageStatus<T = unknown>(args: { id: string }, tenantId?: string): Promise<T>;
  /** Optional: start one of the provider's own flows for a number (the last resort of the welcome). `flow`: which one, when
   *  it isn't the provider's default; `name`: the first name the flow greets. */
  triggerFlow?<T = unknown>(args: { to: string; flow?: string; name?: string; [more: string]: unknown }, tenantId?: string): Promise<T>;
}
