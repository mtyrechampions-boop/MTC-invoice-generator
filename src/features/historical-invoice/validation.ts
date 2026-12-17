import { z } from 'zod';
import { objectId, dateOnly } from '@/lib/validation';

const moneyValueSchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === 'number') {
      if (!Number.isFinite(val) || val < 0) {
        throw new Error('Amount must be a non-negative number.');
      }
      return Math.round(val * 100);
    }
    const clean = val.trim().replace(/[£$€,\s]/g, '');
    if (clean === '') return null;
    const parsed = Number(clean);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error('Enter a valid non-negative amount.');
    }
    return Math.round(parsed * 100);
  });

export const historicalInvoiceUpdateSchema = z
  .object({
    invoiceNumber: z
      .union([z.string().trim().max(64), z.null()])
      .optional()
      .transform((v) => (v === undefined ? undefined : v ? v : null)),
    invoiceDate: z
      .union([dateOnly, z.null(), z.literal('')])
      .optional()
      .transform((v) => {
        if (v === undefined) return undefined;
        if (v === null || v === '') return null;
        return new Date(`${v}T00:00:00.000Z`);
      }),
    customerName: z.string().trim().max(200).optional(),
    customerEmail: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
        message: 'Enter a valid e-mail address.',
      })
      .optional(),
    customerAddress: z.string().trim().max(600).optional(),
    vehicleRegistration: z
      .string()
      .trim()
      .toUpperCase()
      .max(30)
      .optional(),
    vehicleModel: z.string().trim().max(140).optional(),
    description: z.string().trim().max(2000).optional(),
    totalAmount: moneyValueSchema,
    amountPaid: moneyValueSchema,
    balanceDue: moneyValueSchema,
    currency: z.string().trim().toUpperCase().min(3).max(8).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

export const historicalInvoiceImportSchema = z.object({
  ids: z.array(objectId).min(1, 'Select at least one uploaded invoice to import.').max(100),
  confirmDuplicates: z.array(objectId).max(100).optional().default([]),
});

export const historicalInvoiceQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  payment: z.enum(['all', 'paid', 'partially-paid', 'outstanding']).default('all'),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  sort: z.enum(['invoiceDate', 'uploadedAt']).default('uploadedAt'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});
