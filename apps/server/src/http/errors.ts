import { z } from 'zod';

export const errorBody = z.object({ error: z.string(), message: z.string() });
