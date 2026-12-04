/** The Spanish interface pack: the client asks once per host, then caches it by version. */
import { i18nPack } from "../../shared/i18n-contract";
import { esPack } from "../i18n-pack";
import type { FaroContext } from "../plugin/context";

export function registerI18nRpc(ctx: FaroContext): void {
  ctx.server.handle(i18nPack, async () => esPack());
}
