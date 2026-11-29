/**
 * A folder name from a project name: lower case, ASCII, dashes, at most 60 characters. Home shows
 * it as a preview and the daemon creates the folder with it, so both must be this one function.
 */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
}
