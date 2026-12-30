import * as queries from "./conversationQueries.ts";
import { mainQuery } from "./mainQuery.ts";

export type * from "./conversationQueries.ts";
export const createAgenticConversation = mainQuery(queries.createAgenticConversation);
export const findAgenticConversationsByFingerprint = mainQuery(queries.findAgenticConversationsByFingerprint);
export const updateAgenticConversation = mainQuery(queries.updateAgenticConversation);
export const getConversationTurnIndex = mainQuery(queries.getConversationTurnIndex);
export const insertConversationTurnNodes = mainQuery(queries.insertConversationTurnNodes);
export const getConversationTurnPage = mainQuery(queries.getConversationTurnPage);
export const resolveCallLogIdsByCorrelationIds = mainQuery(queries.resolveCallLogIdsByCorrelationIds);
export const touchOrCreateExternalConversation = mainQuery(queries.touchOrCreateExternalConversation);
export const listMultiTurnConversations = mainQuery(queries.listMultiTurnConversations);
