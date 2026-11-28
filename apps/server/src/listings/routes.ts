/** Houses the household is thinking of buying. Any member may add and change them. */
import { createHash } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  BODY_CORP_PERIODS,
  LISTING_STATUSES,
  priceFromText,
  type BodyCorpPeriod,
  type ListingStatus,
} from '@hha/shared';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { listings } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, idParams } from '../http/fields.js';

type Row = typeof listings.$inferSelect;

const text = (max: number) => z.string().trim().max(max);
const count = (max: number) => z.number().int().min(0).max(max).nullable();
/** A web address, without its #fragment, so one listing has one address. Or nothing. */
const webAddress = z.union([
  z.literal(''),
  z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .transform((url) => url.split('#')[0]!),
]);

const editable = {
  url: webAddress,
  address: z.string().trim().min(1).max(300),
  priceText: text(200),
  priceCents: centsField.nonnegative().nullable(),
  bedrooms: count(100),
  bathrooms: count(100),
  carSpaces: count(100),
  landSizeM2: count(100_000_000),
  propertyType: text(100),
  description: text(20_000),
  features: z.array(text(200)).max(100),
  photos: z.array(z.url({ protocol: /^https$/ }).max(2000)).max(60),
  agent: text(300),
  inspections: text(1000),
  status: z.enum(LISTING_STATUSES),
  bodyCorpCents: centsField.nonnegative().nullable(),
  bodyCorpPeriod: z.enum(Object.keys(BODY_CORP_PERIODS) as [BodyCorpPeriod, ...BodyCorpPeriod[]]),
  bodyCorpText: text(500),
};

const listing = z.object({
  id: z.string(),
  ...editable,
  url: z.string(),
  photos: z.array(z.string()),
  createdAt: z.string(),
});

/** One listing in full, with the words of the page it was imported from. */
const fullListing = listing.extend({ pageText: z.string() });

const view = (row: Row): z.infer<typeof fullListing> => ({
  ...row,
  status: row.status as ListingStatus,
  bodyCorpPeriod: row.bodyCorpPeriod as BodyCorpPeriod,
  createdAt: row.createdAt.toISOString(),
});

const recorded = (row: Row): Recorded => ({
  url: row.url,
  address: row.address,
  price_text: row.priceText,
  price_cents: row.priceCents,
  bedrooms: row.bedrooms,
  bathrooms: row.bathrooms,
  car_spaces: row.carSpaces,
  land_size_m2: row.landSizeM2,
  property_type: row.propertyType,
  description: row.description,
  features: row.features,
  photos: row.photos,
  agent: row.agent,
  inspections: row.inspections,
  status: row.status,
  body_corp_cents: row.bodyCorpCents,
  body_corp_period: row.bodyCorpPeriod,
  body_corp_text: row.bodyCorpText,
});

async function find(db: Db | Tx, id: string): Promise<Row> {
  const [row] = await db.select().from(listings).where(eq(listings.id, id));
  if (!row) throw new Refused(404, 'not_found', 'No such listing.');
  return row;
}

async function checkNew(tx: Tx, url: string) {
  if (!url) return;
  const [same] = await tx.select().from(listings).where(eq(listings.url, url));
  if (same) {
    throw new Refused(409, 'already_saved', `That listing is already saved: ${same.address}.`);
  }
}

export const listingRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const one = z.object({ listing: fullListing });

  app.get(
    '/api/v1/listings',
    { schema: { response: { 200: z.object({ listings: z.array(listing) }) } } },
    async () => {
      const rows = await db.select().from(listings).orderBy(desc(listings.id));
      return { listings: rows.map(view) };
    },
  );

  app.get(
    '/api/v1/listings/:id',
    { schema: { params: idParams, response: { 200: one, ...refusals } } },
    async (req, reply) => {
      try {
        return { listing: view(await find(db, req.params.id)) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/listings',
    {
      schema: {
        body: z.object({
          url: editable.url.default(''),
          address: editable.address,
          priceText: editable.priceText.default(''),
          priceCents: editable.priceCents.optional(),
          bedrooms: editable.bedrooms.default(null),
          bathrooms: editable.bathrooms.default(null),
          carSpaces: editable.carSpaces.default(null),
          landSizeM2: editable.landSizeM2.default(null),
          propertyType: editable.propertyType.default(''),
          description: editable.description.default(''),
          features: editable.features.default([]),
          photos: editable.photos.default([]),
          agent: editable.agent.default(''),
          inspections: editable.inspections.default(''),
          status: editable.status.default('considering'),
          bodyCorpCents: editable.bodyCorpCents.default(null),
          bodyCorpPeriod: editable.bodyCorpPeriod.default('quarterly'),
          bodyCorpText: editable.bodyCorpText.default(''),
          // Set when imported and never edited: it is what the page said.
          pageText: z.string().max(40_000).default(''),
        }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { priceCents, ...body } = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          await checkNew(tx, body.url);
          const [created] = await tx
            .insert(listings)
            .values({
              ...body,
              priceCents: priceCents === undefined ? priceFromText(body.priceText) : priceCents,
              createdBy: actor.id,
              updatedBy: actor.id,
            })
            .returning();
          record({
            entity: { type: 'listing', id: created!.id },
            action: 'listing.created',
            summary: `${actor.displayName} saved the listing "${created!.address}"`,
            diff: {
              before: null,
              after: {
                ...recorded(created!),
                // A fingerprint: the log is for ever, and a page is long.
                page_text_sha256: created!.pageText
                  ? createHash('sha256').update(created!.pageText).digest('hex')
                  : null,
              },
            },
          });
          return created!;
        });
        return reply.code(201).send({ listing: view(row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/listings/:id',
    {
      schema: {
        params: idParams,
        body: z.strictObject(editable).partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const current = await find(tx, req.params.id);
          const next: Row = { ...current, ...req.body };
          const changes = changedFields(recorded(current), recorded(next));
          if (!changes) return current;
          if (next.url !== current.url) await checkNew(tx, next.url);
          const [saved] = await tx
            .update(listings)
            .set({ ...req.body, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(listings.id, current.id))
            .returning();
          record({
            entity: { type: 'listing', id: current.id },
            action: 'listing.updated',
            summary: `${actor.displayName} changed the listing "${saved!.address}"`,
            diff: changes.diff,
          });
          return saved!;
        });
        return { listing: view(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
