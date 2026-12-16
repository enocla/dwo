// Every error the API reports to clients. Anything else becomes a 500 internal_error.
export class ApiError extends Error {
  code: string
  status: number
  retryAfter?: number

  constructor(code: string, status: number, message?: string, retryAfter?: number) {
    super(message || code)
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

export const badRequest = (message: string) => new ApiError('invalid_request', 400, message)
