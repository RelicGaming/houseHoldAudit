import type { FastifyReply } from 'fastify';
import { z } from 'zod';

export const errorBody = z.object({ error: z.string(), message: z.string() });

/** Thrown inside a transaction to roll it back and answer with an error. */
export class Refused extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const refuse = (err: unknown, reply: FastifyReply) => {
  if (!(err instanceof Refused)) throw err;
  return reply.code(err.status).send({ error: err.code, message: err.message });
};

/** The answers any route that changes a record may give instead of success. */
export const refusals = { 400: errorBody, 404: errorBody, 409: errorBody };
