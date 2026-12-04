/**
 * The interface-language pack the daemon serves. Spanish is ~320 KB of strings; keeping it out
 * of the client bundle lets an English window pay nothing for it, and a Spanish one fetch it once
 * per host. The version is a short content hash so a client can cache without a second request.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export type I18nLang = "en" | "es";

export type I18nPack = {
  lang: "es";
  version: string;
  strings: Record<string, string>;
};

export const i18nPack = defineRpc({
  name: "faro.i18n.pack",
  input: z.object({ lang: z.literal("es") }),
  output: z.object({
    lang: z.literal("es"),
    version: z.string().min(1).max(64),
    strings: z.record(z.string(), z.string()),
  }),
});
