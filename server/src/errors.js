export class Refused extends Error {
  constructor(status, code, detail = code) {
    super(detail);
    this.status = status;
    this.code = code;
  }
}

export const reject = (detail) => new Refused(403, 'rejected', detail);
export const badRequest = (detail) => new Refused(400, 'bad_request', detail);
export const expired = (detail) => new Refused(401, 'expired', detail);
export const offline = (detail) => new Refused(503, 'unavailable', detail);
