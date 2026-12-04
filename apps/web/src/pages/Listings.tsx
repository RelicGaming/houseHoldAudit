/** Houses the household is thinking of buying: the list, and the page for one of them. */
import { useState } from 'react';
import { todayIn, type RepaymentPeriod } from '@hha/shared';
import {
  bodyCorpLine,
  factsLine,
  groupListings,
  IMPORT_PATH,
  listingIdFrom,
  priceLine,
  STATUS_LABELS,
  type Listing,
} from '../listings-logic.js';
import { AppLink } from '../link.js';
import { currentRateBps, listRepayment } from '../repayment-logic.js';
import { Button, Card, ErrorText, Select } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';
import { ImportListing } from './ImportListing.js';
import { ListingForm } from './ListingForm.js';
import { PeriodSelect, Repayments } from './Repayments.js';

interface Context {
  api: Api;
  navigate: (to: string) => void;
  timezone: string;
}

/** The rate on the household's own loan today, once known. Undefined while it is loading. */
function useOwnRate(api: Api, timezone: string): number | null | undefined {
  const { data, error } = useLoad<{ loans: Parameters<typeof currentRateBps>[0] }>(
    api,
    '/api/v1/loans',
  );
  if (error) return null;
  return data ? currentRateBps(data.loans, todayIn(timezone)) : undefined;
}

/** A photo from the listing's own site, which is not told where it is being shown. */
function Photo({ src, alt, className }: { src: string; alt: string; className: string }) {
  return (
    <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" className={className} />
  );
}

function Board({ api, navigate, timezone }: Context) {
  const list = useLoad<{ listings: Listing[] }>(api, '/api/v1/listings');
  const rate = useOwnRate(api, timezone);
  const [period, setPeriod] = useState('monthly');
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">House hunt</h1>
      <AppLink to={IMPORT_PATH} navigate={navigate} className="tap text-sm underline">
        Save listings straight from your browser
      </AppLink>
      <ErrorText>{list.error}</ErrorText>
      {list.data?.listings.length === 0 && (
        <p className="text-sm">No listings yet. Add the first house below.</p>
      )}
      {Boolean(list.data?.listings.length) && (
        <div className="max-w-xs">
          <PeriodSelect value={period} onChange={setPeriod} />
          <p className="mt-1 text-xs text-muted">
            Repayments assume a 20 % deposit over 30 years. Open a listing to change that.
          </p>
        </div>
      )}
      {groupListings(list.data?.listings ?? []).map((group) => (
        <Card key={group.status} title={group.title}>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {group.listings.map((l) => (
              <li key={l.id}>
                <AppLink
                  to={`/listings/${l.id}`}
                  navigate={navigate}
                  className="group flex items-center gap-3 py-2 text-sm"
                >
                  {l.photos[0] && (
                    <Photo src={l.photos[0]} alt="" className="h-16 w-20 rounded-lg object-cover" />
                  )}
                  <span>
                    <span className="block font-medium group-hover:underline">{l.address}</span>
                    <span className="block">{priceLine(l)}</span>
                    <span className="block text-xs text-muted">{factsLine(l)}</span>
                    <span className="block text-xs">{bodyCorpLine(l)}</span>
                    <span className="block text-xs">
                      {rate !== undefined &&
                        listRepayment(l.priceCents, rate, period as RepaymentPeriod)}
                    </span>
                  </span>
                </AppLink>
              </li>
            ))}
          </ul>
        </Card>
      ))}
      <Card title="Add a listing">
        <ListingForm
          submitLabel="Add listing"
          onSubmit={async (body) => {
            const res = await api<{ listing: Listing }>('POST', '/api/v1/listings', body);
            navigate(`/listings/${res.listing.id}`);
          }}
        />
      </Card>
    </div>
  );
}

function Detail({ api, navigate, timezone, id }: Context & { id: string }) {
  const rate = useOwnRate(api, timezone);
  const url = `/api/v1/listings/${id}`;
  const { data, error, reload } = useLoad<{ listing: Listing }>(api, url);
  const action = useAction(reload);
  const [editing, setEditing] = useState(false);
  const listing = data?.listing;
  if (!listing) return <ErrorText>{error}</ErrorText>;

  return (
    <div className="space-y-4">
      <AppLink to="/listings" navigate={navigate} className="tap text-sm underline">
        All listings
      </AppLink>
      <h1 className="text-2xl font-semibold tracking-tight">{listing.address}</h1>
      <p className="text-lg">{priceLine(listing)}</p>
      <p className="text-sm text-muted">{factsLine(listing)}</p>
      {bodyCorpLine(listing) && <p className="text-sm">{bodyCorpLine(listing)}</p>}
      {listing.bodyCorpText && (
        <p className="text-sm text-muted">The listing says: “{listing.bodyCorpText}”</p>
      )}
      {listing.url && (
        <a href={listing.url} target="_blank" rel="noopener noreferrer" className="tap underline">
          Open the listing
        </a>
      )}
      <div className="max-w-xs">
        <Select
          label="Where it stands"
          value={listing.status}
          onChange={(e) => action.act(() => api('PATCH', url, { status: e.target.value }))}
        >
          {Object.entries(STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <ErrorText>{action.error}</ErrorText>
      </div>
      {listing.photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {listing.photos.map((src, i) => (
            <li key={src}>
              <a href={src} target="_blank" rel="noopener noreferrer">
                <Photo
                  src={src}
                  alt={`Photo ${i + 1} of ${listing.address}`}
                  className="h-32 w-full rounded-lg object-cover"
                />
              </a>
            </li>
          ))}
        </ul>
      )}
      {rate !== undefined && (
        <Repayments
          key={listing.priceCents}
          priceCents={listing.priceCents}
          rateBps={rate}
          fee={listing}
        />
      )}
      <Card title="About">
        {listing.inspections && <p className="mb-2 text-sm">{listing.inspections}</p>}
        {listing.agent && <p className="mb-2 text-sm">Agent: {listing.agent}</p>}
        <p className="text-sm whitespace-pre-line">{listing.description || 'No description.'}</p>
        {listing.features.length > 0 && (
          <ul className="mt-3 list-disc pl-5 text-sm">
            {listing.features.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        )}
      </Card>
      {listing.pageText && (
        <details className="text-sm">
          <summary className="tap cursor-pointer underline">Everything on the page</summary>
          <p className="mt-2 whitespace-pre-line">{listing.pageText}</p>
        </details>
      )}
      {editing ? (
        <Card title="Edit listing">
          <ListingForm
            initial={listing}
            submitLabel="Save"
            onCancel={() => setEditing(false)}
            onSubmit={async (body) => {
              // An emptied price figure means there is none, not "read it again".
              await api('PATCH', url, { priceCents: null, ...body });
              setEditing(false);
              reload();
            }}
          />
        </Card>
      ) : (
        <Button kind="quiet" onClick={() => setEditing(true)}>
          Edit
        </Button>
      )}
    </div>
  );
}

export function Listings(props: Context & { path: string }) {
  if (props.path === IMPORT_PATH)
    return <ImportListing api={props.api} navigate={props.navigate} />;
  const id = listingIdFrom(props.path);
  return id ? <Detail key={id} {...props} id={id} /> : <Board {...props} />;
}
