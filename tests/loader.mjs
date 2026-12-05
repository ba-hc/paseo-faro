// react-native can't load in Node; client modules under test only need Platform and Linking.
const REACT_NATIVE_STUB =
  "data:text/javascript," +
  encodeURIComponent(
    'export const Platform = { OS: globalThis.__faroPlatform ?? "web" };\n' +
      "export const Linking = { openURL: async () => undefined };\n" +
      "export const Dimensions = { get: () => ({ width: 1280, height: 800, scale: 1, fontScale: 1 }) };\n",
  );

export async function resolve(spec, ctx, next) {
  if (spec === "react-native") return { url: REACT_NATIVE_STUB, shortCircuit: true };
  try {
    return await next(spec, ctx);
  } catch (error) {
    if (!spec.startsWith(".")) throw error;
    for (const ext of [".ts", ".tsx"]) {
      try { return await next(spec + ext, ctx); } catch {}
    }
    throw error;
  }
}
