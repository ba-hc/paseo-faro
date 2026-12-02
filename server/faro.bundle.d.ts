// Types for the prebuilt bundle. No import of ./main here: Paseo would follow it and check the whole source tree again.
import type { PluginServerContext } from "@getpaseo/plugin/server";

declare function contribute(host: PluginServerContext): () => void;
export default contribute;
