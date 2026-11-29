import { isUuidParam } from "@web/lib/api/route-params";

export class InvalidPathParamError extends Error {
  constructor() {
    super("A path id was not a valid id");
    this.name = "InvalidPathParamError";
  }
}

/** Every path segment the driver API takes is a backend UUID; anything else is refused before a URL is built. */
export function assertUuidPathParams(path: Readonly<Record<string, unknown>> | undefined): void {
  for (const value of Object.values(path ?? {})) {
    if (typeof value !== "string" || !isUuidParam(value)) throw new InvalidPathParamError();
  }
}
