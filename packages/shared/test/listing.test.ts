import { describe, expect, it } from 'vitest';
import { priceFromText } from '../src/listing.js';

describe('the figure in a listing’s price', () => {
  it.each([
    ['$850,000', 85_000_000],
    ['Offers over $850,000', 85_000_000],
    ['$850k+', 85_000_000],
    ['Price guide $1.2M', 120_000_000],
    ['$1.25 million', 125_000_000],
    // A range: the top, so repayments are not understated.
    ['$700,000 - $750,000', 75_000_000],
    ['$700k to $750k', 75_000_000],
  ])('reads %s', (text, cents) => {
    expect(priceFromText(text)).toBe(cents);
  });

  it.each([
    ['Auction'],
    ['Contact agent'],
    [''],
    // Not a price: too small to be one, or a date or time.
    ['Auction 12/12 at 10:00'],
    ['$450 per week'],
  ])('finds none in "%s"', (text) => {
    expect(priceFromText(text)).toBeNull();
  });
});
