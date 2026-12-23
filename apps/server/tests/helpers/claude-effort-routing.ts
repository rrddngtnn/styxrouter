import { getModelInfo } from "../../src/sse/services/model.ts";

export const getModelInfoForRouting = async (id: string) => (await getModelInfo(id)) as Record<string, any>;
