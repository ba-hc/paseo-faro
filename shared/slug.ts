/**
 * A folder name from a project name: lower case, ASCII, dashes, at most 60 characters. Home shows
 * it as a preview and the daemon creates the folder with it, so both must be this one function.
 */

/** Names Windows refuses for a file or folder, with or without an extension ("con.txt" too). */
const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

export function slugify(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
  // "aux" works on macOS and Linux but fails in mkdir on Windows with a cryptic error.
  return RESERVED.test(slug) ? `${slug.split(".")[0]}-project` : slug;
}
