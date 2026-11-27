/** Where the "Save to Rooftree" button arrives, and where it is set up. */
import { useState } from 'react';
import clipper from '../clipper.js?raw';
import { bookmarklet, clipFromHash, extractListing } from '../import-logic.js';
import { AppLink } from '../link.js';
import type { Listing } from '../listings-logic.js';
import { Button, Card, ErrorText } from '../ui.js';
import type { Api } from '../use-load.js';
import { ListingForm } from './ListingForm.js';

/** What came with this visit, read once. */
function arrived(): { listing?: ReturnType<typeof extractListing>; error?: string } {
  try {
    const clip = clipFromHash(window.location.hash);
    return clip ? { listing: extractListing(clip) } : {};
  } catch (e) {
    return { error: (e as Error).message };
  }
}

function Setup() {
  const link = bookmarklet(clipper, window.location.origin);
  const [copied, setCopied] = useState(false);
  return (
    <Card title="Set up the button">
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>Show your browser’s bookmarks bar.</li>
        <li>
          Drag this onto it:{' '}
          <a
            // Set directly: React refuses javascript: links, and this one is only for dragging.
            ref={(a) => a?.setAttribute('href', link)}
            onClick={(e) => e.preventDefault()}
            className="tap rounded-full border border-slate-300 px-3 font-medium dark:border-slate-700"
          >
            Save to Rooftree
          </a>
        </li>
        <li>Open a listing on any real estate site and press the bookmark.</li>
        <li>Check what Rooftree found, then save it.</li>
      </ol>
      <p className="mt-3 text-sm">
        On a phone: copy the button’s address, bookmark any page, then edit that bookmark and paste
        it in as its address.
      </p>
      <div className="mt-2 flex items-center gap-3">
        <Button
          kind="quiet"
          onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}
        >
          Copy the address
        </Button>
        <span role="status" className="text-sm">
          {copied ? 'Copied.' : ''}
        </span>
      </div>
      <p className="mt-3 text-xs text-muted">
        It reads only the page you have open, when you press it. Listing sites have their own terms
        about copying: keep what you save for your household.
      </p>
    </Card>
  );
}

export function ImportListing({ api, navigate }: { api: Api; navigate: (to: string) => void }) {
  const [{ listing, error }] = useState(arrived);
  return (
    <div className="space-y-4">
      <AppLink to="/listings" navigate={navigate} className="tap text-sm underline">
        All listings
      </AppLink>
      <h1 className="text-2xl font-semibold tracking-tight">
        {listing ? 'Check and save' : 'Save listings from your browser'}
      </h1>
      <ErrorText>{error}</ErrorText>
      {listing ? (
        <Card title="Found on the page">
          <p className="mb-3 text-sm">
            Sites differ, so look this over and fix anything wrong or missing. All the page’s words
            are kept with it.
          </p>
          <ListingForm
            initial={listing}
            submitLabel="Save listing"
            onSubmit={async (body) => {
              const res = await api<{ listing: Listing }>('POST', '/api/v1/listings', {
                ...body,
                pageText: listing.pageText,
              });
              navigate(`/listings/${res.listing.id}`);
            }}
          />
        </Card>
      ) : (
        <Setup />
      )}
    </div>
  );
}
