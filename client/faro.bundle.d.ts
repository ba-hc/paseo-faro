// Types for the prebuilt bundle. No import of ./main here: Paseo would follow it and check the whole source tree again.
import type { PluginClientContext } from "@getpaseo/plugin/client";

declare function contribute(client: PluginClientContext): () => void;
export default contribute;
