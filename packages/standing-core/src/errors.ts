export const STANDING_ERROR_CODES = [
  "INVALID_INPUT",
  "NO_VERIFIED_AGENT_ID",
  "UNAUTHENTICATED",
  "PAYMENT_REQUIRED",
  "NOT_FOUND",
  "CONFLICT",
  "REPLAY_DETECTED",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  "INVARIANT_VIOLATION",
] as const;

export type StandingErrorCode = (typeof STANDING_ERROR_CODES)[number];

export const ERROR_CODE_TO_HTTP_STATUS: Readonly<Record<StandingErrorCode, number>> = {
  INVALID_INPUT: 400,
  NO_VERIFIED_AGENT_ID: 400,
  UNAUTHENTICATED: 401,
  PAYMENT_REQUIRED: 402,
  NOT_FOUND: 404,
  CONFLICT: 409,
  REPLAY_DETECTED: 409,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  INVARIANT_VIOLATION: 500,
};

export interface StandingErrorPayload {
  error: {
    code: StandingErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export class StandingError extends Error {
  public readonly code: StandingErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  public constructor(
    code: StandingErrorCode,
    message: string,
    details?: Record<string, unknown>,
    statusCode?: number
  ) {
    super(message);
    this.name = "StandingError";
    this.code = code;
    this.statusCode = statusCode ?? ERROR_CODE_TO_HTTP_STATUS[code];
    this.details = details;
  }

  public toJSON(): StandingErrorPayload {
    if (this.details !== undefined) {
      return {
        error: {
          code: this.code,
          message: this.message,
          details: this.details,
        },
      };
    }
    return {
      error: {
        code: this.code,
        message: this.message,
      },
    };
  }
}

export function isStandingError(value: unknown): value is StandingError {
  return value instanceof StandingError;
}

export function assertPrecondition(
  condition: unknown,
  message: string,
  details?: Record<string, unknown>
): asserts condition {
  if (!condition) {
    throw new StandingError("INVALID_INPUT", message, details, 400);
  }
}

export function assertInvariant(
  condition: unknown,
  message: string,
  details?: Record<string, unknown>
): asserts condition {
  if (!condition) {
    throw new StandingError("INVARIANT_VIOLATION", message, details, 500);
  }
}

export function assertPostcondition(
  condition: unknown,
  message: string,
  details?: Record<string, unknown>
): asserts condition {
  if (!condition) {
    throw new StandingError("INVARIANT_VIOLATION", message, details, 500);
  }
}

export function toStandingErrorResponse(err: unknown): {
  statusCode: number;
  body: StandingErrorPayload;
} {
  if (isStandingError(err)) {
    return {
      statusCode: err.statusCode,
      body: err.toJSON(),
    };
  }
  return {
    statusCode: 500,
    body: {
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      },
    },
  };
}
