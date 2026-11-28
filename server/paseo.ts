// Paseo hands plugins only its own SDK at install, so the API type comes from there.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

export type PaseoApi = PluginHandlerContext["paseo"];
