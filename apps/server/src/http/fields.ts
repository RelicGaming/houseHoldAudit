/** Request fields that many routes share (ADR-006: integer cents, ISO calendar dates). */
import { z } from 'zod';
import { isIsoDate } from '@hha/shared';

export const idParams = z.object({ id: z.uuid() });
export const centsField = z.number().int();
export const dateField = z.string().refine(isIsoDate, 'Use a real date as YYYY-MM-DD.');
export const nameField = z.string().trim().min(1).max(100);
