import { NextFunction, Request, RequestHandler, Response } from 'express';

/** Express 4 ignores rejected promises from handlers; this forwards them to the error handler instead of leaving the request hanging. */
export function asyncRoute<Req extends Request = Request>(
  handler: (req: Req, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    handler(req as Req, res, next).catch(next);
  };
}
