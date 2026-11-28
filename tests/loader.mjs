export async function resolve(spec, ctx, next) {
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
