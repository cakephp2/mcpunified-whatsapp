// Server entry (Node only). Never import this from a client component.
export * from "./host";
export * from "./provider";
export * from "./contacts";
export * from "./backend";
export { createEngineBackend, tickWa, startWaTicker, onInbound } from "./engine";
export { createWaHandlers, needsStepUp, type WaHandlersOptions } from "./handlers";
export { createWhatssyProvider } from "./whatssy";
export { createPostgresDatabase, applySchema, schemaSql, postgresContacts, postgresStorage, fsStorage, type PostgresOptions } from "./postgres";
export { hostFromEnv } from "./env";
export { sendWelcome, markStopped, unmarkStopped, isStopped, type WaWelcomeConfig, type WaChat, type WaMessage, type WaTemplate } from "./chats";
export { sendNotice } from "./notices";
export type { ContactRecord } from "./waAudience";
export type { ContactView, ContactFact, ContactEvent, ContactMove } from "./contactContext";
export type * from "./waMarketing";

import type { WaHost } from "./host";
import { createEngineBackend } from "./engine";
import { createWaHandlers } from "./handlers";
/** The short way: the engine + its handlers for one host. `export const { GET, POST } = createWa(host).handlers` */
export function createWa(host: WaHost) {
  const backend = createEngineBackend(host);
  return { backend, handlers: createWaHandlers({ backend, auth: host.auth, audit: host.audit, rateLimit: host.rateLimit }) };
}

// Types and pure helpers a custom backend needs.
export type { WaMerchant, WaReaction } from "./chats";
export type { AiSettings, AiTest } from "./whatsappAi";
export { AI_LEFT } from "./whatsappAi";
export type { WelcomeChoice } from "./waWelcome";
export type { SavedMedia } from "./waAgents";
export type { VoiceVideo } from "./waVoiceVideo";
export type { AudienceMeta, AudienceResult, Rates, Cost, SamplePerson } from "./waAudience";
export { cleanRates, estimateCost, samplePerson } from "./waAudience";
export { pickTemplate, siblingsOf } from "./waMarketing";
export { defaultInstructions, fixedRulesText, customInstructions, readableInstructions } from "./waAiText";
