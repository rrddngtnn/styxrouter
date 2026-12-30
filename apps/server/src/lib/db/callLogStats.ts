import * as queries from "./callLogQueries.ts";
import { mainQuery } from "./mainQuery.ts";

export type * from "./callLogQueries.ts";
export const getProviderMetrics = mainQuery(queries.getProviderMetrics);
export const getProviderUsageSince = mainQuery(queries.getProviderUsageSince);
export const getSearchProviderStats = mainQuery(queries.getSearchProviderStats);
export const getRecentSearchLogs = mainQuery(queries.getRecentSearchLogs);
export const getSearchAggregateStats = mainQuery(queries.getSearchAggregateStats);
export const getSearchProviderCounts = mainQuery(queries.getSearchProviderCounts);
export const getFallbackStats = mainQuery(queries.getFallbackStats);
export const getErrorTypeBreakdown = mainQuery(queries.getErrorTypeBreakdown);
