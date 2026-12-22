export type CitatorErrorCode = "unsupported" | "too_large" | "unreadable" | "outside_root" | "not_found" | "invalid";

/** An expected, user-facing failure (bad path, unsupported file, corrupt state...). */
export class CitatorError extends Error {
  readonly code: CitatorErrorCode;
  constructor(code: CitatorErrorCode, message: string) {
    super(message);
    this.name = "CitatorError";
    this.code = code;
  }
}
