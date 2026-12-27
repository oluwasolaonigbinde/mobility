/** A same-site relative path, or null — never a link off this site. */
export function safePagePath(path: string): string | null {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.startsWith("/\\") ||
    /[\u0000-\u001f\u007f?#]/.test(path)
  )
    return null;
  return path;
}
